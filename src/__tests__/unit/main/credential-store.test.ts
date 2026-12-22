/**
 * Unit tests for main/credential-store.ts
 *
 * Because safeStorage.isEncryptionAvailable() returns false in the mock,
 * encrypt/decrypt are passthroughs, so we can assert raw values directly.
 *
 * fs is mocked to avoid touching the real filesystem.
 */

import { CredentialStore } from '../../../main/credential-store'

jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
jest.mock('electron', () => ({
  app: { getPath: jest.fn().mockReturnValue('/tmp'), on: jest.fn() },
  safeStorage: {
    isEncryptionAvailable: jest.fn().mockReturnValue(false),
    encryptString: jest.fn((s: string) => Buffer.from(s)),
    decryptString: jest.fn((b: Buffer) => b.toString()),
  },
  ipcMain: { handle: jest.fn(), on: jest.fn() },
  BrowserWindow: jest.fn(),
  Menu: { buildFromTemplate: jest.fn(), setApplicationMenu: jest.fn() },
  Tray: jest.fn(),
  nativeImage: { createFromPath: jest.fn(), createEmpty: jest.fn() },
  dialog: { showMessageBox: jest.fn(), showErrorBox: jest.fn() },
  shell: { openExternal: jest.fn() },
  screen: { getPrimaryDisplay: jest.fn() },
}))
jest.mock('uuid', () => ({ v4: jest.fn().mockReturnValue('test-uuid-1234') }))

// ─── Mock fs ─────────────────────────────────────────────────────────────────

let fileContent = ''
jest.mock('fs', () => ({
  readFileSync: jest.fn(() => fileContent),
  writeFileSync: jest.fn((_path: string, content: string) => {
    fileContent = content
  }),
}))

// ─── Helpers ─────────────────────────────────────────────────────────────────

beforeEach(() => {
  fileContent = ''
  jest.clearAllMocks()
})

// ─── AWS Credentials ─────────────────────────────────────────────────────────

describe('CredentialStore — AWS credentials', () => {
  it('returns null when no credentials have been saved', async () => {
    const result = await CredentialStore.getAwsCredentials()
    expect(result).toBeNull()
  })

  it('round-trips save and get AWS credentials', async () => {
    await CredentialStore.saveAwsCredentials({
      accessKeyId: 'test-access-key-id',
      secretAccessKey: 'test-secret-access-key',
      region: 'eu-west-1',
    })

    const result = await CredentialStore.getAwsCredentials()

    expect(result).not.toBeNull()
    expect(result!.accessKeyId).toBe('test-access-key-id')
    expect(result!.secretAccessKey).toBe('test-secret-access-key')
    expect(result!.region).toBe('eu-west-1')
  })

  it('saves and retrieves a session token', async () => {
    await CredentialStore.saveAwsCredentials({
      accessKeyId: 'KEY',
      secretAccessKey: 'SECRET',
      sessionToken: 'SESSION_TOKEN',
      region: 'us-east-1',
    })

    const result = await CredentialStore.getAwsCredentials()
    expect(result!.sessionToken).toBe('SESSION_TOKEN')
  })

  it('defaults region to eu-west-1 when blank', async () => {
    await CredentialStore.saveAwsCredentials({
      accessKeyId: 'KEY',
      secretAccessKey: 'SECRET',
      region: '',
    })

    const result = await CredentialStore.getAwsCredentials()
    expect(result!.region).toBe('eu-west-1')
  })

  it('returns configured status after saving', async () => {
    await CredentialStore.saveAwsCredentials({
      accessKeyId: 'KEY',
      secretAccessKey: 'SECRET',
      region: 'eu-west-1',
    })

    const status = await CredentialStore.getAwsCredentialStatus()
    expect(status).toBe('configured')
  })

  it('returns not-configured status before saving', async () => {
    const status = await CredentialStore.getAwsCredentialStatus()
    expect(status).toBe('not-configured')
  })

  it('deletes AWS credentials', async () => {
    await CredentialStore.saveAwsCredentials({
      accessKeyId: 'KEY',
      secretAccessKey: 'SECRET',
      region: 'eu-west-1',
    })

    await CredentialStore.deleteAwsCredentials()

    const result = await CredentialStore.getAwsCredentials()
    expect(result).toBeNull()
  })
})

