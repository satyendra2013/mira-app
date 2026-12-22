/**
 * Secure credential storage using Electron's built-in safeStorage API.
 *
 * safeStorage encrypts data using the OS native mechanism:
 *   - macOS: Keychain
 *   - Windows: DPAPI
 *   - Linux: libsecret / fallback
 *
 * Encrypted blobs are stored in a JSON file in the userData directory.
 * The raw secret values never appear in logs, SQLite, or plain-text files.
 *
 * Storage layout (credentials.json):
 *   {
 *     "aws": { accessKeyId, secretAccessKey (encrypted), sessionToken (encrypted)?, region, profile },
 *     "tokens": [ { id, label, envVar, description, createdAt, encryptedValue (encrypted) }, ... ]
 *   }
 */

import fs from 'fs'
import path from 'path'
import { app, safeStorage } from 'electron'
import log from 'electron-log'
import { v4 as uuidv4 } from 'uuid'

import type { AwsCredentials, AwsCredentialStatus, ApiToken } from '../shared/types'
import type { McpSecretEntry, McpSecretEntryWithValue } from '../shared/mcp-types'

// ─── File path ────────────────────────────────────────────────────────────────

function getCredFilePath(): string {
  return path.join(app.getPath('userData'), 'credentials.json')
}

// ─── Encrypt / Decrypt helpers ────────────────────────────────────────────────

function encrypt(plaintext: string): string {
  if (!safeStorage.isEncryptionAvailable()) return plaintext
  return safeStorage.encryptString(plaintext).toString('base64')
}

function decrypt(cipherBase64: string): string {
  if (!safeStorage.isEncryptionAvailable()) return cipherBase64
  try {
    const buf = Buffer.from(cipherBase64, 'base64')
    return safeStorage.decryptString(buf)
  } catch {
    return ''
  }
}

// ─── Persisted shape ─────────────────────────────────────────────────────────

interface StoredAws {
  accessKeyId: string
  encryptedSecret: string
  encryptedSession: string
  region: string
  profile?: string
}

interface StoredToken {
  id: string
  label: string
  envVar: string
  description?: string
  createdAt: string
  encryptedValue: string
}

interface StoredMcpSecret {
  key: string // env var name (stdio) or HTTP header name (SSE)
  type: 'env' | 'header'
  encryptedValue: string // safeStorage base64 blob
}

interface CredFile {
  aws?: StoredAws
  tokens: StoredToken[]
  /** serverId → array of encrypted secrets */
  mcpSecrets: Record<string, StoredMcpSecret[]>
  /** board sourceId → config key → encrypted value */
  boardSecrets?: Record<string, Record<string, string>>
}

function readFile(): CredFile {
  try {
    const raw = fs.readFileSync(getCredFilePath(), 'utf-8')
    const parsed = JSON.parse(raw) as CredFile
    // Ensure mcpSecrets exists for files written before this field was added
    if (!parsed.mcpSecrets) parsed.mcpSecrets = {}
    return parsed
  } catch {
    return { tokens: [], mcpSecrets: {} }
  }
}

function writeFile(data: CredFile): void {
  fs.writeFileSync(getCredFilePath(), JSON.stringify(data, null, 2), { mode: 0o600 })
}

// ─── CredentialStore class ────────────────────────────────────────────────────

export class CredentialStore {
  /** False when the OS has no keyring (e.g. Linux without a secret service) — secrets are then stored unencrypted. */
  static isEncryptionAvailable(): boolean {
    return safeStorage.isEncryptionAvailable()
  }

  // ─── Board source secrets ────────────────────────────────────────────────────

  /** Merges into existing secrets; empty values keep the stored value. */
  static saveBoardSecrets(sourceId: string, secrets: Record<string, string>): void {
    const entries = Object.entries(secrets).filter(([, v]) => v !== '')
    if (entries.length === 0) return
    const file = readFile()
    file.boardSecrets ??= {}
    const existing = file.boardSecrets[sourceId] ?? {}
    for (const [k, v] of entries) existing[k] = encrypt(v)
    file.boardSecrets[sourceId] = existing
    writeFile(file)
  }

  static getBoardSecrets(sourceId: string): Record<string, string> {
    const stored = readFile().boardSecrets?.[sourceId] ?? {}
    return Object.fromEntries(Object.entries(stored).map(([k, v]) => [k, decrypt(v)]))
  }

  static deleteBoardSecrets(sourceIds: string[]): void {
    const file = readFile()
    const all = file.boardSecrets
    if (!all || !sourceIds.some((id) => id in all)) return
    for (const id of sourceIds) delete all[id]
    writeFile(file)
  }

  // ─── AWS Credentials ──────────────────────────────────────────────────────

  static async saveAwsCredentials(creds: AwsCredentials): Promise<void> {
    const file = readFile()
    file.aws = {
      accessKeyId: creds.accessKeyId,
      encryptedSecret: encrypt(creds.secretAccessKey),
      encryptedSession: creds.sessionToken ? encrypt(creds.sessionToken) : '',
      region: creds.region || 'eu-west-1',
      profile: creds.profile,
    }
    writeFile(file)
    log.info('AWS credentials saved (safeStorage)')
  }

  static async getAwsCredentials(): Promise<AwsCredentials | null> {
    const file = readFile()
    if (!file.aws) return null
    return {
      accessKeyId: file.aws.accessKeyId,
      secretAccessKey: decrypt(file.aws.encryptedSecret),
      sessionToken: file.aws.encryptedSession ? decrypt(file.aws.encryptedSession) : undefined,
      region: file.aws.region || 'eu-west-1',
      profile: file.aws.profile,
    }
  }

