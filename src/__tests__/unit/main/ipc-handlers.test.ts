/**
 * Unit tests for main/ipc-handlers.ts — setupIpcHandlers()
 *
 * Captures ipcMain.handle() registrations and invokes handlers directly,
 * mocking all external dependencies (db, rlmManager, credentials, etc).
 */

jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
jest.mock('electron', () => ({
  app: {
    getPath: jest.fn().mockReturnValue('/tmp'),
    on: jest.fn(),
    getVersion: jest.fn().mockReturnValue('1.2.3'),
  },
  ipcMain: { handle: jest.fn(), on: jest.fn() },
  shell: { showItemInFolder: jest.fn() },
  dialog: { showMessageBox: jest.fn().mockResolvedValue({ response: 0 }) },
  nativeImage: { createFromPath: jest.fn().mockReturnValue({}) },
  BrowserWindow: jest.fn(),
  Menu: { buildFromTemplate: jest.fn(), setApplicationMenu: jest.fn() },
  Tray: jest.fn(),
  nativeTheme: { themeSource: 'system' },
}))
jest.mock('@electron-toolkit/utils', () => ({ is: { dev: false, mac: false } }))
jest.mock('fs/promises', () => ({
  readFile: jest.fn(),
  rm: jest.fn().mockResolvedValue(undefined),
}))

// Mock sub-handlers so they don't try to register on the same map
jest.mock('../../../main/skill-ipc-handlers', () => ({ setupSkillIpcHandlers: jest.fn() }))
jest.mock('../../../main/eval-ipc-handlers', () => ({ setupEvalIpcHandlers: jest.fn() }))

// Mock CredentialStore
jest.mock('../../../main/credential-store', () => ({
  CredentialStore: {
    getAwsCredentialStatus: jest.fn(),
    saveAwsCredentials: jest.fn(),
    deleteAwsCredentials: jest.fn(),
    listTokens: jest.fn(),
    saveToken: jest.fn(),
    deleteToken: jest.fn(),
    normalizeLabel: jest.fn((l: string) => l.toUpperCase()),
    saveMcpSecrets: jest.fn(),
    deleteMcpSecrets: jest.fn(),
    listMcpSecretKeys: jest.fn(),
  },
}))
jest.mock('../../../main/aws-validator', () => ({ testAwsConnection: jest.fn() }))
jest.mock('../../../main/document-parser', () => ({
  parseDocument: jest.fn(),
  buildContextString: jest.fn().mockReturnValue(''),
}))
const mockCheckContextBudget = jest.fn().mockReturnValue({
  fitsWithoutReduction: true,
  documentContext: undefined,
  workflowPrevOutput: undefined,
  conversationHistory: [],
  budget: {
    modelLimit: 128_000,
    effectiveLimit: 108_800,
    outputReserve: 16_384,
    systemPromptTokens: 0,
    queryTokens: 10,
    documentTokens: 0,
    workflowTokens: 0,
    historyTokens: 0,
    totalEstimated: 10,
    available: 108_790,
  },
  warning: undefined,
  chunkReferences: [],
})
const mockGetOllamaModelContextLimit = jest.fn().mockResolvedValue(8192)
jest.mock('../../../main/context-budget-gate', () => ({
  checkContextBudget: (...args: unknown[]) => mockCheckContextBudget(...args),
  getOllamaModelContextLimit: (...args: unknown[]) => mockGetOllamaModelContextLimit(...args),
}))
jest.mock('../../../main/logger', () => ({
  getLogFilePath: jest.fn().mockReturnValue('/tmp/mira.log'),
  log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}))
jest.mock('../../../main/board-cache', () => ({
  BoardCacheManager: jest.fn().mockImplementation(() => ({
    initialize: jest.fn().mockResolvedValue(undefined),
    dispose: jest.fn().mockResolvedValue(undefined),
  })),
}))
jest.mock('../../../main/board-ipc-handlers', () => ({ setupBoardIpcHandlers: jest.fn() }))
jest.mock('../../../main/board-refresh-scheduler', () => ({
  RefreshScheduler: jest.fn().mockImplementation(() => ({
    startAll: jest.fn().mockResolvedValue(undefined),
    startPurgeEnforcement: jest.fn(),
    stopBoard: jest.fn().mockResolvedValue(undefined),
  })),
}))
jest.mock('../../../main/memory-promoter-ipc', () => ({
  promoteSessionById: jest.fn().mockResolvedValue(null),
}))

import { setupIpcHandlers } from '../../../main/ipc-handlers'
import { IPC } from '../../../shared/constants'
import { CredentialStore } from '../../../main/credential-store'
import { testAwsConnection } from '../../../main/aws-validator'
import { buildContextString } from '../../../main/document-parser'

// ─── Mock objects ─────────────────────────────────────────────────────────────

const mockDb = {
  listSessions: jest.fn().mockReturnValue([]),
  getSession: jest.fn(),
  createSession: jest.fn(),
  updateSession: jest.fn(),
  deleteSession: jest.fn(),
  listMessages: jest.fn().mockReturnValue([]),
  addMessage: jest.fn(),
  deleteMessage: jest.fn(),
  listDocuments: jest.fn().mockReturnValue([]),
  getSessionDocuments: jest.fn().mockReturnValue([]),
  createDocument: jest.fn(),
  updateDocumentParsed: jest.fn(),
  deleteDocument: jest.fn(),
  attachDocumentToSession: jest.fn(),
  listMcpServers: jest.fn().mockReturnValue([]),
  createMcpServer: jest.fn(),
  getMcpServer: jest.fn(),
  updateMcpServer: jest.fn(),
  deleteMcpServer: jest.fn(),
  toggleMcpServer: jest.fn(),
  getSessionMcpServers: jest.fn().mockReturnValue([]),
  attachMcpToSession: jest.fn(),
  getSettings: jest
    .fn()
    .mockReturnValue({ rlm: { maxConcurrentSessions: 3 }, nae: { enabled: false } }),
  saveSettings: jest.fn(),
  clearAllData: jest.fn(),
  listSkills: jest.fn().mockReturnValue([]),
  listWorkflows: jest.fn().mockReturnValue([]),
  applySkillToSession: jest.fn(),
  stampSkillLastUsed: jest.fn(),
  applyWorkflowToSession: jest.fn(),
  getSessionWorkflow: jest.fn(),
  getWorkflow: jest.fn(),
  getSessionSkill: jest.fn().mockReturnValue(null),
  getConversationSummary: jest.fn().mockReturnValue(null),
  saveConversationSummary: jest.fn(),
  deleteConversationSummary: jest.fn(),
  getTaskState: jest.fn().mockReturnValue(null),
  saveTaskState: jest.fn(),
  resetWorkflowSession: jest.fn(),
  updateWorkflowSessionStatus: jest.fn(),
  advanceWorkflowStep: jest.fn(),
}

const mockRlmManager = {
  getStatus: jest.fn().mockReturnValue({ running: false }),
  resetSession: jest.fn(),
  reinitialize: jest.fn().mockResolvedValue(undefined),
  start: jest.fn().mockResolvedValue(undefined),
  isRunning: jest.fn().mockReturnValue(false),
  setWorkflowStepCallback: jest.fn(),
  inFlightCount: jest.fn().mockReturnValue(0),
  updateCredentials: jest.fn().mockResolvedValue(undefined),
  cancelQuery: jest.fn(),
  sendQuery: jest.fn(),
}

const mockWindow = {
  webContents: { send: jest.fn() },
} as any

// ─── Handler capture ──────────────────────────────────────────────────────────

const handlers: Map<string, (...args: any[]) => Promise<any>> = new Map()
const mockIpcMain = {
  handle: jest.fn(),
  on: jest.fn(),
}

function call(channel: string, args?: unknown) {
  const h = handlers.get(channel)
  if (!h) throw new Error(`No handler registered for: ${channel}`)
  return h({ sender: {} }, args)
}

beforeEach(() => {
  jest.clearAllMocks()
  handlers.clear()
  mockIpcMain.handle.mockImplementation((channel: string, fn: (...args: any[]) => any) => {
    handlers.set(channel, fn)
  })
  setupIpcHandlers(mockIpcMain as any, mockWindow, mockDb as any, mockRlmManager as any)
})

// ─── Sessions ─────────────────────────────────────────────────────────────────