// ─── API Tokens ───────────────────────────────────────────────────────────────

describe('CredentialStore — API tokens', () => {
  it('returns an empty list when no tokens exist', async () => {
    const tokens = await CredentialStore.listTokens()
    expect(tokens).toEqual([])
  })

  it('saves a token and returns it in the list', async () => {
    await CredentialStore.saveToken({ label: 'OpenAI', envVar: 'OPENAI_API_KEY', value: 'sk-test' })

    const tokens = await CredentialStore.listTokens()
    expect(tokens).toHaveLength(1)
    expect(tokens[0].label).toBe('OpenAI')
    expect(tokens[0].envVar).toBe('OPENAI_API_KEY')
    // value should NOT be exposed via listTokens
    expect(tokens[0]).not.toHaveProperty('value')
  })

  it('retrieves a token value by id', async () => {
    await CredentialStore.saveToken({ label: 'MyKey', envVar: 'MY_KEY', value: 'secret-value' })

    const value = await CredentialStore.getTokenValue('test-uuid-1234')
    expect(value).toBe('secret-value')
  })

  it('returns null for an unknown token id', async () => {
    const value = await CredentialStore.getTokenValue('non-existent-id')
    expect(value).toBeNull()
  })

  it('replaces a token with the same label on re-save', async () => {
    await CredentialStore.saveToken({ label: 'Dupe', envVar: 'DUPE', value: 'v1' })
    await CredentialStore.saveToken({ label: 'Dupe', envVar: 'DUPE', value: 'v2' })

    const tokens = await CredentialStore.listTokens()
    expect(tokens).toHaveLength(1)
  })

  it('deletes a token by id', async () => {
    await CredentialStore.saveToken({ label: 'ToDelete', envVar: 'DEL', value: 'x' })
    await CredentialStore.deleteToken('test-uuid-1234')

    const tokens = await CredentialStore.listTokens()
    expect(tokens).toHaveLength(0)
  })

  it('normalizeLabel converts label to screaming snake case', () => {
    expect(CredentialStore.normalizeLabel('openai key')).toBe('OPENAI_KEY')
    expect(CredentialStore.normalizeLabel('my-key-123')).toBe('MY_KEY_123')
  })
})

// ─── MCP Secrets ─────────────────────────────────────────────────────────────

describe('CredentialStore — MCP secrets', () => {
  it('returns an empty array for an unknown server', async () => {
    const secrets = await CredentialStore.getMcpSecrets('unknown-server')
    expect(secrets).toEqual([])
  })

  it('round-trips save and get MCP secrets', async () => {
    await CredentialStore.saveMcpSecrets('my-server', [
      { key: 'API_KEY', type: 'env', value: 'the-key' },
      { key: 'Authorization', type: 'header', value: 'Bearer token' },
    ])

    const secrets = await CredentialStore.getMcpSecrets('my-server')
    expect(secrets).toHaveLength(2)
    expect(secrets[0]).toEqual({ key: 'API_KEY', type: 'env', value: 'the-key' })
    expect(secrets[1]).toEqual({ key: 'Authorization', type: 'header', value: 'Bearer token' })
  })

  it('deletes MCP secrets for a server', async () => {
    await CredentialStore.saveMcpSecrets('server-x', [{ key: 'K', type: 'env', value: 'v' }])
    await CredentialStore.deleteMcpSecrets('server-x')

    const secrets = await CredentialStore.getMcpSecrets('server-x')
    expect(secrets).toEqual([])
  })

  it('getAllMcpEnvVarsForBridge only includes env-type secrets', async () => {
    await CredentialStore.saveMcpSecrets('srv', [
      { key: 'ENV_VAR', type: 'env', value: 'env-value' },
      { key: 'X-Header', type: 'header', value: 'header-value' },
    ])

    const vars = await CredentialStore.getAllMcpEnvVarsForBridge()
    const keys = Object.keys(vars)
    expect(keys.some((k) => k.includes('ENV_VAR'))).toBe(true)
    expect(keys.some((k) => k.includes('X-Header') || k.includes('X_HEADER'))).toBe(false)
  })

  it('getMcpHeaderSecretsForBridge only includes header-type secrets', async () => {
    await CredentialStore.saveMcpSecrets('srv', [
      { key: 'ENV_VAR', type: 'env', value: 'env-value' },
      { key: 'X-Auth', type: 'header', value: 'tok' },
    ])

    const headers = await CredentialStore.getMcpHeaderSecretsForBridge()
    expect(headers['srv']['X-Auth']).toBe('tok')
    expect(headers['srv']['ENV_VAR']).toBeUndefined()
  })
})

