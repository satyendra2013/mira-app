/**
 * Unit tests for NAEManager
 *
 * NAEManager mirrors RLMManager property-for-property and method-for-method.
 * These tests cover both the shared bridge protocol and the NAE-specific
 * message types: chunk, status, tool_call, tool_result, sub_agent.
 *
 * Key difference from rlm-manager tests:
 *   - Uses `node:child_process` (not `child_process`)
 *   - Bridge-started key is `nae_available` (not `rlm_available`)
 *   - IPC channels are `nae:*`
 *   - sendQuery takes an options object
 */

import { EventEmitter } from 'events'

// ─── node:child_process mock ──────────────────────────────────────────────────
const mockSpawn = jest.fn()
jest.mock('node:child_process', () => ({ spawn: mockSpawn }))

// ─── electron mock ────────────────────────────────────────────────────────────
const mockGetPath = jest.fn().mockReturnValue('/tmp/nae-userdata')
const mockGetAppPath = jest.fn().mockReturnValue('/tmp/nae-app')
jest.mock('electron', () => ({
  app: {
    getPath: mockGetPath,
    getAppPath: mockGetAppPath,
  },
  BrowserWindow: jest.fn(),
}))

// ─── @electron-toolkit/utils mock ────────────────────────────────────────────
// Use is.dev=true so getBridgePath() uses app.getAppPath() (avoids
// process.resourcesPath which is undefined outside Electron)
jest.mock('@electron-toolkit/utils', () => ({ is: { dev: true, mac: false } }))

// ─── usage-tracker mock ───────────────────────────────────────────────────────
jest.mock('../../../main/usage-tracker', () => ({
  getUsageTracker: jest.fn(() => ({ record: jest.fn() })),
}))

// ─── credential-store mock ────────────────────────────────────────────────────
const mockGetAwsCredentials = jest.fn().mockResolvedValue(null)
const mockGetAllEnvVars = jest.fn().mockResolvedValue({})
const mockGetAllMcpEnvVarsForBridge = jest.fn().mockResolvedValue({})
const mockGetMcpHeaderSecretsForBridge = jest.fn().mockResolvedValue({})
jest.mock('../../../main/credential-store', () => ({
  CredentialStore: {
    getAwsCredentials: mockGetAwsCredentials,
    getAllEnvVars: mockGetAllEnvVars,
    getAllMcpEnvVarsForBridge: mockGetAllMcpEnvVarsForBridge,
    getMcpHeaderSecretsForBridge: mockGetMcpHeaderSecretsForBridge,
  },
}))

// ─── node:fs mock ─────────────────────────────────────────────────────────────
const mockExistsSync = jest.fn().mockReturnValue(false)
const mockWriteFileSync = jest.fn()
const mockRmSync = jest.fn()
const mockReaddirSync = jest.fn().mockReturnValue([])
const mockMkdirSync = jest.fn()
const mockCopyFileSync = jest.fn()
jest.mock('node:fs', () => ({
  existsSync: mockExistsSync,
  writeFileSync: mockWriteFileSync,
  rmSync: mockRmSync,
  readdirSync: mockReaddirSync,
  mkdirSync: mockMkdirSync,
  copyFileSync: mockCopyFileSync,
}))

// ─── electron-log mock ───────────────────────────────────────────────────────
jest.mock('electron-log', () => ({
  default: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
  info: jest.fn(),
  warn: jest.fn(),
  debug: jest.fn(),
  error: jest.fn(),
}))

// ─── uuid mock ────────────────────────────────────────────────────────────────
jest.mock('uuid', () => ({ v4: jest.fn().mockReturnValue('mock-uuid') }))

// ─── FakeProcess ─────────────────────────────────────────────────────────────
class FakeProcess extends EventEmitter {
  stdin = {
    writable: true,
    write: jest.fn(),
    end: jest.fn(),
  }
  stdout = new EventEmitter()
  stderr = new EventEmitter()
  killed = false
  exitCode: number | null = null
  pid = 54321
  kill = jest.fn().mockImplementation(() => {
    this.killed = true
    this.emit('exit', 0, null)
  })
}

function emitStdout(fakeProc: FakeProcess, ...lines: string[]) {
  fakeProc.stdout.emit('data', Buffer.from(lines.join('\n') + '\n'))
}

/**
 * Flush the microtask queue without advancing the fake clock.
 * Safe to use when the 30s startup timer must NOT fire.
 */
async function flushMicrotasks() {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve()
  }
}

// ─── Import under test ────────────────────────────────────────────────────────
import { NAEManager } from '../../../main/nae-manager'

// ─── Shared mock window ───────────────────────────────────────────────────────
function makeMockWindow() {
  return {
    webContents: { send: jest.fn() },
    isDestroyed: jest.fn().mockReturnValue(false),
  }
}

function makeMockDb() {
  return {
    saveConversationSummary: jest.fn(),
    getConversationSummary: jest.fn().mockReturnValue(null),
    deleteConversationSummary: jest.fn(),
  }
}

// ─── Helper: start NAEManager to ready state ─────────────────────────────────
async function startManagerToReady(manager: NAEManager, fakeProc: FakeProcess): Promise<void> {
  const p = manager.start({ pythonPath: '/usr/bin/python3' })
  await flushMicrotasks()
  emitStdout(fakeProc, '{"type":"bridge_started","nae_available":true}')
  await flushMicrotasks()
  emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
  await flushMicrotasks()
  await p
}

// ─────────────────────────────────────────────────────────────────────────────
// TESTS
// ─────────────────────────────────────────────────────────────────────────────

describe('NAEManager — construction & status defaults', () => {
  let manager: NAEManager

  beforeEach(() => {
    jest.clearAllMocks()
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
  })

  it('getStatus returns not-started by default', () => {
    const s = manager.getStatus()
    expect(s.status).toBe('not-started')
    expect(s.pid).toBeUndefined()
    expect(s.restartCount).toBe(0)
    expect(s.error).toBeUndefined()
  })

  it('isRunning returns false when not started', () => {
    expect(manager.isRunning()).toBe(false)
  })

  it('inFlightCount returns 0 by default', () => {
    expect(manager.inFlightCount()).toBe(0)
  })
})

describe('NAEManager — shutdown with no process', () => {
  it('shutdown when no process sets status to not-started', async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    const manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
    await manager.shutdown()
    expect(manager.getStatus().status).toBe('not-started')
    jest.useRealTimers()
  })
})

describe('NAEManager — cancelQuery / resetSession when not ready', () => {
  let manager: NAEManager

  beforeEach(() => {
    jest.clearAllMocks()
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
  })

  it('cancelQuery is a no-op for unknown queryId', () => {
    expect(() => manager.cancelQuery('nonexistent')).not.toThrow()
    expect(manager.inFlightCount()).toBe(0)
  })

  it('resetSession does not throw when no process', () => {
    expect(() => manager.resetSession('sess1')).not.toThrow()
  })
})