describe('ipc-handlers — sessions', () => {
  it('SESSIONS_LIST returns ok with sessions list', async () => {
    const sessions = [{ id: 's1' }]
    mockDb.listSessions.mockReturnValue(sessions)
    const result = await call(IPC.SESSIONS_LIST)
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(sessions)
  })

  it('SESSIONS_GET returns session for known id', async () => {
    const session = { id: 's1', title: 'Test' }
    mockDb.getSession.mockReturnValue(session)
    const result = await call(IPC.SESSIONS_GET, { id: 's1' })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(session)
  })

  it('SESSIONS_GET returns err for unknown id', async () => {
    mockDb.getSession.mockReturnValue(null)
    const result = await call(IPC.SESSIONS_GET, { id: 'nope' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/nope/)
  })

  it('SESSIONS_CREATE creates and returns session (no global skills)', async () => {
    const session = { id: 's1', title: 'New' }
    mockDb.createSession.mockReturnValue(session)
    mockDb.listSkills.mockReturnValue([])
    mockDb.listWorkflows.mockReturnValue([])
    const result = await call(IPC.SESSIONS_CREATE, { title: 'New' })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(session)
  })

  it('SESSIONS_CREATE auto-applies global skills', async () => {
    const session = { id: 's1', title: 'New' }
    mockDb.createSession.mockReturnValue(session)
    mockDb.listSkills.mockReturnValue([
      { id: 'sk1', scope: 'global', isEnabled: true, name: 'MySkill' },
    ])
    mockDb.listWorkflows.mockReturnValue([])
    await call(IPC.SESSIONS_CREATE, { title: 'New' })
    expect(mockDb.applySkillToSession).toHaveBeenCalledWith('s1', 'sk1')
    expect(mockDb.stampSkillLastUsed).toHaveBeenCalledWith('sk1')
  })

  it('SESSIONS_CREATE auto-applies auto-trigger workflows', async () => {
    const session = { id: 's1', title: 'New' }
    mockDb.createSession.mockReturnValue(session)
    mockDb.listSkills.mockReturnValue([])
    mockDb.listWorkflows.mockReturnValue([
      { id: 'wf1', trigger: 'auto', isEnabled: true, name: 'MyWF' },
    ])
    await call(IPC.SESSIONS_CREATE, { title: 'New' })
    expect(mockDb.applyWorkflowToSession).toHaveBeenCalledWith('s1', 'wf1')
  })

  it('SESSIONS_UPDATE updates and returns session', async () => {
    const updated = { id: 's1', title: 'Updated' }
    mockDb.updateSession.mockReturnValue(updated)
    const result = await call(IPC.SESSIONS_UPDATE, { id: 's1', title: 'Updated' })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(updated)
  })

  it('SESSIONS_UPDATE returns err when session not found', async () => {
    mockDb.updateSession.mockReturnValue(null)
    const result = await call(IPC.SESSIONS_UPDATE, { id: 'nope', title: 'X' })
    expect(result.ok).toBe(false)
  })

  it('SESSIONS_DELETE resets session in rlmManager and deletes from db', async () => {
    const result = await call(IPC.SESSIONS_DELETE, { id: 's1' })
    expect(result.ok).toBe(true)
    expect(mockRlmManager.resetSession).toHaveBeenCalledWith('s1')
    expect(mockDb.deleteSession).toHaveBeenCalledWith('s1')
  })
})

// ─── Messages ─────────────────────────────────────────────────────────────────

describe('ipc-handlers — messages', () => {
  it('MESSAGES_LIST returns messages for session', async () => {
    const msgs = [{ id: 'm1', role: 'user', content: 'hello' }]
    mockDb.listMessages.mockReturnValue(msgs)
    const result = await call(IPC.MESSAGES_LIST, { sessionId: 's1' })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(msgs)
    expect(mockDb.listMessages).toHaveBeenCalledWith('s1')
  })

  it('MESSAGES_ADD adds and returns message', async () => {
    const msg = { id: 'm1', role: 'user', content: 'hi' }
    mockDb.addMessage.mockReturnValue(msg)
    const result = await call(IPC.MESSAGES_ADD, {
      sessionId: 's1',
      message: { role: 'user', content: 'hi', metadata: {} },
    })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(msg)
  })

  it('MESSAGES_DELETE deletes message', async () => {
    const result = await call(IPC.MESSAGES_DELETE, { id: 'm1' })
    expect(result.ok).toBe(true)
    expect(mockDb.deleteMessage).toHaveBeenCalledWith('m1')
  })
})

// ─── RLM ──────────────────────────────────────────────────────────────────────

describe('ipc-handlers — RLM', () => {
  it('RLM_CANCEL cancels query on rlmManager', async () => {
    const result = await call(IPC.RLM_CANCEL, { sessionId: 's1', queryId: 'q1' })
    expect(result.ok).toBe(true)
  })

  it('RLM_STATUS returns rlmManager status', async () => {
    const status = { running: true, provider: 'bedrock' }
    mockRlmManager.getStatus.mockReturnValue(status)
    const result = await call(IPC.RLM_STATUS)
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(status)
  })

  it('RLM_RESTART reinitializes the manager', async () => {
    mockDb.getSettings.mockReturnValue({
      rlm: {
        provider: 'bedrock',
        modelId: 'claude-3',
        awsRegion: 'us-east-1',
        temperature: 0.7,
        maxTokens: 4096,
        maxIterations: 10,
      },
      nae: { enabled: false },
    })
    const result = await call(IPC.RLM_RESTART)
    expect(result.ok).toBe(true)
    expect(mockRlmManager.reinitialize).toHaveBeenCalled()
  })
})

// ─── Documents ────────────────────────────────────────────────────────────────

describe('ipc-handlers — documents', () => {
  it('DOCS_LIST returns all documents', async () => {
    const docs = [{ id: 'd1', filename: 'test.pdf' }]
    mockDb.listDocuments.mockReturnValue(docs)
    const result = await call(IPC.DOCS_LIST)
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(docs)
  })

  it('DOCS_LIST_SESSION returns session document links', async () => {
    mockDb.getSessionDocuments.mockReturnValue([
      { document: { id: 'd1' }, isActive: true },
      { document: { id: 'd2' }, isActive: false },
    ])
    const result = await call(IPC.DOCS_LIST_SESSION, { sessionId: 's1' })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual([
      { documentId: 'd1', active: true },
      { documentId: 'd2', active: false },
    ])
  })

  it('DOCS_UPLOAD returns err when filePath is missing', async () => {
    const result = await call(IPC.DOCS_UPLOAD, {
      filename: 'test.pdf',
      mimeType: 'application/pdf',
      size: 100,
    })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/filePath/)
  })

  it('DOCS_UPLOAD returns err when file is too large', async () => {
    const result = await call(IPC.DOCS_UPLOAD, {
      filePath: '/some/file.pdf',
      filename: 'test.pdf',
      mimeType: 'application/pdf',
      size: 100 * 1024 * 1024, // 100 MB
    })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/too large/)
  })

  it('DOCS_REMOVE deletes document', async () => {
    const result = await call(IPC.DOCS_REMOVE, { id: 'd1' })
    expect(result.ok).toBe(true)
    expect(mockDb.deleteDocument).toHaveBeenCalledWith('d1')
  })

  it('DOCS_TOGGLE_SESSION attaches document to session', async () => {
    const result = await call(IPC.DOCS_TOGGLE_SESSION, {
      documentId: 'd1',
      sessionId: 's1',
      active: true,
    })
    expect(result.ok).toBe(true)
    expect(mockDb.attachDocumentToSession).toHaveBeenCalledWith('s1', 'd1', true)
  })
})

// ─── Credentials ─────────────────────────────────────────────────────────────

describe('ipc-handlers — credentials', () => {
  it('CREDS_AWS_STATUS returns credential status', async () => {
    const status = { configured: true }
    ;(CredentialStore.getAwsCredentialStatus as jest.Mock).mockResolvedValue(status)
    const result = await call(IPC.CREDS_AWS_STATUS)
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(status)
  })

  it('CREDS_AWS_SAVE saves creds and reinitializes rlmManager', async () => {
    ;(CredentialStore.saveAwsCredentials as jest.Mock).mockResolvedValue(undefined)
    const result = await call(IPC.CREDS_AWS_SAVE, {
      accessKeyId: 'AKID',
      secretAccessKey: 'SECRET',
      region: 'us-east-1',
    })
    expect(result.ok).toBe(true)
    expect(CredentialStore.saveAwsCredentials).toHaveBeenCalled()
  })

  it('CREDS_AWS_CLEAR deletes creds and reinitializes rlmManager', async () => {
    ;(CredentialStore.deleteAwsCredentials as jest.Mock).mockResolvedValue(undefined)
    const result = await call(IPC.CREDS_AWS_CLEAR)
    expect(result.ok).toBe(true)
    expect(CredentialStore.deleteAwsCredentials).toHaveBeenCalled()
    expect(mockRlmManager.reinitialize).toHaveBeenCalledWith({})
  })

  it('CREDS_AWS_TEST calls testAwsConnection', async () => {
    const connResult = { ok: true, region: 'us-east-1', identityArn: 'arn:...' }
    ;(testAwsConnection as jest.Mock).mockResolvedValue(connResult)
    const result = await call(IPC.CREDS_AWS_TEST)
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(connResult)
  })

  it('CREDS_TOKENS_LIST returns token list', async () => {
    const tokens = [{ id: 't1', label: 'OpenAI' }]
    ;(CredentialStore.listTokens as jest.Mock).mockResolvedValue(tokens)
    const result = await call(IPC.CREDS_TOKENS_LIST)
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(tokens)
  })

  it('CREDS_TOKENS_SAVE saves token', async () => {
    const token = { id: 't1', label: 'Anthropic', envVar: 'ANTHROPIC_KEY' }
    ;(CredentialStore.saveToken as jest.Mock).mockResolvedValue(token)
    const result = await call(IPC.CREDS_TOKENS_SAVE, {
      label: 'Anthropic',
      envVar: 'ANTHROPIC_KEY',
      value: 'sk-ant-xxx',
    })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(token)
  })

  it('CREDS_TOKENS_DELETE deletes token', async () => {
    ;(CredentialStore.deleteToken as jest.Mock).mockResolvedValue(undefined)
    const result = await call(IPC.CREDS_TOKENS_DELETE, { id: 't1' })
    expect(result.ok).toBe(true)
    expect(CredentialStore.deleteToken).toHaveBeenCalledWith('t1')
  })
})