// ─── getAllEnvVars ─────────────────────────────────────────────────────────────

describe('CredentialStore — getAllEnvVars', () => {
  it('returns empty object when nothing is configured', async () => {
    const vars = await CredentialStore.getAllEnvVars()
    expect(vars).toEqual({})
  })

  it('includes AWS keys when credentials are configured', async () => {
    await CredentialStore.saveAwsCredentials({
      accessKeyId: 'AKID',
      secretAccessKey: 'SECRET',
      region: 'us-west-2',
    })

    const vars = await CredentialStore.getAllEnvVars()
    expect(vars['AWS_ACCESS_KEY_ID']).toBe('AKID')
    expect(vars['AWS_SECRET_ACCESS_KEY']).toBe('SECRET')
    expect(vars['AWS_DEFAULT_REGION']).toBe('us-west-2')
  })

  it('includes API token env vars', async () => {
    await CredentialStore.saveToken({ label: 'Tok', envVar: 'MY_TOKEN', value: 'my-val' })

    const vars = await CredentialStore.getAllEnvVars()
    expect(vars['MY_TOKEN']).toBe('my-val')
  })
})

// ─── listMcpSecretKeys ────────────────────────────────────────────────────────

describe('CredentialStore — listMcpSecretKeys', () => {
  it('returns empty array when no secrets exist for server', async () => {
    const keys = await CredentialStore.listMcpSecretKeys('unknown-srv')
    expect(keys).toEqual([])
  })

  it('returns key/type pairs without values', async () => {
    await CredentialStore.saveMcpSecrets('srv-a', [
      { key: 'API_KEY', type: 'env', value: 'secret-env' },
      { key: 'Authorization', type: 'header', value: 'Bearer token' },
    ])
    const keys = await CredentialStore.listMcpSecretKeys('srv-a')
    expect(keys).toHaveLength(2)
    expect(keys[0]).toEqual({ key: 'API_KEY', type: 'env' })
    expect(keys[1]).toEqual({ key: 'Authorization', type: 'header' })
    // values must NOT be exposed
    expect(keys[0]).not.toHaveProperty('value')
    expect(keys[1]).not.toHaveProperty('value')
  })
})

// ─── encrypt / decrypt when encryption is available ──────────────────────────

describe('CredentialStore — encrypt/decrypt with safeStorage enabled', () => {
  it('saves and retrieves credentials using safeStorage encryption path', async () => {
    const { safeStorage } = require('electron')
    safeStorage.isEncryptionAvailable.mockReturnValue(true)
    // encryptString returns a Buffer (already mocked to Buffer.from(s))
    // decryptString returns the original string (already mocked to b.toString())
    try {
      await CredentialStore.saveAwsCredentials({
        accessKeyId: 'ENC_KEY',
        secretAccessKey: 'ENC_SECRET',
        region: 'eu-central-1',
      })
      const result = await CredentialStore.getAwsCredentials()
      expect(result?.accessKeyId).toBe('ENC_KEY')
      expect(result?.secretAccessKey).toBe('ENC_SECRET')
    } finally {
      safeStorage.isEncryptionAvailable.mockReturnValue(false)
    }
  })

  it('decrypt returns empty string when decryptString throws', async () => {
    const { safeStorage } = require('electron')
    safeStorage.isEncryptionAvailable.mockReturnValue(true)
    safeStorage.encryptString.mockReturnValue(Buffer.from('enc'))
    safeStorage.decryptString.mockImplementation(() => {
      throw new Error('bad')
    })
    try {
      // Save with encryption on, then retrieve — decrypt throws → empty string
      await CredentialStore.saveToken({ label: 'T', envVar: 'T_VAR', value: 'myval' })
      const val = await CredentialStore.getTokenValue('test-uuid-1234')
      // When decryption fails, value comes back as empty string
      expect(val).toBe('')
    } finally {
      safeStorage.isEncryptionAvailable.mockReturnValue(false)
      safeStorage.decryptString.mockImplementation((b: Buffer) => b.toString())
    }
  })
})