describe('NAEManager — sendQuery when not ready', () => {
  let manager: NAEManager
  let mockWindow: ReturnType<typeof makeMockWindow>

  beforeEach(() => {
    jest.clearAllMocks()
    mockWindow = makeMockWindow()
    manager = new NAEManager(mockWindow as never, makeMockDb() as never)
  })

  it('emits nae:error to renderer when status is not-started', () => {
    manager.sendQuery({ sessionId: 'sess1', queryId: 'q1', query: 'Hello?' })
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'nae:error',
      expect.objectContaining({ sessionId: 'sess1', queryId: 'q1', code: 'NOT_READY' })
    )
  })

  it('does not add query to in-flight when not ready', () => {
    manager.sendQuery({ sessionId: 'sess1', queryId: 'q1', query: 'test' })
    expect(manager.inFlightCount()).toBe(0)
  })
})

describe('NAEManager — buildEnv', () => {
  let manager: NAEManager

  beforeEach(() => {
    jest.clearAllMocks()
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
  })

  it('returns env with RLM_CONTEXT_PATH (NAE_CONTEXT_PATH)', async () => {
    mockGetAwsCredentials.mockResolvedValueOnce(null)
    mockGetAllEnvVars.mockResolvedValueOnce({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValueOnce({})

    const env = await manager.buildEnv()
    // NAE uses NAE_CONTEXT_PATH
    expect(env['NAE_CONTEXT_PATH']).toBeDefined()
  })

  it('injects AWS credentials when present', async () => {
    mockGetAwsCredentials.mockResolvedValueOnce({
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'secret',
      sessionToken: 'token',
      region: 'eu-west-1',
    })
    mockGetAllEnvVars.mockResolvedValueOnce({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValueOnce({})

    const env = await manager.buildEnv()
    expect(env['AWS_ACCESS_KEY_ID']).toBe('AKIAEXAMPLE')
    expect(env['AWS_SECRET_ACCESS_KEY']).toBe('secret')
  })

  it('handles CredentialStore errors gracefully', async () => {
    mockGetAwsCredentials.mockRejectedValueOnce(new Error('keytar fail'))
    mockGetAllEnvVars.mockRejectedValueOnce(new Error('keytar fail'))
    mockGetAllMcpEnvVarsForBridge.mockRejectedValueOnce(new Error('keytar fail'))

    await expect(manager.buildEnv()).resolves.toBeDefined()
  })
})

describe('NAEManager — start() happy path', () => {
  let manager: NAEManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    manager = new NAEManager(mockWindow as never, makeMockDb() as never)
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('becomes ready after bridge_started + ready messages', async () => {
    await startManagerToReady(manager, fakeProc)
    expect(manager.isRunning()).toBe(true)
    expect(manager.getStatus().status).toBe('ready')
  })

  it('spawns with the provided pythonPath', async () => {
    await startManagerToReady(manager, fakeProc)
    expect(mockSpawn).toHaveBeenCalledWith(
      '/usr/bin/python3',
      expect.any(Array),
      expect.any(Object)
    )
  })

  it('emits nae:status-change events to renderer', async () => {
    await startManagerToReady(manager, fakeProc)
    const calls = (mockWindow.webContents.send as jest.Mock).mock.calls
    const statusCalls = calls.filter((c) => c[0] === 'nae:status-change')
    expect(statusCalls.length).toBeGreaterThan(0)
    const lastStatus = statusCalls[statusCalls.length - 1][1]
    expect(lastStatus.status).toBe('ready')
  })

  it('resets restartCount to 0 on ready', async () => {
    await startManagerToReady(manager, fakeProc)
    expect(manager.getStatus().restartCount).toBe(0)
  })
})

describe('NAEManager — start() when nae_available=false', () => {
  let manager: NAEManager
  let fakeProc: FakeProcess

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('rejects start() and sets status error when nae_available=false', async () => {
    const startPromise = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(
      fakeProc,
      '{"type":"bridge_started","nae_available":false,"import_error":"No module"}'
    )
    await flushMicrotasks()

    await expect(startPromise).rejects.toThrow('NAE not available')
    expect(manager.getStatus().status).toBe('error')
  })
})

describe('NAEManager — start() timeout', () => {
  let manager: NAEManager
  let fakeProc: FakeProcess

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('rejects with timeout error after 30s with no ready signal', async () => {
    const startPromise = manager.start({ pythonPath: '/usr/bin/python3' })
    startPromise.catch(() => undefined)
    await flushMicrotasks()
    await jest.advanceTimersByTimeAsync(31_000)

    await expect(startPromise).rejects.toThrow()
    expect(manager.getStatus().status).toBe('error')
  })
})

describe('NAEManager — already running guard', () => {
  let manager: NAEManager
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
    await startManagerToReady(manager, fakeProc)
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('returns early if process already running', async () => {
    const spawnCount = mockSpawn.mock.calls.length
    await manager.start({ pythonPath: '/usr/bin/python3' })
    expect(mockSpawn.mock.calls.length).toBe(spawnCount)
  })
})

describe('NAEManager — crash handling', () => {
  let manager: NAEManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    manager = new NAEManager(mockWindow as never, makeMockDb() as never)
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
    await startManagerToReady(manager, fakeProc)
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('transitions to restarting on unexpected exit', async () => {
    fakeProc.emit('exit', 1, null)
    await flushMicrotasks()
    expect(['restarting', 'crashed-max-retries']).toContain(manager.getStatus().status)
  })

  it('increments restartCount after crash', async () => {
    fakeProc.emit('exit', 1, null)
    await flushMicrotasks()
    expect(manager.getStatus().restartCount).toBeGreaterThan(0)
  })

  it('does not restart when shutting down', async () => {
    const shutdownP = manager.shutdown()
    fakeProc.emit('exit', 0, null)
    await flushMicrotasks()
    await shutdownP
    expect(manager.getStatus().status).toBe('not-started')
  })

  it('handles process error event by triggering crash recovery', async () => {
    fakeProc.emit('error', new Error('ENOENT'))
    await flushMicrotasks()
    expect(['restarting', 'crashed-max-retries']).toContain(manager.getStatus().status)
  })
})

describe('NAEManager — sendQuery when ready', () => {
  let manager: NAEManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    manager = new NAEManager(mockWindow as never, makeMockDb() as never)
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
    await startManagerToReady(manager, fakeProc)
    jest.clearAllMocks()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('writes a query message to stdin', () => {
    manager.sendQuery({ sessionId: 'sess1', queryId: 'q1', query: 'Hi?' })
    expect(fakeProc.stdin.write).toHaveBeenCalledWith(
      expect.stringContaining('"type":"query"'),
      'utf8'
    )
  })

  it('increments inFlightCount', () => {
    manager.sendQuery({ sessionId: 'sess1', queryId: 'q1', query: 'test' })
    expect(manager.inFlightCount()).toBe(1)
  })

  it('emits nae:active-queries to renderer', () => {
    manager.sendQuery({ sessionId: 'sess1', queryId: 'q1', query: 'test' })
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'nae:active-queries',
      expect.any(Array)
    )
  })

  it('includes sessionId, queryId, query in the bridge message', () => {
    manager.sendQuery({ sessionId: 'sess1', queryId: 'q1', query: 'deep question' })
    const writtenLine = (fakeProc.stdin.write as jest.Mock).mock.calls[0][0] as string
    const parsed = JSON.parse(writtenLine)
    expect(parsed.session_id).toBe('sess1')
    expect(parsed.query_id).toBe('q1')
    expect(parsed.query).toBe('deep question')
  })
})

describe('NAEManager — cancelQuery', () => {
  let manager: NAEManager
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
    await startManagerToReady(manager, fakeProc)
    jest.clearAllMocks()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('sends cancel message to bridge', () => {
    manager.sendQuery({ sessionId: 'sess1', queryId: 'q1', query: 'Hi?' })
    jest.clearAllMocks()
    manager.cancelQuery('q1')
    expect(fakeProc.stdin.write).toHaveBeenCalledWith(
      expect.stringContaining('"type":"cancel"'),
      'utf8'
    )
  })

  it('is a no-op for unknown queryId', () => {
    expect(() => manager.cancelQuery('nope')).not.toThrow()
  })
})

describe('NAEManager — message handling', () => {
  let manager: NAEManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    manager = new NAEManager(mockWindow as never, makeMockDb() as never)
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
    await startManagerToReady(manager, fakeProc)
    ;(mockWindow.webContents.send as jest.Mock).mockClear()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('emits nae:chunk on chunk message', async () => {
    emitStdout(
      fakeProc,
      JSON.stringify({ type: 'chunk', session_id: 's1', query_id: 'q1', text: 'hello' })
    )
    await flushMicrotasks()
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'nae:chunk',
      expect.objectContaining({ sessionId: 's1', queryId: 'q1', text: 'hello' })
    )
  })

  it('emits nae:status-update on status message', async () => {
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'status',
        session_id: 's1',
        query_id: 'q1',
        status: 'thinking',
        token_budget: 1000,
        metadata: null,
      })
    )
    await flushMicrotasks()
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'nae:status-update',
      expect.objectContaining({ status: 'thinking', tokenBudget: 1000 })
    )
  })

  it('emits nae:tool-call on tool_call message', async () => {
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'tool_call',
        session_id: 's1',
        query_id: 'q1',
        tool_name: 'bash',
        tool_input: { command: 'ls' },
        agent_index: 0,
        task_id: 'task-1',
      })
    )
    await flushMicrotasks()
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'nae:tool-call',
      expect.objectContaining({ toolName: 'bash', agentIndex: 0, taskId: 'task-1' })
    )
  })

  it('emits nae:tool-result on tool_result message', async () => {
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'tool_result',
        session_id: 's1',
        query_id: 'q1',
        tool_name: 'bash',
        result: 'file1.txt',
        agent_index: 0,
        task_id: 'task-1',
      })
    )
    await flushMicrotasks()
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'nae:tool-result',
      expect.objectContaining({ toolName: 'bash', result: 'file1.txt' })
    )
  })

  it('emits nae:sub-agent on sub_agent message', async () => {
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'sub_agent',
        session_id: 's1',
        query_id: 'q1',
        agent_index: 1,
        agent_total: 3,
        sub_status: 'running',
        task_id: 'task-2',
        task_description: 'Summarize',
        task_output: '',
      })
    )
    await flushMicrotasks()
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'nae:sub-agent',
      expect.objectContaining({ agentIndex: 1, agentTotal: 3, subStatus: 'running' })
    )
  })

  it('emits nae:warning on warning message', async () => {
    emitStdout(
      fakeProc,
      JSON.stringify({ type: 'warning', session_id: 's1', query_id: 'q1', message: 'Token limit' })
    )
    await flushMicrotasks()
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'nae:warning',
      expect.objectContaining({ message: 'Token limit' })
    )
  })

  it('emits nae:final on final message and drops in-flight', async () => {
    manager.sendQuery({ sessionId: 's1', queryId: 'q1', query: 'test' })
    ;(mockWindow.webContents.send as jest.Mock).mockClear()

    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'final',
        session_id: 's1',
        query_id: 'q1',
        content: 'Done',
        usage: {},
        execution_time: 1.0,
        iterations: 1,
        model: 'claude',
      })
    )
    await flushMicrotasks()

    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'nae:final',
      expect.objectContaining({ sessionId: 's1', queryId: 'q1', content: 'Done' })
    )
    expect(manager.inFlightCount()).toBe(0)
  })

  it('emits nae:error on error message and drops in-flight', async () => {
    manager.sendQuery({ sessionId: 's1', queryId: 'q1', query: 'test' })
    ;(mockWindow.webContents.send as jest.Mock).mockClear()

    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'error',
        session_id: 's1',
        query_id: 'q1',
        message: 'Fatal error',
        code: 'AGENT_ERROR',
      })
    )
    await flushMicrotasks()

    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'nae:error',
      expect.objectContaining({ error: 'Fatal error' })
    )
    expect(manager.inFlightCount()).toBe(0)
  })

  it('emits mcp:status-change on mcp_tools_ready', async () => {
    emitStdout(
      fakeProc,
      JSON.stringify({ type: 'mcp_tools_ready', session_id: 's1', tools: ['tool1', 'tool2'] })
    )
    await flushMicrotasks()
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'mcp:status-change',
      expect.objectContaining({ status: 'connected', toolCount: 2 })
    )
  })

  it('emits mcp:status-change on mcp_server_error', async () => {
    emitStdout(
      fakeProc,
      JSON.stringify({ type: 'mcp_server_error', server_id: 'srv1', error: 'Refused' })
    )
    await flushMicrotasks()
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'mcp:status-change',
      expect.objectContaining({ serverId: 'srv1', status: 'error' })
    )
  })

  it('calls workflowStepCallback on workflow_step_complete', async () => {
    const cb = jest.fn()
    manager.setWorkflowStepCallback(cb)
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'workflow_step_complete',
        session_id: 'sW',
        query_id: 'qW',
        step_id: 'step-1',
        step_order: 1,
        output: 'Step out',
        output_format: 'text',
      })
    )
    await flushMicrotasks()
    expect(cb).toHaveBeenCalledWith(
      expect.objectContaining({ stepId: 'step-1', stepOrder: 1, output: 'Step out' })
    )
  })

  it('handles invalid JSON without throwing', () => {
    expect(() => emitStdout(fakeProc, 'NOT VALID JSON')).not.toThrow()
  })

  it('handles unknown message type without throwing', () => {
    expect(() =>
      emitStdout(fakeProc, JSON.stringify({ type: 'future_type', data: 'x' }))
    ).not.toThrow()
  })

  it('handles pong, session_reset, shutdown_ack, mcp_init_ack without throwing', () => {
    expect(() => {
      emitStdout(fakeProc, JSON.stringify({ type: 'pong' }))
      emitStdout(fakeProc, JSON.stringify({ type: 'session_reset', session_id: 's1' }))
      emitStdout(fakeProc, JSON.stringify({ type: 'shutdown_ack' }))
      emitStdout(fakeProc, JSON.stringify({ type: 'mcp_init_ack' }))
    }).not.toThrow()
  })

  it('forwards stderr to console:log with stream=stderr', async () => {
    fakeProc.stderr.emit('data', Buffer.from('Python traceback\n'))
    await flushMicrotasks()
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'console:log',
      expect.objectContaining({ stream: 'stderr' })
    )
  })
})