// ─── MCP Servers ──────────────────────────────────────────────────────────────

describe('ipc-handlers — MCP servers', () => {
  it('MCP_LIST returns server list', async () => {
    const servers = [{ id: 'srv1', name: 'test' }]
    mockDb.listMcpServers.mockReturnValue(servers)
    const result = await call(IPC.MCP_LIST)
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(servers)
  })

  it('MCP_ADD creates and returns server', async () => {
    const server = { id: 'srv1', name: 'test', transport: 'stdio' }
    mockDb.createMcpServer.mockReturnValue(server)
    const result = await call(IPC.MCP_ADD, { name: 'test', transport: 'stdio' })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(server)
  })

  it('MCP_UPDATE updates and returns server', async () => {
    const updated = { id: 'srv1', name: 'updated' }
    mockDb.updateMcpServer.mockReturnValue(updated)
    const result = await call(IPC.MCP_UPDATE, { id: 'srv1', name: 'updated' })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(updated)
  })

  it('MCP_UPDATE returns err for unknown server', async () => {
    mockDb.updateMcpServer.mockReturnValue(null)
    const result = await call(IPC.MCP_UPDATE, { id: 'nope' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/nope/)
  })

  it('MCP_REMOVE deletes server and its secrets', async () => {
    ;(CredentialStore.deleteMcpSecrets as jest.Mock).mockResolvedValue(undefined)
    const result = await call(IPC.MCP_REMOVE, { id: 'srv1' })
    expect(result.ok).toBe(true)
    expect(CredentialStore.deleteMcpSecrets).toHaveBeenCalledWith('srv1')
    expect(mockDb.deleteMcpServer).toHaveBeenCalledWith('srv1')
  })

  it('MCP_TOGGLE enables server', async () => {
    const server = { id: 'srv1', name: 'test', isEnabled: false }
    mockDb.getMcpServer.mockReturnValue(server)
    const result = await call(IPC.MCP_TOGGLE, { id: 'srv1', enabled: true })
    expect(result.ok).toBe(true)
    expect(result.data.isEnabled).toBe(true)
    expect(mockDb.toggleMcpServer).toHaveBeenCalledWith('srv1', true)
  })

  it('MCP_TOGGLE returns err for unknown server', async () => {
    mockDb.getMcpServer.mockReturnValue(null)
    const result = await call(IPC.MCP_TOGGLE, { id: 'nope', enabled: true })
    expect(result.ok).toBe(false)
  })

  it('MCP_TEST returns reachable:true for valid stdio config', async () => {
    mockDb.getMcpServer.mockReturnValue({ id: 'srv1', transport: 'stdio', command: '/usr/bin/npx' })
    const result = await call(IPC.MCP_TEST, { id: 'srv1' })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual({ reachable: true })
  })

  it('MCP_TEST returns err when stdio server has no command', async () => {
    mockDb.getMcpServer.mockReturnValue({ id: 'srv1', transport: 'stdio', command: null })
    const result = await call(IPC.MCP_TEST, { id: 'srv1' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/command/)
  })

  it('MCP_TEST returns err when sse server has no URL', async () => {
    mockDb.getMcpServer.mockReturnValue({ id: 'srv1', transport: 'sse', url: null })
    const result = await call(IPC.MCP_TEST, { id: 'srv1' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/URL/)
  })

  it('MCP_TEST returns err when server not found', async () => {
    mockDb.getMcpServer.mockReturnValue(null)
    const result = await call(IPC.MCP_TEST, { id: 'nope' })
    expect(result.ok).toBe(false)
  })

  it('MCP_LIST_SESSION returns session server links', async () => {
    mockDb.getSessionMcpServers.mockReturnValue([{ server: { id: 'srv1' }, isActive: true }])
    const result = await call(IPC.MCP_LIST_SESSION, { sessionId: 's1' })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual([{ serverId: 'srv1', isActive: true }])
  })

  it('MCP_TOGGLE_SESSION attaches server to session', async () => {
    const result = await call(IPC.MCP_TOGGLE_SESSION, {
      sessionId: 's1',
      serverId: 'srv1',
      active: true,
    })
    expect(result.ok).toBe(true)
    expect(mockDb.attachMcpToSession).toHaveBeenCalledWith('s1', 'srv1', true)
  })

  it('MCP_LIST_TOOLS returns session MCP links', async () => {
    const links = [{ server: { id: 'srv1' }, isActive: true }]
    mockDb.getSessionMcpServers.mockReturnValue(links)
    const result = await call(IPC.MCP_LIST_TOOLS, { sessionId: 's1' })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(links)
  })

  it('MCP_SAVE_SECRETS saves secrets', async () => {
    ;(CredentialStore.saveMcpSecrets as jest.Mock).mockResolvedValue(undefined)
    const result = await call(IPC.MCP_SAVE_SECRETS, {
      serverId: 'srv1',
      secrets: [{ key: 'API_KEY', type: 'env', value: 'abc' }],
    })
    expect(result.ok).toBe(true)
    expect(CredentialStore.saveMcpSecrets).toHaveBeenCalledWith('srv1', expect.any(Array))
  })

  it('MCP_DELETE_SECRETS deletes secrets', async () => {
    ;(CredentialStore.deleteMcpSecrets as jest.Mock).mockResolvedValue(undefined)
    const result = await call(IPC.MCP_DELETE_SECRETS, { serverId: 'srv1' })
    expect(result.ok).toBe(true)
    expect(CredentialStore.deleteMcpSecrets).toHaveBeenCalledWith('srv1')
  })

  it('MCP_LIST_SECRET_KEYS returns key list', async () => {
    const keys = ['API_KEY', 'AUTH_TOKEN']
    ;(CredentialStore.listMcpSecretKeys as jest.Mock).mockResolvedValue(keys)
    const result = await call(IPC.MCP_LIST_SECRET_KEYS, { serverId: 'srv1' })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(keys)
  })
})

// ─── Settings ─────────────────────────────────────────────────────────────────

describe('ipc-handlers — settings', () => {
  it('SETTINGS_GET returns current settings', async () => {
    const settings = { rlm: { provider: 'bedrock' } }
    mockDb.getSettings.mockReturnValue(settings)
    const result = await call(IPC.SETTINGS_GET)
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(settings)
  })

  it('SETTINGS_SAVE merges and saves settings', async () => {
    mockDb.getSettings.mockReturnValue({
      rlm: {
        provider: 'bedrock',
        modelId: 'claude-3',
        awsRegion: 'us-east-1',
        temperature: 0.7,
        maxTokens: 4096,
        maxIterations: 10,
      },
      nae: { enabled: false },
    })
    const result = await call(IPC.SETTINGS_SAVE, { rlm: { provider: 'anthropic' } })
    expect(result.ok).toBe(true)
    expect(mockDb.saveSettings).toHaveBeenCalled()
  })
})

// ─── App ──────────────────────────────────────────────────────────────────────

describe('ipc-handlers — app', () => {
  it('APP_OPEN_LOGS shows log file in finder', async () => {
    const { shell } = require('electron')
    const result = await call(IPC.APP_OPEN_LOGS)
    expect(result.ok).toBe(true)
    expect(shell.showItemInFolder).toHaveBeenCalledWith('/tmp/mira.log')
  })

  it('APP_GET_VERSION returns app version', async () => {
    const result = await call(IPC.APP_GET_VERSION)
    expect(result.ok).toBe(true)
    expect(result.data).toBe('1.2.3')
  })

  it('APP_CHECK_UPDATE returns hasUpdate: false', async () => {
    const result = await call(IPC.APP_CHECK_UPDATE)
    expect(result.ok).toBe(true)
    expect(result.data).toEqual({ hasUpdate: false })
  })

  it('APP_RESET_DATA clears db data', async () => {
    const result = await call(IPC.APP_RESET_DATA)
    expect(result.ok).toBe(true)
    expect(mockDb.clearAllData).toHaveBeenCalled()
    expect(require('fs/promises').rm).toHaveBeenCalledWith(expect.stringMatching(/memory$/), {
      recursive: true,
      force: true,
    })
  })
})

// ─── Error handling ───────────────────────────────────────────────────────────

describe('ipc-handlers — catch/err wrapper', () => {
  it('wraps thrown errors and returns err result', async () => {
    mockDb.listSessions.mockImplementation(() => {
      throw new Error('DB crash')
    })
    const result = await call(IPC.SESSIONS_LIST)
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/DB crash/)
  })
})

// ─── With optional opts (evalDb, evalWorkerManager, evalCapture) ────────────

describe('ipc-handlers — optional opts', () => {
  it('APP_RESET_DATA also clears evalDb when provided', async () => {
    const mockEvalDb = { clearAllData: jest.fn() }
    handlers.clear()
    mockIpcMain.handle.mockImplementation((channel: string, fn: (...args: any[]) => any) => {
      handlers.set(channel, fn)
    })
    setupIpcHandlers(mockIpcMain as any, mockWindow, mockDb as any, mockRlmManager as any, {
      evalDb: mockEvalDb as any,
    })
    await call(IPC.APP_RESET_DATA)
    expect(mockDb.clearAllData).toHaveBeenCalled()
    expect(mockEvalDb.clearAllData).toHaveBeenCalled()
  })
})

// ─── RLM_QUERY ────────────────────────────────────────────────────────────────

describe('ipc-handlers — RLM_QUERY', () => {
  it('simple query with no workflow/docs/skill calls rlmManager.sendQuery', async () => {
    mockDb.getSettings.mockReturnValue({
      rlm: { maxConcurrentSessions: 3 },
      nae: { enabled: false },
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)
    mockDb.getSessionWorkflow.mockReturnValue(null)

    const result = await call(IPC.RLM_QUERY, {
      sessionId: 'sess1',
      queryId: 'q1',
      prompt: 'Hello?',
    })
    expect(result.ok).toBe(true)
    expect(mockRlmManager.sendQuery).toHaveBeenCalledWith(
      'sess1',
      'q1',
      'Hello?',
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined
    )
  })

  it('returns ok and emits error to renderer when concurrency limit reached', async () => {
    mockDb.getSettings.mockReturnValue({
      rlm: { maxConcurrentSessions: 2 },
      nae: { enabled: false },
    })
    mockRlmManager.inFlightCount.mockReturnValue(2)

    const result = await call(IPC.RLM_QUERY, { sessionId: 'sess1', queryId: 'q1', prompt: 'Hi' })
    expect(result.ok).toBe(true)
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      IPC.EVT_RLM_ERROR,
      expect.objectContaining({ code: 'CONCURRENCY_LIMIT', sessionId: 'sess1' })
    )
    expect(mockRlmManager.sendQuery).not.toHaveBeenCalled()
  })

  it('includes document context when session has active documents', async () => {
    mockDb.getSettings.mockReturnValue({
      rlm: { maxConcurrentSessions: 3 },
      nae: { enabled: false },
    })
    mockDb.getSessionDocuments.mockReturnValue([
      {
        isActive: true,
        document: { filename: 'test.txt', content: 'doc content', parseStatus: 'done' },
      },
    ])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)
    mockDb.getSessionWorkflow.mockReturnValue(null)
    mockCheckContextBudget.mockReturnValueOnce({
      fitsWithoutReduction: true,
      documentContext: 'context string',
      workflowPrevOutput: undefined,
      conversationHistory: [],
      budget: {
        modelLimit: 128_000,
        effectiveLimit: 108_800,
        outputReserve: 16_384,
        systemPromptTokens: 0,
        queryTokens: 10,
        documentTokens: 100,
        workflowTokens: 0,
        historyTokens: 0,
        totalEstimated: 110,
        available: 108_690,
      },
      chunkReferences: [],
    })

    const result = await call(IPC.RLM_QUERY, { sessionId: 'sess1', queryId: 'q1', prompt: 'Hi' })
    expect(result.ok).toBe(true)
    expect(mockCheckContextBudget).toHaveBeenCalled()
    expect(mockRlmManager.sendQuery).toHaveBeenCalledWith(
      'sess1',
      'q1',
      'Hi',
      'context string',
      expect.any(Array),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined
    )
  })

  it('includes skill instructions when session has a skill', async () => {
    mockDb.getSettings.mockReturnValue({
      rlm: { maxConcurrentSessions: 3 },
      nae: { enabled: false },
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue({ instructions: 'Be concise', modelOverrides: null })
    mockDb.getSessionWorkflow.mockReturnValue(null)

    await call(IPC.RLM_QUERY, { sessionId: 'sess1', queryId: 'q1', prompt: 'Hi' })
    expect(mockRlmManager.sendQuery).toHaveBeenCalledWith(
      'sess1',
      'q1',
      'Hi',
      undefined,
      [],
      'Be concise',
      null,
      undefined,
      undefined,
      undefined
    )
  })

  it('sets workflowStep and transitions idle→running when workflow is idle', async () => {
    mockDb.getSettings.mockReturnValue({
      rlm: { maxConcurrentSessions: 3 },
      nae: { enabled: false },
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)
    mockDb.getSessionWorkflow.mockReturnValue({ status: 'idle', workflowId: 'wf1', currentStep: 0 })
    mockDb.getWorkflow.mockReturnValue({
      id: 'wf1',
      steps: [
        {
          id: 'step-1',
          stepOrder: 0,
          name: 'Step 1',
          promptTemplate: 'Do {{input}}',
          outputFormat: 'text',
        },
      ],
    })
    mockDb.updateWorkflowSessionStatus.mockReturnValue(undefined)

    await call(IPC.RLM_QUERY, { sessionId: 'sess1', queryId: 'q1', prompt: 'Run workflow' })
    expect(mockDb.updateWorkflowSessionStatus).toHaveBeenCalledWith('sess1', 'running')
    expect(mockRlmManager.sendQuery).toHaveBeenCalledWith(
      'sess1',
      'q1',
      'Run workflow',
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      expect.objectContaining({ id: 'step-1', stepOrder: 0 }),
      undefined
    )
  })

  it('does not set workflowStep when workflow is completed', async () => {
    mockDb.getSettings.mockReturnValue({
      rlm: { maxConcurrentSessions: 3 },
      nae: { enabled: false },
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)
    mockDb.getSessionWorkflow.mockReturnValue({
      status: 'completed',
      workflowId: 'wf1',
      currentStep: 2,
    })

    await call(IPC.RLM_QUERY, { sessionId: 'sess1', queryId: 'q1', prompt: 'Hi' })
    expect(mockRlmManager.sendQuery).toHaveBeenCalledWith(
      'sess1',
      'q1',
      'Hi',
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined
    )
  })

  it('restartWorkflow flag resets workflow session before querying', async () => {
    mockDb.getSettings.mockReturnValue({
      rlm: { maxConcurrentSessions: 3 },
      nae: { enabled: false },
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)
    // First call returns 'running', after reset returns 'idle'
    mockDb.getSessionWorkflow
      .mockReturnValueOnce({ status: 'running', workflowId: 'wf1', currentStep: 1 })
      .mockReturnValueOnce({ status: 'idle', workflowId: 'wf1', currentStep: 0 })
    mockDb.getWorkflow.mockReturnValue({
      id: 'wf1',
      steps: [
        {
          id: 'step-1',
          stepOrder: 0,
          name: 'Step 1',
          promptTemplate: 'Do {{input}}',
          outputFormat: 'text',
        },
      ],
    })
    mockDb.resetWorkflowSession.mockReturnValue(undefined)
    mockDb.updateWorkflowSessionStatus.mockReturnValue(undefined)

    await call(IPC.RLM_QUERY, {
      sessionId: 'sess1',
      queryId: 'q1',
      prompt: 'Restart!',
      restartWorkflow: true,
    })
    expect(mockDb.resetWorkflowSession).toHaveBeenCalledWith('sess1')
    expect(mockRlmManager.resetSession).toHaveBeenCalledWith('sess1')
  })
})

// ─── RLM_QUERY — CSV / large-doc path injection ───────────────────────────────

describe('ipc-handlers — RLM_QUERY large document (CSV) handling', () => {
  function setupDefaults() {
    mockDb.getSettings.mockReturnValue({
      rlm: { maxConcurrentSessions: 3 },
      nae: { enabled: false },
    })
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)
    mockDb.getSessionWorkflow.mockReturnValue(null)
  }

  it('passes CSV file path as largeDocumentPaths and excludes it from context', async () => {
    setupDefaults()
    mockDb.getSessionDocuments.mockReturnValue([
      {
        isActive: true,
        document: {
          filename: 'data.csv',
          content: 'col1,col2',
          parseStatus: 'done',
          mimeType: 'text/csv',
          filePath: '/uploads/data.csv',
        },
      },
    ])

    await call(IPC.RLM_QUERY, { sessionId: 'sess1', queryId: 'q1', prompt: 'Analyze' })

    // buildContextString should NOT have been called (no inline docs)
    expect(buildContextString).not.toHaveBeenCalled()
    // largeDocumentPaths arg (position 8) should contain the CSV path
    expect(mockRlmManager.sendQuery).toHaveBeenCalledWith(
      'sess1',
      'q1',
      'Analyze',
      undefined, // ctx — no inline docs
      [],
      undefined,
      undefined,
      ['/uploads/data.csv'], // largeDocumentPaths
      undefined,
      undefined
    )
  })

  it('passes multiple CSV paths when multiple CSVs are active', async () => {
    setupDefaults()
    mockDb.getSessionDocuments.mockReturnValue([
      {
        isActive: true,
        document: {
          filename: 'a.csv',
          content: '',
          parseStatus: 'done',
          mimeType: 'text/csv',
          filePath: '/uploads/a.csv',
        },
      },
      {
        isActive: true,
        document: {
          filename: 'b.csv',
          content: '',
          parseStatus: 'done',
          mimeType: 'text/csv',
          filePath: '/uploads/b.csv',
        },
      },
    ])

    await call(IPC.RLM_QUERY, { sessionId: 'sess1', queryId: 'q1', prompt: 'Compare' })

    const sendArgs = mockRlmManager.sendQuery.mock.calls[0]
    expect(sendArgs[7]).toEqual(['/uploads/a.csv', '/uploads/b.csv'])
  })

  it('builds inline context string for non-CSV docs and omits largeDocumentPaths when no CSV', async () => {
    setupDefaults()
    mockDb.getSessionDocuments.mockReturnValue([
      {
        isActive: true,
        document: {
          filename: 'notes.txt',
          content: 'some text',
          parseStatus: 'done',
          mimeType: 'text/plain',
        },
      },
    ])
    mockCheckContextBudget.mockReturnValueOnce({
      fitsWithoutReduction: true,
      documentContext: 'notes context',
      workflowPrevOutput: undefined,
      conversationHistory: [],
      budget: {
        modelLimit: 128_000,
        effectiveLimit: 108_800,
        outputReserve: 16_384,
        systemPromptTokens: 0,
        queryTokens: 10,
        documentTokens: 100,
        workflowTokens: 0,
        historyTokens: 0,
        totalEstimated: 110,
        available: 108_690,
      },
      chunkReferences: [],
    })

    await call(IPC.RLM_QUERY, { sessionId: 'sess1', queryId: 'q1', prompt: 'Summarize' })

    expect(mockCheckContextBudget).toHaveBeenCalled()
    expect(mockRlmManager.sendQuery).toHaveBeenCalledWith(
      'sess1',
      'q1',
      'Summarize',
      'notes context',
      [],
      undefined,
      undefined,
      undefined, // no CSV → largeDocumentPaths is undefined
      undefined,
      undefined
    )
  })

  it('builds inline context for non-CSV docs AND passes CSV paths separately', async () => {
    setupDefaults()
    mockDb.getSessionDocuments.mockReturnValue([
      {
        isActive: true,
        document: {
          filename: 'notes.txt',
          content: 'some text',
          parseStatus: 'done',
          mimeType: 'text/plain',
        },
      },
      {
        isActive: true,
        document: {
          filename: 'data.csv',
          content: 'col1,col2',
          parseStatus: 'done',
          mimeType: 'text/csv',
          filePath: '/uploads/data.csv',
        },
      },
    ])
    mockCheckContextBudget.mockReturnValueOnce({
      fitsWithoutReduction: true,
      documentContext: 'notes context',
      workflowPrevOutput: undefined,
      conversationHistory: [],
      budget: {
        modelLimit: 128_000,
        effectiveLimit: 108_800,
        outputReserve: 16_384,
        systemPromptTokens: 0,
        queryTokens: 10,
        documentTokens: 100,
        workflowTokens: 0,
        historyTokens: 0,
        totalEstimated: 110,
        available: 108_690,
      },
      chunkReferences: [],
    })

    await call(IPC.RLM_QUERY, { sessionId: 'sess1', queryId: 'q1', prompt: 'Mixed' })

    const sendArgs = mockRlmManager.sendQuery.mock.calls[0]
    expect(sendArgs[3]).toBe('notes context') // ctx from inline docs
    expect(sendArgs[7]).toEqual(['/uploads/data.csv']) // CSV path separated out
  })

  it('excludes CSV docs with no filePath from largeDocumentPaths', async () => {
    setupDefaults()
    mockDb.getSessionDocuments.mockReturnValue([
      {
        isActive: true,
        document: {
          filename: 'data.csv',
          content: '',
          parseStatus: 'done',
          mimeType: 'text/csv',
          filePath: null,
        },
      },
    ])

    await call(IPC.RLM_QUERY, { sessionId: 'sess1', queryId: 'q1', prompt: 'Analyze' })

    // filePath is null → filtered out → undefined passed
    expect(mockRlmManager.sendQuery).toHaveBeenCalledWith(
      'sess1',
      'q1',
      'Analyze',
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined
    )
  })

  it('ignores inactive CSV documents', async () => {
    setupDefaults()
    mockDb.getSessionDocuments.mockReturnValue([
      {
        isActive: false,
        document: {
          filename: 'inactive.csv',
          content: '',
          parseStatus: 'done',
          mimeType: 'text/csv',
          filePath: '/uploads/inactive.csv',
        },
      },
    ])

    await call(IPC.RLM_QUERY, { sessionId: 'sess1', queryId: 'q1', prompt: 'Hello' })

    const sendArgs = mockRlmManager.sendQuery.mock.calls[0]
    expect(sendArgs[7]).toBeUndefined()
  })

  it('ignores CSV documents whose parse has not completed', async () => {
    setupDefaults()
    mockDb.getSessionDocuments.mockReturnValue([
      {
        isActive: true,
        document: {
          filename: 'pending.csv',
          content: '',
          parseStatus: 'pending',
          mimeType: 'text/csv',
          filePath: '/uploads/pending.csv',
        },
      },
    ])

    await call(IPC.RLM_QUERY, { sessionId: 'sess1', queryId: 'q1', prompt: 'Hello' })

    const sendArgs = mockRlmManager.sendQuery.mock.calls[0]
    expect(sendArgs[7]).toBeUndefined()
  })
})

// ─── SETTINGS_SAVE extended ───────────────────────────────────────────────────

describe('ipc-handlers — SETTINGS_SAVE with RLM/NAE config changes', () => {
  const mockNaeManager = {
    isRunning: jest.fn().mockReturnValue(false),
    reinitialize: jest.fn().mockResolvedValue(undefined),
    shutdown: jest.fn().mockResolvedValue(undefined),
  }

  function setupWithNae() {
    handlers.clear()
    mockIpcMain.handle.mockImplementation((channel: string, fn: (...args: any[]) => any) => {
      handlers.set(channel, fn)
    })
    setupIpcHandlers(mockIpcMain as any, mockWindow, mockDb as any, mockRlmManager as any, {
      naeManager: mockNaeManager as any,
    })
  }

  beforeEach(() => {
    jest.clearAllMocks()
    setupWithNae()
  })

  it('calls rlmManager.reinitialize when RLM config changes', async () => {
    mockRlmManager.isRunning.mockReturnValue(true)
    mockDb.getSettings.mockReturnValue({
      rlm: {
        provider: 'bedrock',
        modelId: 'claude-3',
        awsRegion: 'us-east-1',
        temperature: 0.7,
        maxTokens: 4096,
        maxIterations: 10,
      },
      nae: { enabled: false },
    })

    await call(IPC.SETTINGS_SAVE, {
      rlm: {
        provider: 'anthropic',
        modelId: 'claude-3',
        awsRegion: 'us-east-1',
        temperature: 0.7,
        maxTokens: 4096,
        maxIterations: 10,
      },
      nae: { enabled: false },
    })
    expect(mockRlmManager.reinitialize).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'anthropic' })
    )
  })

  it('does not reinitialize RLM when config is unchanged', async () => {
    mockRlmManager.isRunning.mockReturnValue(true)
    mockDb.getSettings.mockReturnValue({
      rlm: {
        provider: 'bedrock',
        modelId: 'claude-3',
        awsRegion: 'us-east-1',
        temperature: 0.7,
        maxTokens: 4096,
        maxIterations: 10,
      },
      nae: { enabled: false },
    })

    await call(IPC.SETTINGS_SAVE, {
      rlm: {
        provider: 'bedrock',
        modelId: 'claude-3',
        awsRegion: 'us-east-1',
        temperature: 0.7,
        maxTokens: 4096,
        maxIterations: 10,
      },
      nae: { enabled: false },
    })
    expect(mockRlmManager.reinitialize).not.toHaveBeenCalled()
  })

  it('calls naeManager.reinitialize when NAE is toggled ON', async () => {
    mockNaeManager.isRunning.mockReturnValue(false)
    mockDb.getSettings.mockReturnValue({
      rlm: { provider: 'bedrock' },
      nae: { enabled: false, provider: 'bedrock', modelId: 'claude-3' },
    })

    await call(IPC.SETTINGS_SAVE, {
      rlm: { provider: 'bedrock' },
      nae: { enabled: true, provider: 'bedrock', modelId: 'claude-3' },
    })
    expect(mockNaeManager.reinitialize).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'bedrock', modelId: 'claude-3' })
    )
  })

  it('calls naeManager.shutdown when NAE is toggled OFF', async () => {
    mockNaeManager.isRunning.mockReturnValue(true)
    mockDb.getSettings.mockReturnValue({
      rlm: { provider: 'bedrock' },
      nae: { enabled: true, provider: 'bedrock', modelId: 'claude-3' },
    })

    await call(IPC.SETTINGS_SAVE, {
      rlm: { provider: 'bedrock' },
      nae: { enabled: false },
    })
    expect(mockNaeManager.shutdown).toHaveBeenCalled()
  })

  it('calls naeManager.reinitialize when NAE config changes while enabled', async () => {
    mockNaeManager.isRunning.mockReturnValue(true)
    mockDb.getSettings.mockReturnValue({
      rlm: { provider: 'bedrock' },
      nae: {
        enabled: true,
        provider: 'bedrock',
        modelId: 'claude-3',
        contextBudgetCeiling: 100000,
        maxOutputTokens: 4096,
        compactionWarnThreshold: 0.75,
        maxSubAgents: 4,
        subAgentParallelism: 2,
        mcpToolTimeout: 10,
        baseUrl: undefined,
      },
    })

    await call(IPC.SETTINGS_SAVE, {
      rlm: { provider: 'bedrock' },
      nae: {
        enabled: true,
        provider: 'anthropic',
        modelId: 'claude-3',
        contextBudgetCeiling: 100000,
        maxOutputTokens: 4096,
        compactionWarnThreshold: 0.75,
        maxSubAgents: 4,
        subAgentParallelism: 2,
        mcpToolTimeout: 10,
      },
    })
    expect(mockNaeManager.reinitialize).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'anthropic' })
    )
  })
})