  static async getAwsCredentialStatus(): Promise<AwsCredentialStatus> {
    const file = readFile()
    if (!file.aws || !file.aws.accessKeyId || !file.aws.encryptedSecret) {
      return 'not-configured'
    }
    return 'configured'
  }

  static async deleteAwsCredentials(): Promise<void> {
    const file = readFile()
    delete file.aws
    writeFile(file)
    log.info('AWS credentials deleted')
  }

  // ─── API Tokens ───────────────────────────────────────────────────────────

  static normalizeLabel(label: string): string {
    return label.toUpperCase().replace(/[^A-Z0-9]/g, '_')
  }

  static async saveToken(token: {
    label: string
    envVar: string
    value: string
    description?: string
  }): Promise<ApiToken> {
    const file = readFile()
    const id = uuidv4()
    const now = new Date().toISOString()
    const stored: StoredToken = {
      id,
      label: token.label,
      envVar: token.envVar || CredentialStore.normalizeLabel(token.label),
      description: token.description,
      createdAt: now,
      encryptedValue: encrypt(token.value),
    }
    // Remove existing token with same label if present
    file.tokens = file.tokens.filter((t) => t.label !== token.label)
    file.tokens.push(stored)
    writeFile(file)
    log.info(`API token saved: ${token.label}`)
    return {
      id,
      label: token.label,
      envVar: stored.envVar,
      description: token.description,
      createdAt: now,
    }
  }

  static async getTokenValue(id: string): Promise<string | null> {
    const file = readFile()
    const stored = file.tokens.find((t) => t.id === id)
    if (!stored) return null
    return decrypt(stored.encryptedValue)
  }

  static async deleteToken(id: string): Promise<void> {
    const file = readFile()
    file.tokens = file.tokens.filter((t) => t.id !== id)
    writeFile(file)
    log.info(`API token deleted: ${id}`)
  }

  static async listTokens(): Promise<ApiToken[]> {
    const file = readFile()
    return file.tokens.map((t) => ({
      id: t.id,
      label: t.label,
      envVar: t.envVar,
      description: t.description,
      createdAt: t.createdAt,
    }))
  }

  // ─── Full env vars map (for injecting into RLM process) ───────────────────

  static async getAllEnvVars(): Promise<Record<string, string>> {
    const result: Record<string, string> = {}

    const aws = await CredentialStore.getAwsCredentials()
    if (aws) {
      if (aws.accessKeyId) result['AWS_ACCESS_KEY_ID'] = aws.accessKeyId
      if (aws.secretAccessKey) result['AWS_SECRET_ACCESS_KEY'] = aws.secretAccessKey
      if (aws.sessionToken) result['AWS_SESSION_TOKEN'] = aws.sessionToken
      if (aws.region) result['AWS_DEFAULT_REGION'] = aws.region
      if (aws.profile) result['AWS_PROFILE'] = aws.profile
    }

    const file = readFile()
    for (const token of file.tokens) {
      const value = decrypt(token.encryptedValue)
      if (value) result[token.envVar] = value
    }

    return result
  }

  // ─── MCP Secrets ──────────────────────────────────────────────────────────

  static async saveMcpSecrets(serverId: string, secrets: McpSecretEntryWithValue[]): Promise<void> {
    const file = readFile()
    file.mcpSecrets[serverId] = secrets.map((s) => ({
      key: s.key,
      type: s.type,
      encryptedValue: encrypt(s.value),
    }))
    writeFile(file)
    log.info(`MCP secrets saved: ${serverId} (${secrets.length} entries)`)
  }

  static async getMcpSecrets(
    serverId: string
  ): Promise<Array<{ key: string; type: 'env' | 'header'; value: string }>> {
    const file = readFile()
    const stored = file.mcpSecrets[serverId] ?? []
    return stored.map((s) => ({
      key: s.key,
      type: s.type,
      value: decrypt(s.encryptedValue),
    }))
  }

  static async deleteMcpSecrets(serverId: string): Promise<void> {
    const file = readFile()
    delete file.mcpSecrets[serverId]
    writeFile(file)
    log.info(`MCP secrets deleted: ${serverId}`)
  }

  /** Returns [{key, type}] with NO values — safe to send to renderer */
  static async listMcpSecretKeys(serverId: string): Promise<McpSecretEntry[]> {
    const file = readFile()
    const stored = file.mcpSecrets[serverId] ?? []
    return stored.map((s) => ({ key: s.key, type: s.type }))
  }

  /**
   * Returns all MCP env-type secrets namespaced as MIRA_MCP_{SAFE_SERVER_ID}_{KEY}
   * for injection into the bridge process environment.
   */
  static async getAllMcpEnvVarsForBridge(): Promise<Record<string, string>> {
    const file = readFile()
    const result: Record<string, string> = {}
    for (const [serverId, secrets] of Object.entries(file.mcpSecrets)) {
      const safeId = serverId.replace(/-/g, '_').toUpperCase()
      for (const s of secrets) {
        if (s.type === 'env') {
          const value = decrypt(s.encryptedValue)
          if (value) result[`MIRA_MCP_${safeId}_${s.key}`] = value
        }
      }
    }
    return result
  }

  /**
   * Returns per-server SSE header secrets (decrypted) for the mcp_init message.
   * Only header-type secrets — env secrets flow via process.env.
   */
  static async getMcpHeaderSecretsForBridge(): Promise<Record<string, Record<string, string>>> {
    const file = readFile()
    const result: Record<string, Record<string, string>> = {}
    for (const [serverId, secrets] of Object.entries(file.mcpSecrets)) {
      const headers: Record<string, string> = {}
      for (const s of secrets) {
        if (s.type === 'header') {
          const value = decrypt(s.encryptedValue)
          if (value) headers[s.key] = value
        }
      }
      if (Object.keys(headers).length > 0) result[serverId] = headers
    }
    return result
  }
}