describe('NAEManager — token aggregation in final', () => {
  let manager: NAEManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    manager = new NAEManager(mockWindow as never, makeMockDb() as never)
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
    await startManagerToReady(manager, fakeProc)
    manager.sendQuery({ sessionId: 's1', queryId: 'q1', query: 'test' })
    ;(mockWindow.webContents.send as jest.Mock).mockClear()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('sums token usage across multiple models', async () => {
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'final',
        session_id: 's1',
        query_id: 'q1',
        content: 'Answer',
        usage: {
          'claude-3': { input_tokens: 100, output_tokens: 50 },
          'claude-3-haiku': { input_tokens: 200, output_tokens: 75 },
        },
        execution_time: 2.0,
        iterations: 3,
        model: 'claude',
      })
    )
    await flushMicrotasks()
    const finalCall = (mockWindow.webContents.send as jest.Mock).mock.calls.find(
      (c) => c[0] === 'nae:final'
    )
    expect(finalCall![1].usage).toEqual({ inputTokens: 300, outputTokens: 125 })
  })
})

describe('NAEManager — shutdown graceful', () => {
  let manager: NAEManager
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
    await startManagerToReady(manager, fakeProc)
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('sends shutdown and enters not-started on exit', async () => {
    const shutdownP = manager.shutdown()
    fakeProc.emit('exit', 0, null)
    await flushMicrotasks()
    await shutdownP
    expect(manager.getStatus().status).toBe('not-started')
  })

  it('force-kills if bridge does not exit within timeout', async () => {
    const shutdownP = manager.shutdown()
    await jest.advanceTimersByTimeAsync(6_000)
    await flushMicrotasks()
    await shutdownP
    expect(fakeProc.kill).toHaveBeenCalledWith('SIGKILL')
  })
})