// ─── workflowStepCallback (registered by setupIpcHandlers on rlmManager) ─────

describe('ipc-handlers — workflowStepCallback', () => {
  function getStepCallback() {
    return (mockRlmManager.setWorkflowStepCallback as jest.Mock).mock.calls[0]?.[0]
  }

  it('emits EVT_WORKFLOW_COMPLETE when all steps are done', () => {
    const cb = getStepCallback()
    mockDb.getSessionWorkflow.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 0,
    })
    mockDb.getWorkflow.mockReturnValue({
      steps: [{ id: 'step-1', stepOrder: 0, name: 'Step 1' }],
    })
    mockDb.advanceWorkflowStep.mockReturnValue({ status: 'completed', workflowId: 'wf1' })

    cb({
      sessionId: 'sess1',
      stepId: 'step-1',
      stepOrder: 0,
      output: 'final output',
      queryId: 'q1',
    })

    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      IPC.EVT_WORKFLOW_COMPLETE,
      expect.objectContaining({ sessionId: 'sess1', workflowId: 'wf1' })
    )
  })

  it('fires next step query when workflow is still running', async () => {
    // First send a RLM_QUERY to populate workflowSessions accumulator
    mockDb.getSettings.mockReturnValue({
      rlm: { maxConcurrentSessions: 3 },
      nae: { enabled: false },
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)
    mockDb.getSessionWorkflow.mockReturnValue({ status: 'idle', workflowId: 'wf1', currentStep: 0 })
    mockDb.getWorkflow.mockReturnValue({
      id: 'wf1',
      steps: [
        {
          id: 'step-1',
          stepOrder: 0,
          name: 'Analyze',
          promptTemplate: 'Analyze {{input}}',
          outputFormat: 'text',
        },
        {
          id: 'step-2',
          stepOrder: 1,
          name: 'Summarize',
          promptTemplate: 'Summarize {{prev_output}}',
          outputFormat: 'text',
        },
      ],
    })
    mockDb.updateWorkflowSessionStatus.mockReturnValue(undefined)
    await call(IPC.RLM_QUERY, { sessionId: 'sess1', queryId: 'q1', prompt: 'My original prompt' })

    // Now invoke the callback
    const cb = getStepCallback()
    mockDb.advanceWorkflowStep.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 1,
    })
    mockRlmManager.sendQuery.mockClear()
    ;(mockWindow.webContents.send as jest.Mock).mockClear()

    cb({
      sessionId: 'sess1',
      stepId: 'step-1',
      stepOrder: 0,
      output: 'step 1 output',
      queryId: 'q1',
    })

    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      IPC.EVT_WORKFLOW_STEP_START,
      expect.objectContaining({ sessionId: 'sess1', stepOrder: 1 })
    )
    expect(mockRlmManager.sendQuery).toHaveBeenCalledWith(
      'sess1',
      expect.any(String),
      'My original prompt',
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      expect.objectContaining({ stepOrder: 1, name: 'Summarize' }),
      expect.any(String)
    )
  })

  it('handles missing session accumulator gracefully', () => {
    const cb = getStepCallback()
    mockDb.getSessionWorkflow.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 0,
    })
    mockDb.getWorkflow.mockReturnValue({
      steps: [{ id: 'step-1', stepOrder: 0, name: 'Step 1' }],
    })
    mockDb.advanceWorkflowStep.mockReturnValue({ status: 'completed', workflowId: 'wf1' })

    // No prior RLM_QUERY → no workflowSessions entry
    expect(() =>
      cb({
        sessionId: 'sess-no-accumulator',
        stepId: 'step-1',
        stepOrder: 0,
        output: 'out',
        queryId: 'q1',
      })
    ).not.toThrow()
  })

  it('pauses at human_review step and emits EVT_WORKFLOW_HUMAN_REVIEW', () => {
    // Populate accumulator
    mockDb.getSettings.mockReturnValue({
      rlm: { maxConcurrentSessions: 3 },
      nae: { enabled: false },
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)
    mockDb.getSessionWorkflow.mockReturnValue({ status: 'idle', workflowId: 'wf1', currentStep: 0 })
    mockDb.getWorkflow.mockReturnValue({
      id: 'wf1',
      steps: [
        {
          id: 'step-1',
          stepOrder: 0,
          name: 'Analyze',
          promptTemplate: 'Analyze',
          outputFormat: 'text',
          stepType: 'default',
        },
        {
          id: 'step-hr',
          stepOrder: 1,
          name: 'Review',
          promptTemplate: 'Review: {{prev_output}}',
          outputFormat: 'text',
          stepType: 'human_review',
        },
      ],
    })
    mockDb.updateWorkflowSessionStatus.mockReturnValue(undefined)

    // Populate accumulator via RLM_QUERY
    call(IPC.RLM_QUERY, { sessionId: 'sessHR', queryId: 'q1', prompt: 'Original' })

    const cb = getStepCallback()
    mockDb.advanceWorkflowStep.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 1,
    })
    ;(mockWindow.webContents.send as jest.Mock).mockClear()
    mockRlmManager.sendQuery.mockClear()

    cb({ sessionId: 'sessHR', stepId: 'step-1', stepOrder: 0, output: 'step 1 out', queryId: 'q1' })

    expect(mockDb.updateWorkflowSessionStatus).toHaveBeenCalledWith('sessHR', 'paused')
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      IPC.EVT_WORKFLOW_HUMAN_REVIEW,
      expect.objectContaining({ sessionId: 'sessHR', stepId: 'step-hr' })
    )
    expect(mockRlmManager.sendQuery).not.toHaveBeenCalled()
  })
})

// ─── RLM_QUERY — paused (human review already triggered) ─────────────────────

describe('ipc-handlers — RLM_QUERY paused workflow', () => {
  it('advances past human_review and fires next step when paused', async () => {
    mockDb.getSettings.mockReturnValue({
      rlm: { maxConcurrentSessions: 3 },
      nae: { enabled: false },
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)

    // Populate accumulator via idle RLM_QUERY
    mockDb.getSessionWorkflow.mockReturnValueOnce({
      status: 'idle',
      workflowId: 'wf1',
      currentStep: 0,
    })
    mockDb.getWorkflow.mockReturnValueOnce({
      id: 'wf1',
      steps: [
        {
          id: 'step-1',
          stepOrder: 0,
          name: 'Analyze',
          promptTemplate: 'A',
          outputFormat: 'text',
          stepType: 'default',
        },
      ],
    })
    mockDb.updateWorkflowSessionStatus.mockReturnValue(undefined)
    await call(IPC.RLM_QUERY, { sessionId: 'sessNew2', queryId: 'q1', prompt: 'Original Q' })

    // Now human review path
    mockDb.getSessionWorkflow.mockReturnValueOnce({
      status: 'paused',
      workflowId: 'wf1',
      currentStep: 1,
    })
    mockDb.getWorkflow.mockReturnValueOnce({
      id: 'wf1',
      steps: [
        {
          id: 'step-1',
          stepOrder: 0,
          name: 'Analyze',
          promptTemplate: 'A',
          outputFormat: 'text',
          stepType: 'default',
        },
        {
          id: 'step-hr',
          stepOrder: 1,
          name: 'Review',
          promptTemplate: 'Review',
          outputFormat: 'text',
          stepType: 'human_review',
        },
        {
          id: 'step-3',
          stepOrder: 2,
          name: 'Conclude',
          promptTemplate: 'C',
          outputFormat: 'text',
          stepType: 'default',
        },
      ],
    })
    mockDb.advanceWorkflowStep.mockReturnValueOnce({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 2,
    })
    mockDb.getWorkflow.mockReturnValueOnce({
      id: 'wf1',
      steps: [
        {
          id: 'step-1',
          stepOrder: 0,
          name: 'Analyze',
          promptTemplate: 'A',
          outputFormat: 'text',
          stepType: 'default',
        },
        {
          id: 'step-hr',
          stepOrder: 1,
          name: 'Review',
          promptTemplate: 'Review',
          outputFormat: 'text',
          stepType: 'human_review',
        },
        {
          id: 'step-3',
          stepOrder: 2,
          name: 'Conclude',
          promptTemplate: 'C',
          outputFormat: 'text',
          stepType: 'default',
        },
      ],
    })
    mockRlmManager.sendQuery.mockClear()
    ;(mockWindow.webContents.send as jest.Mock).mockClear()

    const result = await call(IPC.RLM_QUERY, {
      sessionId: 'sessNew2',
      queryId: 'q2',
      prompt: 'My review',
    })
    expect(result.ok).toBe(true)
    expect(mockDb.updateWorkflowSessionStatus).toHaveBeenCalledWith('sessNew2', 'running')
    expect(mockRlmManager.sendQuery).toHaveBeenCalledWith(
      'sessNew2',
      expect.any(String),
      'Original Q',
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      expect.objectContaining({ stepOrder: 2 }),
      expect.any(String)
    )
  })

  it('emits WORKFLOW_COMPLETE when paused workflow completes at human_review', async () => {
    mockDb.getSettings.mockReturnValue({
      rlm: { maxConcurrentSessions: 3 },
      nae: { enabled: false },
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)
    mockDb.getSessionWorkflow.mockReturnValue({
      status: 'paused',
      workflowId: 'wf1',
      currentStep: 1,
    })
    mockDb.getWorkflow.mockReturnValue({
      id: 'wf1',
      steps: [
        {
          id: 'step-hr',
          stepOrder: 1,
          name: 'Review',
          promptTemplate: 'Review',
          outputFormat: 'text',
          stepType: 'human_review',
        },
      ],
    })
    mockDb.updateWorkflowSessionStatus.mockReturnValue(undefined)
    mockDb.advanceWorkflowStep.mockReturnValue({ status: 'completed', workflowId: 'wf1' })
    mockRlmManager.sendQuery.mockClear()

    const result = await call(IPC.RLM_QUERY, {
      sessionId: 'sessComp2',
      queryId: 'q1',
      prompt: 'Done',
    })
    expect(result.ok).toBe(true)
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      IPC.EVT_WORKFLOW_COMPLETE,
      expect.objectContaining({ sessionId: 'sessComp2' })
    )
    expect(mockRlmManager.sendQuery).not.toHaveBeenCalled()
  })

  it('re-initializes accumulator when workflow is running but no entry exists', async () => {
    mockDb.getSettings.mockReturnValue({
      rlm: { maxConcurrentSessions: 3 },
      nae: { enabled: false },
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)
    mockDb.getSessionWorkflow.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 1,
    })
    mockDb.getWorkflow.mockReturnValue({
      id: 'wf1',
      steps: [
        {
          id: 'step-2',
          stepOrder: 1,
          name: 'Step 2',
          promptTemplate: 'Do it',
          outputFormat: 'text',
        },
      ],
    })

    const result = await call(IPC.RLM_QUERY, {
      sessionId: 'sessRunning2',
      queryId: 'q1',
      prompt: 'Continue',
    })
    expect(result.ok).toBe(true)
    expect(mockRlmManager.sendQuery).toHaveBeenCalledWith(
      'sessRunning2',
      'q1',
      'Continue',
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      expect.objectContaining({ stepOrder: 1 }),
      undefined
    )
  })
})