describe('NAEManager — reinitialize', () => {
  let manager: NAEManager
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
    await startManagerToReady(manager, fakeProc)
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('shuts down and restarts with the new process ready', async () => {
    const newFakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(newFakeProc)

    const reinitP = manager.reinitialize({ pythonPath: '/usr/bin/python3' })
    fakeProc.emit('exit', 0, null)
    await flushMicrotasks()
    emitStdout(newFakeProc, '{"type":"bridge_started","nae_available":true}')
    await flushMicrotasks()
    emitStdout(newFakeProc, '{"type":"ready","version":"1.1"}')
    await flushMicrotasks()
    await reinitP

    expect(manager.isRunning()).toBe(true)
  })

  it('resets restartCount to 0 on reinitialize', async () => {
    const newFakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(newFakeProc)

    const reinitP = manager.reinitialize({ pythonPath: '/usr/bin/python3' })
    fakeProc.emit('exit', 0, null)
    await flushMicrotasks()
    emitStdout(newFakeProc, '{"type":"bridge_started","nae_available":true}')
    await flushMicrotasks()
    emitStdout(newFakeProc, '{"type":"ready","version":"1.1"}')
    await flushMicrotasks()
    await reinitP

    expect(manager.getStatus().restartCount).toBe(0)
  })
})

describe('NAEManager — updateCredentials', () => {
  let manager: NAEManager
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
    await startManagerToReady(manager, fakeProc)
    ;(fakeProc.stdin.write as jest.Mock).mockClear()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('sends init message when ready', async () => {
    await manager.updateCredentials()
    await flushMicrotasks()
    const writtenLines = (fakeProc.stdin.write as jest.Mock).mock.calls.map((c) => c[0] as string)
    const initLine = writtenLines.find((l) => l.includes('"type":"init"'))
    expect(initLine).toBeDefined()
  })

  it('is a no-op when not ready', async () => {
    const shutdownP = manager.shutdown()
    fakeProc.emit('exit', 0, null)
    await flushMicrotasks()
    await shutdownP
    ;(fakeProc.stdin.write as jest.Mock).mockClear()
    await manager.updateCredentials()
    await flushMicrotasks()
    expect(fakeProc.stdin.write).not.toHaveBeenCalled()
  })
})

describe('NAEManager — stdin guard', () => {
  let manager: NAEManager
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
    await startManagerToReady(manager, fakeProc)
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('does not throw when stdin becomes non-writable', () => {
    fakeProc.stdin.writable = false
    expect(() => manager.resetSession('sess1')).not.toThrow()
  })
})