// ─── DOCS_UPLOAD ─────────────────────────────────────────────────────────────

describe('ipc-handlers — DOCS_UPLOAD', () => {
  let readFileMock: jest.Mock
  let parseDocMock: jest.Mock

  beforeEach(() => {
    jest.clearAllMocks()
    handlers.clear()
    mockIpcMain.handle.mockImplementation((channel: string, fn: (...args: any[]) => any) => {
      handlers.set(channel, fn)
    })
    setupIpcHandlers(mockIpcMain as any, mockWindow, mockDb as any, mockRlmManager as any)
    readFileMock = require('fs/promises').readFile as jest.Mock
    parseDocMock = require('../../../main/document-parser').parseDocument as jest.Mock
  })

  it('returns err when file path equals filename (no real path)', async () => {
    const result = await call(IPC.DOCS_UPLOAD, {
      filename: 'test.pdf',
      filePath: 'test.pdf',
      mimeType: 'application/pdf',
      size: 100,
    })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/filePath is required/)
  })

  it('returns err when file is too large', async () => {
    const result = await call(IPC.DOCS_UPLOAD, {
      filename: 'big.pdf',
      filePath: '/tmp/big.pdf',
      mimeType: 'application/pdf',
      size: 51 * 1024 * 1024, // 51 MB
    })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/too large/)
  })

  it('returns err when readFile fails', async () => {
    readFileMock.mockRejectedValueOnce(new Error('ENOENT'))
    const result = await call(IPC.DOCS_UPLOAD, {
      filename: 'missing.pdf',
      filePath: '/tmp/missing.pdf',
      mimeType: 'application/pdf',
      size: 100,
    })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/Cannot read file/)
  })

  it('creates document and emits parse-progress on successful upload', async () => {
    readFileMock.mockResolvedValueOnce(Buffer.from('pdf content'))
    mockDb.createDocument.mockReturnValue({
      id: 'doc1',
      filename: 'test.pdf',
      filePath: '/tmp/test.pdf',
      size: 11,
      mimeType: 'application/pdf',
      content: 'draft',
      chunkCount: 0,
      parseStatus: 'parsing',
      metadata: {},
    })
    parseDocMock.mockResolvedValueOnce({
      content: 'parsed',
      chunks: [],
      chunkCount: 3,
      metadata: {},
    })

    const result = await call(IPC.DOCS_UPLOAD, {
      filename: 'test.pdf',
      filePath: '/tmp/test.pdf',
      mimeType: 'application/pdf',
      size: 100,
    })
    expect(result.ok).toBe(true)
    expect(mockDb.createDocument).toHaveBeenCalled()
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      IPC.EVT_DOC_PARSE_PROGRESS,
      expect.objectContaining({ documentId: 'doc1', status: 'parsing' })
    )
    await new Promise((r) => setTimeout(r, 0))
    expect(mockDb.updateDocumentParsed).toHaveBeenCalledWith('doc1', 'parsed', 3, 'done')
  })

  it('emits parse error on parseDocument rejection', async () => {
    readFileMock.mockResolvedValueOnce(Buffer.from('pdf content'))
    mockDb.createDocument.mockReturnValue({
      id: 'doc2',
      filename: 'bad.pdf',
      filePath: '/tmp/bad.pdf',
      size: 11,
      mimeType: 'application/pdf',
      content: '',
      chunkCount: 0,
      parseStatus: 'parsing',
      metadata: {},
    })
    parseDocMock.mockRejectedValueOnce(new Error('parse failed'))

    await call(IPC.DOCS_UPLOAD, {
      filename: 'bad.pdf',
      filePath: '/tmp/bad.pdf',
      mimeType: 'application/pdf',
      size: 100,
    })
    await new Promise((r) => setTimeout(r, 0))
    expect(mockDb.updateDocumentParsed).toHaveBeenCalledWith('doc2', '', 0, 'error', 'parse failed')
  })
})