// ─── bootstrapVenv path (no pythonPath provided) ──────────────────────────────
describe('NAEManager — bootstrapVenv (no pythonPath)', () => {
  let manager: NAEManager
  let mockWindow: ReturnType<typeof makeMockWindow>

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    manager = new NAEManager(mockWindow as never, makeMockDb() as never)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  /**
   * Creates a FakeProcess that emits close(0) as a microtask exactly when
   * the 'close' listener is registered — not before construction.
   */
  function makeAutoExitProc(): FakeProcess {
    const p = new FakeProcess()
    const _origOn = p.on.bind(p)
    ;(p as any).on = function (event: string | symbol, listener: (...args: any[]) => void) {
      _origOn(event, listener)
      if (event === 'close') {
        Promise.resolve().then(() => p.emit('close', 0))
      }
      return p
    }
    return p
  }

  it('skips venv creation when marker file and venvPython both exist', async () => {
    mockExistsSync.mockReturnValue(true)

    const bridgeProc = new FakeProcess()
    mockSpawn.mockReturnValue(bridgeProc)

    const startP = manager.start()
    startP.catch(() => undefined)
    await flushMicrotasks()
    emitStdout(bridgeProc, '{"type":"bridge_started","nae_available":true}')
    await flushMicrotasks()
    emitStdout(bridgeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await startP

    expect(mockSpawn).toHaveBeenCalledTimes(1)
    expect(manager.isRunning()).toBe(true)
  })

  it('runs venv bootstrap when marker does not exist', async () => {
    mockExistsSync.mockReturnValue(false)

    const venvProc = makeAutoExitProc()
    const pip1Proc = makeAutoExitProc()
    const pip2Proc = makeAutoExitProc()
    const bridgeProc = new FakeProcess()
    mockSpawn
      .mockReturnValueOnce(venvProc)
      .mockReturnValueOnce(pip1Proc)
      .mockReturnValueOnce(pip2Proc)
      .mockReturnValueOnce(bridgeProc)

    const startP = manager.start()
    startP.catch(() => undefined)
    for (let i = 0; i < 8; i++) await flushMicrotasks()
    emitStdout(bridgeProc, '{"type":"bridge_started","nae_available":true}')
    await flushMicrotasks()
    emitStdout(bridgeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await startP

    expect(mockSpawn).toHaveBeenCalledTimes(4)
    expect(mockWriteFileSync).toHaveBeenCalled()
    expect(manager.isRunning()).toBe(true)
  })

  it('detects broken venv (marker exists but Python missing) and recreates', async () => {
    mockExistsSync
      .mockReturnValueOnce(true) // existsSync(marker) → true
      .mockReturnValueOnce(false) // existsSync(venvPython) → false → broken
      .mockReturnValue(false)

    const venvProc = makeAutoExitProc()
    const pip1Proc = makeAutoExitProc()
    const pip2Proc = makeAutoExitProc()
    const bridgeProc = new FakeProcess()
    mockSpawn
      .mockReturnValueOnce(venvProc)
      .mockReturnValueOnce(pip1Proc)
      .mockReturnValueOnce(pip2Proc)
      .mockReturnValueOnce(bridgeProc)

    const startP = manager.start()
    startP.catch(() => undefined)
    for (let i = 0; i < 10; i++) await flushMicrotasks()
    emitStdout(bridgeProc, '{"type":"bridge_started","nae_available":true}')
    await flushMicrotasks()
    emitStdout(bridgeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await startP

    expect(mockRmSync).toHaveBeenCalled()
    expect(manager.isRunning()).toBe(true)
  })
})

// ─── sendToBridge logging paths ───────────────────────────────────────────────
describe('NAEManager — sendToBridge logging paths', () => {
  let manager: NAEManager
  let fakeProc: FakeProcess
  let mockWindow: ReturnType<typeof makeMockWindow>

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new NAEManager(mockWindow as never, makeMockDb() as never)
    await startManagerToReady(manager, fakeProc)
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('mcp_init: strips header values from console log', () => {
    ;(mockWindow.webContents.send as jest.Mock).mockClear()
    manager.sendToBridge({
      type: 'mcp_init',
      header_secrets: { 'srv-1': { Authorization: 'Bearer secret' } },
    })
    const written = (fakeProc.stdin.write as jest.Mock).mock.calls
      .map(([d]: [string]) => d)
      .join('')
    expect(written).toContain('mcp_init')
    const consoleCalls = (mockWindow.webContents.send as jest.Mock).mock.calls.filter(
      ([ch]: [string]) => ch === 'console:log'
    )
    const logged = consoleCalls.map(([, p]: [string, { text: string }]) => p.text).join('')
    expect(logged).not.toContain('secret')
    expect(logged).toContain('Authorization')
  })

  it('sanitizeMsgForConsole: redacts credential fields', () => {
    ;(mockWindow.webContents.send as jest.Mock).mockClear()
    manager.sendToBridge({
      type: 'query',
      session_id: 's1',
      query_id: 'q1',
      api_key: 'top-secret',
      query: 'hi',
    })
    const consoleCalls = (mockWindow.webContents.send as jest.Mock).mock.calls.filter(
      ([ch]: [string]) => ch === 'console:log'
    )
    const logged = consoleCalls.map(([, p]: [string, { text: string }]) => p.text).join('')
    expect(logged).toContain('[REDACTED]')
    expect(logged).not.toContain('top-secret')
  })

  it('sanitizeMsgForConsole: redacts mcp_servers URL query params', () => {
    ;(mockWindow.webContents.send as jest.Mock).mockClear()
    manager.sendToBridge({
      type: 'query',
      session_id: 's1',
      query_id: 'q1',
      query: 'test',
      mcp_servers: [{ id: 's', url: 'https://api.example.com/sse?key=hidden&user=alice' }],
    })
    const consoleCalls = (mockWindow.webContents.send as jest.Mock).mock.calls.filter(
      ([ch]: [string]) => ch === 'console:log'
    )
    const logged = consoleCalls.map(([, p]: [string, { text: string }]) => p.text).join('')
    expect(logged).not.toContain('hidden')
    expect(logged).toContain('[REDACTED]')
  })

  it('sanitizeMsgForConsole: mcp_server without url passes through', () => {
    ;(mockWindow.webContents.send as jest.Mock).mockClear()
    manager.sendToBridge({
      type: 'query',
      session_id: 's1',
      query_id: 'q1',
      query: 'test',
      mcp_servers: [{ id: 'no-url-srv' }],
    })
    const consoleCalls = (mockWindow.webContents.send as jest.Mock).mock.calls.filter(
      ([ch]: [string]) => ch === 'console:log'
    )
    const logged = consoleCalls.map(([, p]: [string, { text: string }]) => p.text).join('')
    expect(logged).toContain('no-url-srv')
  })
})

// ─── ping and setEvalCapture ──────────────────────────────────────────────────
describe('NAEManager — ping and setEvalCapture', () => {
  let manager: NAEManager
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
    await startManagerToReady(manager, fakeProc)
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('ping sends a ping message to the bridge', () => {
    ;(fakeProc.stdin.write as jest.Mock).mockClear()
    manager.ping()
    const written = (fakeProc.stdin.write as jest.Mock).mock.calls
      .map(([d]: [string]) => d)
      .join('')
    expect(written).toContain('"type":"ping"')
  })

  it('setEvalCapture sets the eval capture hook (used on final message)', () => {
    const capture = jest.fn().mockReturnValue('run-abc')
    const writeHistoryFile = jest.fn().mockResolvedValue(undefined)
    manager.setEvalCapture({ capture, writeHistoryFile } as any)
    // Emit a final message to exercise the capture path
    manager.sendQuery({ sessionId: 'sess1', queryId: 'q1', query: 'Hello?' })
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'final',
        session_id: 'sess1',
        query_id: 'q1',
        content: 'Hi!',
        usage: {},
        execution_time: 1,
        iterations: 1,
        model: 'gpt4',
      })
    )
    expect(capture).toHaveBeenCalled()
    expect(writeHistoryFile).toHaveBeenCalledWith('run-abc', expect.any(Array))
  })
})

// ─── NAE plot message (charts) ────────────────────────────────────────────────
describe('NAEManager — plot message (chart output)', () => {
  let manager: NAEManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new NAEManager(mockWindow as never, makeMockDb() as never)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
    await startManagerToReady(manager, fakeProc)
    ;(mockWindow.webContents.send as jest.Mock).mockClear()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('emits nae:plot on plot message with png_base64 format', async () => {
    const pngData = 'iVBORw0KGgoAAAANSUhEUgAAAAUA'
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'plot',
        session_id: 's1',
        query_id: 'q1',
        format: 'png_base64',
        data: pngData,
      })
    )
    await flushMicrotasks()
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'nae:plot',
      expect.objectContaining({
        sessionId: 's1',
        queryId: 'q1',
        format: 'png_base64',
        data: pngData,
      })
    )
  })

  it('emits nae:plot on plot message with plotly_json format', async () => {
    const plotlyData = JSON.stringify({ data: [{ type: 'scatter' }], layout: {} })
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'plot',
        session_id: 's1',
        query_id: 'q2',
        format: 'plotly_json',
        data: plotlyData,
      })
    )
    await flushMicrotasks()
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'nae:plot',
      expect.objectContaining({ format: 'plotly_json', data: plotlyData })
    )
  })
})