// ─── Credential handlers with evalWorkerManager ───────────────────────────────

describe('ipc-handlers — credential handlers with evalWorkerManager', () => {
  const mockEvalWorkerManager = { refreshCredentials: jest.fn().mockResolvedValue(undefined) }

  function setupWithEvalWorker() {
    handlers.clear()
    mockIpcMain.handle.mockImplementation((channel: string, fn: (...args: any[]) => any) => {
      handlers.set(channel, fn)
    })
    setupIpcHandlers(mockIpcMain as any, mockWindow, mockDb as any, mockRlmManager as any, {
      evalWorkerManager: mockEvalWorkerManager as any,
    })
  }

  beforeEach(() => {
    jest.clearAllMocks()
    setupWithEvalWorker()
  })

  it('CREDS_AWS_SAVE calls evalWorkerManager.refreshCredentials', async () => {
    ;(CredentialStore.saveAwsCredentials as jest.Mock).mockResolvedValue(undefined)
    await call(IPC.CREDS_AWS_SAVE, { accessKeyId: 'A', secretAccessKey: 'B', region: 'us-east-1' })
    await new Promise((r) => setTimeout(r, 0))
    expect(mockEvalWorkerManager.refreshCredentials).toHaveBeenCalled()
  })

  it('CREDS_AWS_CLEAR calls evalWorkerManager.refreshCredentials', async () => {
    ;(CredentialStore.deleteAwsCredentials as jest.Mock).mockResolvedValue(undefined)
    await call(IPC.CREDS_AWS_CLEAR)
    await new Promise((r) => setTimeout(r, 0))
    expect(mockEvalWorkerManager.refreshCredentials).toHaveBeenCalled()
  })

  it('CREDS_TOKENS_SAVE calls evalWorkerManager.refreshCredentials', async () => {
    ;(CredentialStore.saveToken as jest.Mock).mockResolvedValue({
      id: 't1',
      label: 'test',
      envVar: 'TEST',
      value: 'val',
      description: '',
    })
    await call(IPC.CREDS_TOKENS_SAVE, { label: 'test', envVar: 'TEST', value: 'val' })
    await new Promise((r) => setTimeout(r, 0))
    expect(mockEvalWorkerManager.refreshCredentials).toHaveBeenCalled()
  })

  it('CREDS_TOKENS_DELETE calls evalWorkerManager.refreshCredentials', async () => {
    ;(CredentialStore.deleteToken as jest.Mock).mockResolvedValue(undefined)
    await call(IPC.CREDS_TOKENS_DELETE, { id: 't1' })
    await new Promise((r) => setTimeout(r, 0))
    expect(mockEvalWorkerManager.refreshCredentials).toHaveBeenCalled()
  })
})