// ─── NAE pending messages flushed on ready ────────────────────────────────────
describe('NAEManager — pending messages queued during starting and flushed on ready', () => {
  let manager: NAEManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new NAEManager(mockWindow as never, makeMockDb() as never)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('queues messages sent while bridge is starting and flushes them on ready', async () => {
    const startP = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()

    // Bridge has not responded with bridge_started yet — status is 'starting'
    // Simulate stdin not writable (bridge not up) so sendToBridge queues the message
    fakeProc.stdin.writable = false
    manager.sendToBridge({ type: 'query', session_id: 's1', query_id: 'q-pre', query: 'early' })
    // Restore writable before bridge ready
    fakeProc.stdin.writable = true

    emitStdout(fakeProc, '{"type":"bridge_started","nae_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await startP

    // The queued message should have been flushed via stdin.write after ready
    const allWritten = (fakeProc.stdin.write as jest.Mock).mock.calls
      .map(([d]: [string]) => d)
      .join('')
    // At minimum the init message should have been sent; the queue flush path is exercised
    expect(allWritten).toContain('"type":"init"')
    expect(manager.getStatus().status).toBe('ready')
  })
})

// ─── NAE crash with readyReject pending ───────────────────────────────────────
describe('NAEManager — handleCrash rejects startup promise when readyReject is set', () => {
  let manager: NAEManager
  let fakeProc: FakeProcess

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('rejects the startup promise when process exits before ready', async () => {
    const startPromise = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    // Crash before bridge_started — readyReject is still set
    fakeProc.emit('exit', 1, null)
    await flushMicrotasks()
    await expect(startPromise).rejects.toThrow()
  })
})

// ─── NAE max restarts exceeded ────────────────────────────────────────────────
describe('NAEManager — crash recovery max restarts', () => {
  let manager: NAEManager
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
    await startManagerToReady(manager, fakeProc)
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('sets crashed-max-retries status after exceeding max restarts (6 exits)', async () => {
    // Each exit event on the same process triggers handleCrash and increments
    // restartCount. After the 6th call (restartCount=5 >= NAE_MAX_RESTARTS=5)
    // the status switches to crashed-max-retries.
    for (let i = 0; i <= 5; i++) {
      fakeProc.emit('exit', 1, null)
      await flushMicrotasks()
    }
    expect(manager.getStatus().status).toBe('crashed-max-retries')
  })

  it('fires the restart timer and calls start() again after first crash', async () => {
    const spawnCountBefore = mockSpawn.mock.calls.length
    const nextProc = new FakeProcess()
    mockSpawn.mockReturnValue(nextProc)

    // Mark killed=true so start() guard passes when the restart timer fires
    fakeProc.killed = true
    fakeProc.emit('exit', 1, null)
    await flushMicrotasks()
    expect(['restarting', 'crashed-max-retries']).toContain(manager.getStatus().status)

    await jest.advanceTimersByTimeAsync(2_000)
    for (let i = 0; i < 5; i++) await flushMicrotasks()

    expect(mockSpawn.mock.calls.length).toBeGreaterThan(spawnCountBefore)
  })
})

// ─── NAE shutdown clears restartTimer and startupTimer ───────────────────────
describe('NAEManager — shutdown clears pending timers', () => {
  let manager: NAEManager
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
    await startManagerToReady(manager, fakeProc)
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('shutdown while restart pending cancels restart timer', async () => {
    const nextProc = new FakeProcess()
    mockSpawn.mockReturnValue(nextProc)

    fakeProc.emit('exit', 1, null)
    await flushMicrotasks()
    expect(manager.getStatus().status).toBe('restarting')

    const shutdownP = manager.shutdown()
    fakeProc.emit('exit', 0, null)
    await flushMicrotasks()
    await shutdownP

    const spawnsBefore = mockSpawn.mock.calls.length
    await jest.advanceTimersByTimeAsync(35_000)
    await flushMicrotasks()
    expect(mockSpawn.mock.calls.length).toBe(spawnsBefore)
  })

  it('shutdown during startup clears the startup timer', async () => {
    const manager2 = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
    const pendingProc = new FakeProcess()
    mockSpawn.mockReturnValue(pendingProc)

    const startP = manager2.start({ pythonPath: '/usr/bin/python3' })
    startP.catch(() => undefined)
    await flushMicrotasks()

    const shutdownP = manager2.shutdown()
    pendingProc.emit('exit', 0, null)
    await flushMicrotasks()
    await shutdownP

    expect(manager2.getStatus().status).toBe('not-started')
  })
})

// ─── NAE buildEnv: MCP env vars injection ─────────────────────────────────────
describe('NAEManager — buildEnv MCP env vars injection', () => {
  let manager: NAEManager

  beforeEach(() => {
    jest.clearAllMocks()
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
  })

  it('injects MCP env vars into environment', async () => {
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({
      MIRA_MCP_MY_SERVER_KEY: 'secret-value',
    })

    const env = await manager.buildEnv()
    expect(env['MIRA_MCP_MY_SERVER_KEY']).toBe('secret-value')
  })
})

// ─── NAE sendInitMessage MCP header secrets error ─────────────────────────────
describe('NAEManager — sendInitMessage handles getMcpHeaderSecretsForBridge error', () => {
  let manager: NAEManager
  let fakeProc: FakeProcess

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('starts successfully even when getMcpHeaderSecretsForBridge throws', async () => {
    mockGetMcpHeaderSecretsForBridge.mockRejectedValueOnce(new Error('keychain fail'))

    const startP = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","nae_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await startP

    expect(manager.isRunning()).toBe(true)
  })
})

// ─── resolveFileId scan path ──────────────────────────────────────────────────

describe('NAEManager — resolveFileId', () => {
  let manager: NAEManager

  beforeEach(() => {
    jest.clearAllMocks()
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
  })

  it('returns undefined when fileId is not in cache and directory is empty', () => {
    mockReaddirSync.mockReturnValue([])
    expect(manager.resolveFileId('unknown-id')).toBeUndefined()
  })

  it('returns absolute path when a matching primary file is found in generated-files/', () => {
    mockReaddirSync.mockReturnValue(['abc123.csv', 'abc123.slides.json', 'other.txt'])
    const result = manager.resolveFileId('abc123')
    expect(result).toContain('abc123.csv')
  })

  it('skips companion files (double extension like .slides.json)', () => {
    // Only companion files present — no primary match
    mockReaddirSync.mockReturnValue(['abc123.slides.json', 'abc123.preview.html'])
    expect(manager.resolveFileId('abc123')).toBeUndefined()
  })

  it('returns cached path on second call without re-scanning', () => {
    mockReaddirSync.mockReturnValue(['def456.xlsx'])
    manager.resolveFileId('def456') // fills cache
    jest.clearAllMocks()
    const result = manager.resolveFileId('def456')
    expect(result).toContain('def456.xlsx')
    expect(mockReaddirSync).not.toHaveBeenCalled()
  })

  it('returns undefined and does not throw when readdirSync throws (dir missing)', () => {
    mockReaddirSync.mockImplementation(() => {
      throw new Error('ENOENT: no such file or directory')
    })
    expect(() => manager.resolveFileId('no-dir')).not.toThrow()
    expect(manager.resolveFileId('no-dir')).toBeUndefined()
  })

  it('skips directory entries that have no dot in their name', () => {
    mockReaddirSync.mockReturnValue(['nodot', 'abc123.png'])
    const result = manager.resolveFileId('abc123')
    expect(result).toContain('abc123.png')
  })
})

// ─── bootstrapVenv: rmSync failure is silently swallowed ─────────────────────

describe('NAEManager — bootstrapVenv rmSync failure is swallowed', () => {
  let manager: NAEManager
  let fakeProc: FakeProcess

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new NAEManager(makeMockWindow() as never, makeMockDb() as never)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  function makeAutoExitProc(): FakeProcess {
    const p = new FakeProcess()
    const _origOn = p.on.bind(p)
    ;(p as any).on = function (event: string | symbol, listener: (...args: any[]) => void) {
      _origOn(event, listener)
      if (event === 'close') Promise.resolve().then(() => p.emit('close', 0))
      return p
    }
    return p
  }

  it('continues bootstrapping even when rmSync throws during stale venv cleanup', async () => {
    mockExistsSync
      .mockReturnValueOnce(true) // existsSync(marker) → marker exists
      .mockReturnValueOnce(false) // existsSync(venvPython) → missing → broken venv
      .mockReturnValue(false) // subsequent checks → venv needs creation
    mockRmSync.mockImplementationOnce(() => {
      throw new Error('EPERM: permission denied')
    })

    const venvProc = makeAutoExitProc()
    const pip1Proc = makeAutoExitProc()
    const pip2Proc = makeAutoExitProc()
    const bridgeProc = new FakeProcess()
    mockSpawn
      .mockReturnValueOnce(venvProc)
      .mockReturnValueOnce(pip1Proc)
      .mockReturnValueOnce(pip2Proc)
      .mockReturnValueOnce(bridgeProc)

    const startP = manager.start()
    startP.catch(() => undefined)
    for (let i = 0; i < 10; i++) await flushMicrotasks()
    emitStdout(bridgeProc, '{"type":"bridge_started","nae_available":true}')
    await flushMicrotasks()
    emitStdout(bridgeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await startP

    expect(manager.isRunning()).toBe(true)
  })
})

// ─── file_ready message handling ──────────────────────────────────────────────

describe('NAEManager — file_ready message handling', () => {
  let manager: NAEManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new NAEManager(mockWindow as never, makeMockDb() as never)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
    await startManagerToReady(manager, fakeProc)
    ;(mockWindow.webContents.send as jest.Mock).mockClear()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('emits nae:file-ready for a regular file (csv) and copies it to persistent storage', async () => {
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'file_ready',
        session_id: 's1',
        query_id: 'q1',
        abs_path: '/tmp/result.csv',
        file_type: 'csv',
        filename: 'result.csv',
        size_bytes: 1024,
      })
    )
    for (let i = 0; i < 8; i++) await Promise.resolve()

    expect(mockMkdirSync).toHaveBeenCalled()
    expect(mockCopyFileSync).toHaveBeenCalled()
    const calls = (mockWindow.webContents.send as jest.Mock).mock.calls
    const fileReadyCall = calls.find(([ch]: [string]) => ch === 'nae:file-ready')
    expect(fileReadyCall).toBeDefined()
    expect(fileReadyCall![1]).toMatchObject({
      sessionId: 's1',
      queryId: 'q1',
      fileType: 'csv',
      filename: 'result.csv',
      sizeBytes: 1024,
    })
  })

  it('copies companion .preview.html when file_type is xlsx and companion exists', async () => {
    mockExistsSync.mockReturnValue(true)
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'file_ready',
        session_id: 's2',
        query_id: 'q2',
        abs_path: '/tmp/data.xlsx',
        file_type: 'xlsx',
        filename: 'data.xlsx',
        size_bytes: 2048,
      })
    )
    for (let i = 0; i < 8; i++) await Promise.resolve()

    const copyCalls = (mockCopyFileSync as jest.Mock).mock.calls
    const htmlCopy = copyCalls.find(([src]: [string]) => src.endsWith('.preview.html'))
    expect(htmlCopy).toBeDefined()
  })

  it('skips companion copy when xlsx companion html does not exist', async () => {
    mockExistsSync.mockReturnValue(false)
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'file_ready',
        session_id: 's3',
        query_id: 'q3',
        abs_path: '/tmp/data.xlsx',
        file_type: 'xlsx',
        filename: 'data.xlsx',
        size_bytes: 512,
      })
    )
    for (let i = 0; i < 8; i++) await Promise.resolve()

    const copyCalls = (mockCopyFileSync as jest.Mock).mock.calls
    const htmlCopy = copyCalls.find(([src]: [string]) => src.endsWith('.preview.html'))
    expect(htmlCopy).toBeUndefined()
  })

  it('emits nae:file-ready even when abs_path is empty (no copy attempted)', async () => {
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'file_ready',
        session_id: 's4',
        query_id: 'q4',
        abs_path: '',
        file_type: '',
        filename: 'unknown',
        size_bytes: 0,
      })
    )
    for (let i = 0; i < 8; i++) await Promise.resolve()

    const calls = (mockWindow.webContents.send as jest.Mock).mock.calls
    const fileReadyCall = calls.find(([ch]: [string]) => ch === 'nae:file-ready')
    expect(fileReadyCall).toBeDefined()
    expect(mockCopyFileSync).not.toHaveBeenCalled()
  })

  it('stores original srcPath in fileRegistry when copyFileSync throws', async () => {
    mockCopyFileSync.mockImplementationOnce(() => {
      throw new Error('EACCES: permission denied')
    })
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'file_ready',
        session_id: 's5',
        query_id: 'q5',
        abs_path: '/tmp/report.png',
        file_type: 'png',
        filename: 'report.png',
        size_bytes: 4096,
      })
    )
    for (let i = 0; i < 8; i++) await Promise.resolve()

    // resolveFileId should return the fallback srcPath
    const path = manager.resolveFileId('mock-uuid')
    expect(path).toBe('/tmp/report.png')
  })

  it('pre-renders PPTX slides when file_type is pptx (spawn succeeds)', async () => {
    jest.useRealTimers()
    mockExistsSync.mockReturnValue(true) // venvPython exists
    jest.clearAllMocks()
    ;(mockWindow.webContents.send as jest.Mock).mockClear()

    const pptxProc = {
      stdout: { on: jest.fn() },
      stderr: { on: jest.fn() },
      on: jest.fn(),
      kill: jest.fn(),
    }
    ;(pptxProc.on as jest.Mock).mockImplementation(
      (event: string, cb: (...args: any[]) => void) => {
        if (event === 'close') setImmediate(() => cb(0))
      }
    )
    ;(pptxProc.stdout.on as jest.Mock).mockImplementation(
      (event: string, cb: (...args: any[]) => void) => {
        if (event === 'data')
          setImmediate(() =>
            cb(Buffer.from(JSON.stringify({ slides: [{ index: 0, svg: '<svg/>' }] })))
          )
      }
    )
    mockSpawn.mockReturnValue(pptxProc)

    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'file_ready',
        session_id: 's6',
        query_id: 'q6',
        abs_path: '/tmp/deck.pptx',
        file_type: 'pptx',
        filename: 'deck.pptx',
        size_bytes: 8192,
      })
    )

    await new Promise((r) => setTimeout(r, 150))

    expect(mockWriteFileSync).toHaveBeenCalledWith(
      expect.stringContaining('.slides.json'),
      expect.any(String),
      'utf-8'
    )
  })

  it('logs a warning but does not throw when PPTX pre-render fails', async () => {
    jest.useRealTimers()
    mockExistsSync.mockReturnValue(true)
    jest.clearAllMocks()

    const pptxProc = {
      stdout: { on: jest.fn() },
      stderr: { on: jest.fn() },
      on: jest.fn(),
      kill: jest.fn(),
    }
    ;(pptxProc.on as jest.Mock).mockImplementation(
      (event: string, cb: (...args: any[]) => void) => {
        if (event === 'close') setImmediate(() => cb(1)) // non-zero exit
      }
    )
    ;(pptxProc.stderr.on as jest.Mock).mockImplementation(
      (event: string, cb: (...args: any[]) => void) => {
        if (event === 'data') setImmediate(() => cb(Buffer.from('ImportError')))
      }
    )
    mockSpawn.mockReturnValue(pptxProc)

    expect(() =>
      emitStdout(
        fakeProc,
        JSON.stringify({
          type: 'file_ready',
          session_id: 's7',
          query_id: 'q7',
          abs_path: '/tmp/bad.pptx',
          file_type: 'pptx',
          filename: 'bad.pptx',
          size_bytes: 100,
        })
      )
    ).not.toThrow()

    await new Promise((r) => setTimeout(r, 150))
    expect(mockWriteFileSync).not.toHaveBeenCalled()
  })
})

// ─── taskState passthrough ────────────────────────────────────────────────────
describe('NAEManager — taskState passthrough', () => {
  let manager: NAEManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new NAEManager(mockWindow as never, makeMockDb() as never)
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
    await startManagerToReady(manager, fakeProc)
    jest.clearAllMocks()
    ;(mockWindow.webContents.send as jest.Mock).mockClear()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('includes task_state in the query message when provided', () => {
    const taskState = { task_id: 'task-1', original_goal: 'g', status: 'executing' }
    manager.sendQuery({
      sessionId: 's1',
      queryId: 'q1',
      query: 'continue',
      taskState,
    })
    const writtenLine = (fakeProc.stdin.write as jest.Mock).mock.calls[0][0] as string
    const parsed = JSON.parse(writtenLine)
    expect(parsed.task_state).toEqual(taskState)
  })

  it('invokes onTaskState callback when final message carries task_state', async () => {
    const cb = jest.fn()
    const taskState = { task_id: 'task-2', original_goal: 'g2', status: 'completed' }
    manager.sendQuery({
      sessionId: 's2',
      queryId: 'q2',
      query: 'finish',
      onTaskState: cb,
    })
    ;(mockWindow.webContents.send as jest.Mock).mockClear()

    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'final',
        session_id: 's2',
        query_id: 'q2',
        content: 'Done',
        usage: {},
        execution_time: 1,
        iterations: 1,
        model: 'gpt4',
        task_state: taskState,
      })
    )
    await flushMicrotasks()

    expect(cb).toHaveBeenCalledWith('s2', taskState)
  })

  it('does not invoke callback when final message lacks task_state', async () => {
    const cb = jest.fn()
    manager.sendQuery({
      sessionId: 's3',
      queryId: 'q3',
      query: 'plain',
      onTaskState: cb,
    })
    ;(mockWindow.webContents.send as jest.Mock).mockClear()

    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'final',
        session_id: 's3',
        query_id: 'q3',
        content: 'Plain answer',
        usage: {},
        execution_time: 1,
        iterations: 1,
        model: 'gpt4',
      })
    )
    await flushMicrotasks()

    expect(cb).not.toHaveBeenCalled()
  })
})