// ─── setupEvalIpcHandlers called when all eval opts present ───────────────────

describe('ipc-handlers — setupEvalIpcHandlers invoked when eval opts provided', () => {
  it('calls setupEvalIpcHandlers when evalDb, evalWorkerManager, evalCapture are all provided', () => {
    const { setupEvalIpcHandlers } = require('../../../main/eval-ipc-handlers')
    ;(setupEvalIpcHandlers as jest.Mock).mockClear()
    handlers.clear()
    mockIpcMain.handle.mockImplementation((channel: string, fn: (...args: any[]) => any) => {
      handlers.set(channel, fn)
    })
    setupIpcHandlers(mockIpcMain as any, mockWindow, mockDb as any, mockRlmManager as any, {
      evalDb: {} as any,
      evalWorkerManager: {} as any,
      evalCapture: {} as any,
    })
    expect(setupEvalIpcHandlers).toHaveBeenCalled()
  })
})

// ─── dialog:confirm with is.dev = true ────────────────────────────────────────

describe('ipc-handlers — dialog:confirm dev path', () => {
  it('uses __dirname path when is.dev = true', async () => {
    const isModule = require('@electron-toolkit/utils')
    const originalDev = isModule.is.dev
    isModule.is.dev = true
    try {
      const { dialog } = require('electron')
      ;(dialog.showMessageBox as jest.Mock).mockResolvedValue({ response: 1 })
      const result = await call('dialog:confirm', { message: 'Are you sure?' })
      expect(result.ok).toBe(true)
      expect(result.data).toBe(true)
    } finally {
      isModule.is.dev = originalDev
    }
  })
})

// ─── RLM_QUERY — workflow restartWorkflow:true ────────────────────────────────

describe('ipc-handlers — RLM_QUERY workflow restartWorkflow branch', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    handlers.clear()
    mockIpcMain.handle.mockImplementation((channel: string, fn: (...args: any[]) => any) => {
      handlers.set(channel, fn)
    })
    setupIpcHandlers(mockIpcMain as any, mockWindow, mockDb as any, mockRlmManager as any)
    mockDb.getSettings.mockReturnValue({
      rlm: { maxConcurrentSessions: 3 },
      nae: { enabled: false },
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)
  })

  it('resets session inline when restartWorkflow:true and sw status is running', async () => {
    mockDb.getSessionWorkflow
      .mockReturnValueOnce({ status: 'running', workflowId: 'wf1', currentStep: 1 })
      .mockReturnValueOnce({ status: 'idle', workflowId: 'wf1', currentStep: 0 })
    mockDb.getWorkflow.mockReturnValue({
      id: 'wf1',
      steps: [
        { id: 'step-1', stepOrder: 0, name: 'S1', promptTemplate: 'T', outputFormat: 'text' },
      ],
    })
    mockDb.resetWorkflowSession.mockReturnValue(undefined)
    mockDb.updateWorkflowSessionStatus.mockReturnValue(undefined)

    const result = await call(IPC.RLM_QUERY, {
      sessionId: 'sessR',
      queryId: 'q1',
      prompt: 'Restart query',
      restartWorkflow: true,
    })
    expect(result.ok).toBe(true)
    expect(mockDb.resetWorkflowSession).toHaveBeenCalledWith('sessR')
    expect(mockRlmManager.resetSession).toHaveBeenCalledWith('sessR')
  })

  it('does not reset when restartWorkflow:true but sw is already idle', async () => {
    mockDb.getSessionWorkflow.mockReturnValue({
      status: 'idle',
      workflowId: 'wf1',
      currentStep: 0,
    })
    mockDb.getWorkflow.mockReturnValue({
      id: 'wf1',
      steps: [
        { id: 'step-1', stepOrder: 0, name: 'S1', promptTemplate: 'T', outputFormat: 'text' },
      ],
    })
    mockDb.updateWorkflowSessionStatus.mockReturnValue(undefined)

    await call(IPC.RLM_QUERY, {
      sessionId: 'sessIdle',
      queryId: 'q1',
      prompt: 'No reset',
      restartWorkflow: true,
    })
    expect(mockDb.resetWorkflowSession).not.toHaveBeenCalled()
  })
})

// ─── RLM_QUERY — workflow step not found ─────────────────────────────────────

describe('ipc-handlers — RLM_QUERY workflow step not found', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    handlers.clear()
    mockIpcMain.handle.mockImplementation((channel: string, fn: (...args: any[]) => any) => {
      handlers.set(channel, fn)
    })
    setupIpcHandlers(mockIpcMain as any, mockWindow, mockDb as any, mockRlmManager as any)
    mockDb.getSettings.mockReturnValue({
      rlm: { maxConcurrentSessions: 3 },
      nae: { enabled: false },
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)
  })

  it('proceeds with no workflowStep when step is not found in workflow', async () => {
    mockDb.getSessionWorkflow.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 99,
    })
    mockDb.getWorkflow.mockReturnValue({
      id: 'wf1',
      steps: [
        { id: 'step-1', stepOrder: 0, name: 'S1', promptTemplate: 'T', outputFormat: 'text' },
      ],
    })

    const result = await call(IPC.RLM_QUERY, {
      sessionId: 'sessNoStep',
      queryId: 'q1',
      prompt: 'go',
    })
    expect(result.ok).toBe(true)
    // sendQuery is called but with undefined workflowStep
    expect(mockRlmManager.sendQuery).toHaveBeenCalledWith(
      'sessNoStep',
      'q1',
      'go',
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      undefined,
      undefined
    )
  })

  it('proceeds with no workflowStep when workflow is not found', async () => {
    mockDb.getSessionWorkflow.mockReturnValue({
      status: 'idle',
      workflowId: 'wf-missing',
      currentStep: 0,
    })
    mockDb.getWorkflow.mockReturnValue(null)

    const result = await call(IPC.RLM_QUERY, {
      sessionId: 'sessMissingWf',
      queryId: 'q1',
      prompt: 'go',
    })
    expect(result.ok).toBe(true)
    expect(mockRlmManager.sendQuery).toHaveBeenCalled()
  })
})

// ─── workflowStepCallback — missing step and empty originalPrompt ─────────────

describe('ipc-handlers — workflowStepCallback edge cases', () => {
  function getStepCallback() {
    return (mockRlmManager.setWorkflowStepCallback as jest.Mock).mock.calls[0]?.[0]
  }

  it('warns when next step is not found and returns without sending query', () => {
    const cb = getStepCallback()
    mockDb.getSessionWorkflow.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 0,
    })
    mockDb.getWorkflow.mockReturnValue({ id: 'wf1', steps: [] })
    mockDb.advanceWorkflowStep.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 0,
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)

    // Provide next step lookup to fail (empty steps)
    mockDb.getWorkflow
      .mockReturnValueOnce(null) // for getSessionWorkflow lookup
      .mockReturnValueOnce({ id: 'wf1', steps: [] }) // for next step lookup

    expect(() =>
      cb({ sessionId: 'sess-no-step', stepId: 's1', stepOrder: 0, output: 'out', queryId: 'q1' })
    ).not.toThrow()
    expect(mockRlmManager.sendQuery).not.toHaveBeenCalled()
  })

  it('uses output as fallback when originalPrompt is empty (no session accumulator)', () => {
    const cb = getStepCallback()
    // getSessionWorkflow for the current step lookup inside callback
    mockDb.getSessionWorkflow.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 0,
    })
    // First getWorkflow call for completedStep name
    mockDb.getWorkflow.mockReturnValueOnce({
      id: 'wf1',
      steps: [
        { id: 'step-1', stepOrder: 0, name: 'Step 1', promptTemplate: 'A', outputFormat: 'text' },
      ],
    })
    mockDb.advanceWorkflowStep.mockReturnValue({
      status: 'running',
      workflowId: 'wf1',
      currentStep: 1,
    })
    // Second getWorkflow for next step lookup
    mockDb.getWorkflow.mockReturnValueOnce({
      id: 'wf1',
      steps: [
        { id: 'step-1', stepOrder: 0, name: 'Step 1', promptTemplate: 'A', outputFormat: 'text' },
        { id: 'step-2', stepOrder: 1, name: 'Step 2', promptTemplate: 'B', outputFormat: 'text' },
      ],
    })
    mockDb.getSessionDocuments.mockReturnValue([])
    mockDb.getSessionMcpServers.mockReturnValue([])
    mockDb.listMcpServers.mockReturnValue([])
    mockDb.getSessionSkill.mockReturnValue(null)

    // No prior RLM_QUERY → no workflowSessions entry → originalPrompt will be empty
    cb({
      sessionId: 'sess-empty-prompt',
      stepId: 'step-1',
      stepOrder: 0,
      output: 'fallback output',
      queryId: 'q1',
    })

    expect(mockRlmManager.sendQuery).toHaveBeenCalledWith(
      'sess-empty-prompt',
      expect.any(String),
      expect.any(String), // uses output slice as fallback
      undefined,
      [],
      undefined,
      undefined,
      undefined,
      expect.objectContaining({ stepOrder: 1 }),
      expect.any(String)
    )
  })
})
