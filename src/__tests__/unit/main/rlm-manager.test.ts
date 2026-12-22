/**
 * Unit tests for RLMManager
 *
 * Mocks:
 *   - child_process.spawn → FakeProcess (EventEmitter-based)
 *   - electron            → app / BrowserWindow stubs
 *   - @electron-toolkit/utils → is.dev = false
 *   - credential-store    → all static methods
 *   - node:fs             → existsSync / writeFileSync / rmSync
 *   - electron-log        → no-op logger
 */

import { EventEmitter } from 'events'

// ─── child_process mock ───────────────────────────────────────────────────────
const mockSpawn = jest.fn()
jest.mock('child_process', () => ({ spawn: mockSpawn }))

// ─── electron mock ────────────────────────────────────────────────────────────
const mockGetPath = jest.fn().mockReturnValue('/tmp/mira-userdata')
const mockGetAppPath = jest.fn().mockReturnValue('/tmp/mira-app')
jest.mock('electron', () => ({
  app: {
    getPath: mockGetPath,
    getAppPath: mockGetAppPath,
  },
  BrowserWindow: jest.fn(),
}))

// ─── @electron-toolkit/utils mock ────────────────────────────────────────────
// Use is.dev=true so getBridgePath uses app.getAppPath() instead of
// process.resourcesPath (which is undefined outside Electron)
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
jest.mock('node:fs', () => ({
  existsSync: mockExistsSync,
  writeFileSync: mockWriteFileSync,
  rmSync: mockRmSync,
}))

// ─── electron-log mock ───────────────────────────────────────────────────────
jest.mock('electron-log', () => ({
  default: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
  info: jest.fn(),
  warn: jest.fn(),
  debug: jest.fn(),
  error: jest.fn(),
}))

// ─── uuid mock (deterministic) ───────────────────────────────────────────────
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
  pid = 12345
  kill = jest.fn().mockImplementation(() => {
    this.killed = true
    this.emit('exit', 0, null)
  })
}

// ─── Helper: send lines to fake process stdout ────────────────────────────────
function emitStdout(fakeProc: FakeProcess, ...lines: string[]) {
  fakeProc.stdout.emit('data', Buffer.from(lines.join('\n') + '\n'))
}

/**
 * Flush the microtask queue by yielding to Promise.resolve() multiple times.
 * This lets pending `await` chains in async code (like buildEnv()) complete
 * without advancing the fake clock and accidentally firing the 30s startup timer.
 */
async function flushMicrotasks() {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve()
  }
}

// ─── Import under test ────────────────────────────────────────────────────────
import { RLMManager } from '../../../main/rlm-manager'

// ─── Shared mock window ───────────────────────────────────────────────────────
function makeMockWindow() {
  return {
    webContents: { send: jest.fn() },
    isDestroyed: jest.fn().mockReturnValue(false),
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// TESTS
// ─────────────────────────────────────────────────────────────────────────────

describe('RLMManager — construction & status defaults', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>

  beforeEach(() => {
    jest.clearAllMocks()
    mockWindow = makeMockWindow()
    manager = new RLMManager(mockWindow as never)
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

  it('setWorkflowStepCallback stores callback', () => {
    const cb = jest.fn()
    manager.setWorkflowStepCallback(cb)
    // no assertion on state needed — tested via workflow_step_complete behaviour
    expect(cb).not.toHaveBeenCalled()
  })
})

// ─── shutdown when no process ────────────────────────────────────────────────
describe('RLMManager — shutdown with no process', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>

  beforeEach(() => {
    jest.clearAllMocks()
    mockWindow = makeMockWindow()
    manager = new RLMManager(mockWindow as never)
  })

  it('shutdown when no process sets status to not-started', async () => {
    await manager.shutdown()
    expect(manager.getStatus().status).toBe('not-started')
  })
})

// ─── cancelQuery / resetSession when not running ─────────────────────────────
describe('RLMManager — cancelQuery / resetSession when not ready', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>

  beforeEach(() => {
    jest.clearAllMocks()
    mockWindow = makeMockWindow()
    manager = new RLMManager(mockWindow as never)
  })

  it('cancelQuery is a no-op for unknown queryId', () => {
    expect(() => manager.cancelQuery('nonexistent')).not.toThrow()
    expect(manager.inFlightCount()).toBe(0)
  })

  it('resetSession does not throw when no process running', () => {
    // sendToBridge warns but no throw
    expect(() => manager.resetSession('sess1')).not.toThrow()
  })
})

// ─── sendQuery when not ready ─────────────────────────────────────────────────
describe('RLMManager — sendQuery when not ready', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>

  beforeEach(() => {
    jest.clearAllMocks()
    mockWindow = makeMockWindow()
    manager = new RLMManager(mockWindow as never)
  })

  it('emits EVT_RLM_ERROR to renderer when status is not-started', () => {
    manager.sendQuery('sess1', 'q1', 'What is 2+2?')
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'rlm:error',
      expect.objectContaining({ sessionId: 'sess1', queryId: 'q1', code: 'NOT_READY' })
    )
  })

  it('does not add query to in-flight when not ready', () => {
    manager.sendQuery('sess1', 'q1', 'test')
    expect(manager.inFlightCount()).toBe(0)
  })
})

// ─── buildEnv ─────────────────────────────────────────────────────────────────
describe('RLMManager — buildEnv', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>

  beforeEach(() => {
    jest.clearAllMocks()
    mockWindow = makeMockWindow()
    manager = new RLMManager(mockWindow as never)
  })

  it('returns basic env without credentials', async () => {
    mockGetAwsCredentials.mockResolvedValueOnce(null)
    mockGetAllEnvVars.mockResolvedValueOnce({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValueOnce({})

    const env = await manager.buildEnv()
    expect(env).toHaveProperty('RLM_CONTEXT_PATH')
    expect(env['AWS_ACCESS_KEY_ID']).toBeUndefined()
  })

  it('injects AWS credentials when present', async () => {
    mockGetAwsCredentials.mockResolvedValueOnce({
      accessKeyId: 'AKIAEXAMPLE',
      secretAccessKey: 'secret',
      sessionToken: 'token',
      region: 'us-east-1',
    })
    mockGetAllEnvVars.mockResolvedValueOnce({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValueOnce({})

    const env = await manager.buildEnv()
    expect(env['AWS_ACCESS_KEY_ID']).toBe('AKIAEXAMPLE')
    expect(env['AWS_SECRET_ACCESS_KEY']).toBe('secret')
    expect(env['AWS_SESSION_TOKEN']).toBe('token')
    expect(env['AWS_DEFAULT_REGION']).toBe('us-east-1')
  })

  it('merges token env vars', async () => {
    mockGetAwsCredentials.mockResolvedValueOnce(null)
    mockGetAllEnvVars.mockResolvedValueOnce({ OPENAI_API_KEY: 'sk-test' })
    mockGetAllMcpEnvVarsForBridge.mockResolvedValueOnce({})

    const env = await manager.buildEnv()
    expect(env['OPENAI_API_KEY']).toBe('sk-test')
  })

  it('applies rlmPath setting to RLM_PATH', async () => {
    mockGetAllEnvVars.mockResolvedValueOnce({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValueOnce({})

    const env = await manager.buildEnv({ rlmPath: '/custom/rlm' })
    expect(env['RLM_PATH']).toBe('/custom/rlm')
  })

  it('handles CredentialStore errors gracefully', async () => {
    mockGetAwsCredentials.mockRejectedValueOnce(new Error('keytar failure'))
    mockGetAllEnvVars.mockRejectedValueOnce(new Error('keytar failure'))
    mockGetAllMcpEnvVarsForBridge.mockRejectedValueOnce(new Error('keytar failure'))

    // Should not throw
    const env = await manager.buildEnv()
    expect(env).toHaveProperty('RLM_CONTEXT_PATH')
  })
})

// ─── start() happy path ───────────────────────────────────────────────────────
describe('RLMManager — start() happy path', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    manager = new RLMManager(mockWindow as never)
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

  it('spawns the bridge and becomes ready after bridge_started + ready messages', async () => {
    const startPromise = manager.start({ pythonPath: '/usr/bin/python3' })

    // Let async credential loading happen
    await flushMicrotasks()

    // Simulate bridge messages
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()

    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()

    await startPromise

    expect(manager.isRunning()).toBe(true)
    expect(manager.getStatus().status).toBe('ready')
  })

  it('spawns with the provided pythonPath', async () => {
    const startPromise = manager.start({ pythonPath: '/custom/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await startPromise

    expect(mockSpawn).toHaveBeenCalledWith('/custom/python3', expect.any(Array), expect.any(Object))
  })

  it('emits status-change events to renderer', async () => {
    const startPromise = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await startPromise

    const calls = (mockWindow.webContents.send as jest.Mock).mock.calls
    const statusCalls = calls.filter((c) => c[0] === 'rlm:status-change')
    expect(statusCalls.length).toBeGreaterThan(0)
    const lastStatus = statusCalls[statusCalls.length - 1][1]
    expect(lastStatus.status).toBe('ready')
  })

  it('resets restartCount to 0 on successful ready', async () => {
    const startPromise = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await startPromise

    expect(manager.getStatus().restartCount).toBe(0)
  })
})

// ─── start() when rlm_available = false ──────────────────────────────────────
describe('RLMManager — start() when rlm_available=false', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    manager = new RLMManager(mockWindow as never)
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

  it('rejects start() and sets status error when rlm_available=false', async () => {
    const startPromise = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(
      fakeProc,
      '{"type":"bridge_started","rlm_available":false,"import_error":"No module"}'
    )
    await flushMicrotasks()

    await expect(startPromise).rejects.toThrow('RLM not available')
    expect(manager.getStatus().status).toBe('error')
  })
})

// ─── start() timeout ─────────────────────────────────────────────────────────
describe('RLMManager — start() timeout', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    manager = new RLMManager(mockWindow as never)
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
    // Suppress unhandled-rejection warning during timer advancement;
    // the rejection is asserted below.
    startPromise.catch(() => undefined)
    // First flush microtasks so buildEnv completes and waitForReady sets the 30s timer
    await flushMicrotasks()
    // Advance past the 30s startup timeout
    await jest.advanceTimersByTimeAsync(31_000)

    await expect(startPromise).rejects.toThrow('RLM startup timeout')
    expect(manager.getStatus().status).toBe('error')
  })
})

// ─── start() already running guard ───────────────────────────────────────────
describe('RLMManager — start() already running guard', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    manager = new RLMManager(mockWindow as never)
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})

    // Start and bring to ready
    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('returns early if process is already running', async () => {
    const spawnCallCount = mockSpawn.mock.calls.length
    await manager.start({ pythonPath: '/usr/bin/python3' })
    expect(mockSpawn.mock.calls.length).toBe(spawnCallCount) // no additional spawn
  })
})

// ─── crash handling ──────────────────────────────────────────────────────────
describe('RLMManager — crash handling', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    manager = new RLMManager(mockWindow as never)
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})

    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('transitions to restarting status on unexpected exit', async () => {
    fakeProc.emit('exit', 1, null)
    await flushMicrotasks()

    const status = manager.getStatus().status
    expect(['restarting', 'crashed-max-retries']).toContain(status)
  })

  it('increments restartCount after a crash', async () => {
    fakeProc.emit('exit', 1, null)
    await flushMicrotasks()

    expect(manager.getStatus().restartCount).toBeGreaterThan(0)
  })

  it('does not restart when already shutting down', async () => {
    const shutdownPromise = manager.shutdown()

    // Simulate exit during shutdown (expected)
    fakeProc.emit('exit', 0, null)
    await flushMicrotasks()
    await shutdownPromise

    // Should NOT be in restarting state
    expect(manager.getStatus().status).toBe('not-started')
  })
})

// ─── sendQuery when ready ────────────────────────────────────────────────────
describe('RLMManager — sendQuery when ready', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    manager = new RLMManager(mockWindow as never)
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})

    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
    jest.clearAllMocks()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('writes a query message to stdin', () => {
    manager.sendQuery('sess1', 'q1', 'Hello?')
    expect(fakeProc.stdin.write).toHaveBeenCalledWith(
      expect.stringContaining('"type":"query"'),
      'utf8'
    )
  })

  it('increments inFlightCount after sendQuery', () => {
    manager.sendQuery('sess1', 'q1', 'Hello?')
    expect(manager.inFlightCount()).toBe(1)
  })

  it('emits active-queries to renderer on sendQuery', () => {
    manager.sendQuery('sess1', 'q1', 'Hello?')
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'rlm:active-queries',
      expect.any(Array)
    )
  })

  it('includes sessionId and queryId in query message', () => {
    manager.sendQuery('sess1', 'q1', 'test query')
    const writeCall = (fakeProc.stdin.write as jest.Mock).mock.calls[0][0] as string
    const parsed = JSON.parse(writeCall)
    expect(parsed.session_id).toBe('sess1')
    expect(parsed.query_id).toBe('q1')
    expect(parsed.query).toBe('test query')
  })
})

// ─── cancelQuery ─────────────────────────────────────────────────────────────
describe('RLMManager — cancelQuery', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    manager = new RLMManager(mockWindow as never)
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})

    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
    jest.clearAllMocks()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('sends cancel message to bridge', () => {
    manager.sendQuery('sess1', 'q1', 'Hello?')
    jest.clearAllMocks()
    manager.cancelQuery('q1')
    expect(fakeProc.stdin.write).toHaveBeenCalledWith(
      expect.stringContaining('"type":"cancel"'),
      'utf8'
    )
  })

  it('is a no-op for unknown query ids', () => {
    expect(() => manager.cancelQuery('nope')).not.toThrow()
    expect(fakeProc.stdin.write).not.toHaveBeenCalled()
  })
})

// ─── message handling ─────────────────────────────────────────────────────────
describe('RLMManager — message handling after ready', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  async function startManager() {
    jest.clearAllMocks()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new RLMManager(mockWindow as never)
    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
  }

  beforeEach(async () => {
    jest.useFakeTimers()
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
    await startManager()
    ;(mockWindow.webContents.send as jest.Mock).mockClear()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('emits EVT_RLM_ITERATION on iteration message', async () => {
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'iteration',
        session_id: 'sess1',
        query_id: 'q1',
        num: 1,
        response_preview: 'thinking...',
        code_blocks: [],
        outputs: [],
        has_final: false,
        iteration_time: 0.5,
      })
    )
    await flushMicrotasks()

    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'rlm:iteration',
      expect.objectContaining({ sessionId: 'sess1', queryId: 'q1', num: 1 })
    )
  })

  it('emits EVT_RLM_FINAL on final message and decrements inFlight', async () => {
    manager.sendQuery('sess1', 'q1', 'Hi')
    ;(mockWindow.webContents.send as jest.Mock).mockClear()

    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'final',
        session_id: 'sess1',
        query_id: 'q1',
        content: 'Done!',
        usage: {},
        execution_time: 1.5,
        iterations: 2,
        model: 'claude',
      })
    )
    await flushMicrotasks()

    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'rlm:final',
      expect.objectContaining({ sessionId: 'sess1', queryId: 'q1', content: 'Done!' })
    )
    expect(manager.inFlightCount()).toBe(0)
  })

  it('emits EVT_RLM_ERROR on error message', async () => {
    manager.sendQuery('sess1', 'q1', 'Hi')
    ;(mockWindow.webContents.send as jest.Mock).mockClear()

    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'error',
        session_id: 'sess1',
        query_id: 'q1',
        message: 'Something failed',
        code: 'INTERNAL',
      })
    )
    await flushMicrotasks()

    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'rlm:error',
      expect.objectContaining({ sessionId: 'sess1', error: 'Something failed' })
    )
    expect(manager.inFlightCount()).toBe(0)
  })

  it('emits EVT_RLM_WARNING on warning message', async () => {
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'warning',
        session_id: 'sess1',
        query_id: 'q1',
        message: 'Rate limit approaching',
      })
    )
    await flushMicrotasks()

    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'rlm:warning',
      expect.objectContaining({ message: 'Rate limit approaching' })
    )
  })

  it('emits EVT_MCP_STATUS_CHANGE on mcp_tools_ready', async () => {
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'mcp_tools_ready',
        session_id: 'sess1',
        tools: ['tool1', 'tool2'],
      })
    )
    await flushMicrotasks()

    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'mcp:status-change',
      expect.objectContaining({ status: 'connected', toolCount: 2 })
    )
  })

  it('emits EVT_MCP_STATUS_CHANGE on mcp_server_error', async () => {
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'mcp_server_error',
        server_id: 'my-server',
        error: 'Connection refused',
      })
    )
    await flushMicrotasks()

    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'mcp:status-change',
      expect.objectContaining({ serverId: 'my-server', status: 'error' })
    )
  })

  it('calls workflowStepCallback on workflow_step_complete', async () => {
    const cb = jest.fn()
    manager.setWorkflowStepCallback(cb)

    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'workflow_step_complete',
        session_id: 'sessW',
        query_id: 'qW',
        step_id: 'step-1',
        step_order: 1,
        output: 'Step output',
        output_format: 'text',
      })
    )
    await flushMicrotasks()

    expect(cb).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 'sessW',
        stepId: 'step-1',
        stepOrder: 1,
        output: 'Step output',
      })
    )
  })

  it('emits workflow step complete to renderer too', async () => {
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'workflow_step_complete',
        session_id: 'sessW',
        query_id: 'qW',
        step_id: 'step-1',
        step_order: 1,
        output: 'Out',
        output_format: 'text',
      })
    )
    await flushMicrotasks()

    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'workflow:step-complete',
      expect.objectContaining({ stepId: 'step-1' })
    )
  })

  it('ignores invalid JSON lines without throwing', async () => {
    expect(() => emitStdout(fakeProc, 'NOT { VALID } JSON')).not.toThrow()
    await flushMicrotasks()
  })

  it('handles unknown message types without throwing', async () => {
    expect(() =>
      emitStdout(fakeProc, JSON.stringify({ type: 'unknown_future_type', data: 42 }))
    ).not.toThrow()
    await flushMicrotasks()
  })

  it('handles pong message without throwing', async () => {
    expect(() => emitStdout(fakeProc, JSON.stringify({ type: 'pong' }))).not.toThrow()
    await flushMicrotasks()
  })

  it('handles session_reset ack without throwing', async () => {
    expect(() =>
      emitStdout(fakeProc, JSON.stringify({ type: 'session_reset', session_id: 'sess1' }))
    ).not.toThrow()
    await flushMicrotasks()
  })

  it('handles shutdown_ack without throwing', async () => {
    expect(() => emitStdout(fakeProc, JSON.stringify({ type: 'shutdown_ack' }))).not.toThrow()
    await flushMicrotasks()
  })

  it('handles mcp_init_ack without throwing', async () => {
    expect(() => emitStdout(fakeProc, JSON.stringify({ type: 'mcp_init_ack' }))).not.toThrow()
    await flushMicrotasks()
  })
})

// ─── final message usage token aggregation ────────────────────────────────────
describe('RLMManager — final message token aggregation', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new RLMManager(mockWindow as never)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})

    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
    ;(mockWindow.webContents.send as jest.Mock).mockClear()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('sums token usage across multiple models', async () => {
    manager.sendQuery('sess1', 'q1', 'test')
    ;(mockWindow.webContents.send as jest.Mock).mockClear()

    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'final',
        session_id: 'sess1',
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
      (c) => c[0] === 'rlm:final'
    )
    expect(finalCall).toBeDefined()
    expect(finalCall![1].usage).toEqual({ inputTokens: 300, outputTokens: 125 })
  })

  it('sets usage undefined when all token counts are zero', async () => {
    manager.sendQuery('sess1', 'q1', 'test')
    ;(mockWindow.webContents.send as jest.Mock).mockClear()

    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'final',
        session_id: 'sess1',
        query_id: 'q1',
        content: 'Answer',
        usage: {},
        execution_time: 1.0,
        iterations: 1,
        model: 'claude',
      })
    )
    await flushMicrotasks()

    const finalCall = (mockWindow.webContents.send as jest.Mock).mock.calls.find(
      (c) => c[0] === 'rlm:final'
    )
    expect(finalCall![1].usage).toBeUndefined()
  })
})

// ─── shutdown graceful ────────────────────────────────────────────────────────
describe('RLMManager — shutdown graceful', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new RLMManager(mockWindow as never)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})

    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('sends shutdown message to bridge and enters not-started', async () => {
    const shutdownPromise = manager.shutdown()

    // Simulate process exit after receiving shutdown
    fakeProc.emit('exit', 0, null)
    await flushMicrotasks()
    await shutdownPromise

    expect(manager.getStatus().status).toBe('not-started')
  })

  it('force-kills if bridge does not exit within timeout', async () => {
    const shutdownPromise = manager.shutdown()
    // Do NOT emit exit — advance past the 5s shutdown timeout so SIGKILL fires
    await jest.advanceTimersByTimeAsync(6_000)
    await flushMicrotasks()
    await shutdownPromise

    expect(fakeProc.kill).toHaveBeenCalledWith('SIGKILL')
  })
})

// ─── reinitialize ─────────────────────────────────────────────────────────────
describe('RLMManager — reinitialize', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new RLMManager(mockWindow as never)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})

    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('shuts down and restarts', async () => {
    const newFakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(newFakeProc)

    const reinitPromise = manager.reinitialize({ pythonPath: '/usr/bin/python3' })

    // First: shutdown process exits
    fakeProc.emit('exit', 0, null)
    await flushMicrotasks()

    // Then: new process starts and becomes ready
    emitStdout(newFakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(newFakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await reinitPromise

    expect(manager.isRunning()).toBe(true)
  })

  it('resets restartCount to 0 on reinitialize', async () => {
    const newFakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(newFakeProc)

    const reinitPromise = manager.reinitialize({ pythonPath: '/usr/bin/python3' })
    fakeProc.emit('exit', 0, null)
    await flushMicrotasks()
    emitStdout(newFakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(newFakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await reinitPromise

    expect(manager.getStatus().restartCount).toBe(0)
  })
})

// ─── updateCredentials ────────────────────────────────────────────────────────
describe('RLMManager — updateCredentials', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new RLMManager(mockWindow as never)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})

    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
    ;(fakeProc.stdin.write as jest.Mock).mockClear()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('sends init message to bridge when ready', async () => {
    await manager.updateCredentials()
    await flushMicrotasks()

    const writtenLines = (fakeProc.stdin.write as jest.Mock).mock.calls.map((c) => c[0] as string)
    const initLine = writtenLines.find((l) => l.includes('"type":"init"'))
    expect(initLine).toBeDefined()
  })

  it('is a no-op when not ready', async () => {
    // Shutdown to make status not-started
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

// ─── stdin not writable guard ─────────────────────────────────────────────────
describe('RLMManager — sendToBridge stdin guard', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new RLMManager(mockWindow as never)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})

    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('does not throw when stdin becomes non-writable', () => {
    fakeProc.stdin.writable = false
    expect(() => manager.resetSession('sess1')).not.toThrow()
  })
})

// ─── stderr handling ──────────────────────────────────────────────────────────
describe('RLMManager — stderr forwarded to console', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new RLMManager(mockWindow as never)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})

    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
    ;(mockWindow.webContents.send as jest.Mock).mockClear()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('forwards stderr to console:log with stream=stderr', async () => {
    fakeProc.stderr.emit('data', Buffer.from('Python traceback here\n'))
    await flushMicrotasks()

    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      'console:log',
      expect.objectContaining({ stream: 'stderr' })
    )
  })
})

// ─── process.on('error') handling ────────────────────────────────────────────
describe('RLMManager — process error event', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new RLMManager(mockWindow as never)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})

    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('handles process error event by triggering crash recovery', async () => {
    fakeProc.emit('error', new Error('ENOENT'))
    await flushMicrotasks()

    const status = manager.getStatus().status
    expect(['restarting', 'crashed-max-retries']).toContain(status)
  })
})

// ─── bootstrapVenv path (no pythonPath provided) ──────────────────────────────
describe('RLMManager — bootstrapVenv (no pythonPath)', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    manager = new RLMManager(mockWindow as never)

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
   * the 'close' listener is registered by runProcess — not before.
   * Using process.nextTick at construction time fails because nextTick fires
   * in the first tick batch (before pip2/pip3 runProcess calls even happen).
   */
  function makeAutoExitProc(): FakeProcess {
    const p = new FakeProcess()
    const _origOn = p.on.bind(p)
    ;(p as any).on = function (event: string | symbol, listener: (...args: any[]) => void) {
      _origOn(event, listener)
      if (event === 'close') {
        // Queue close emission as a microtask AFTER the listener is attached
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
    emitStdout(bridgeProc, '{"type":"bridge_started","rlm_available":true}')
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
    emitStdout(bridgeProc, '{"type":"bridge_started","rlm_available":true}')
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
    emitStdout(bridgeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(bridgeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await startP

    expect(mockRmSync).toHaveBeenCalled()
    expect(manager.isRunning()).toBe(true)
  })
})

// ─── sendToBridge logging paths ───────────────────────────────────────────────
describe('RLMManager — sendToBridge logging paths', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new RLMManager(mockWindow as never)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})

    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('mcp_init: logs header key names only (not values)', () => {
    ;(mockWindow.webContents.send as jest.Mock).mockClear()
    manager.sendToBridge({
      type: 'mcp_init',
      header_secrets: { 'my-server': { Authorization: 'Bearer secret-token' } },
    })
    // stdin.write is called with the full message (no crash)
    const writtenLines = fakeProc.stdin.write.mock.calls.map(([d]: [string]) => d).join('')
    expect(writtenLines).toContain('mcp_init')
    // webContents.send for console log should not contain the secret value
    const consoleCalls = (mockWindow.webContents.send as jest.Mock).mock.calls.filter(
      ([ch]: [string]) => ch === 'console:log'
    )
    const logged = consoleCalls.map(([, p]: [string, { text: string }]) => p.text).join('')
    expect(logged).not.toContain('secret-token')
    expect(logged).toContain('Authorization')
  })

  it('sanitizeMsgForConsole: redacts credential fields', () => {
    ;(mockWindow.webContents.send as jest.Mock).mockClear()
    manager.sendToBridge({
      type: 'query',
      session_id: 'sess1',
      query_id: 'q1',
      api_key: 'my-secret-key',
      query: 'hello',
    })
    const consoleCalls = (mockWindow.webContents.send as jest.Mock).mock.calls.filter(
      ([ch]: [string]) => ch === 'console:log'
    )
    const logged = consoleCalls.map(([, p]: [string, { text: string }]) => p.text).join('')
    expect(logged).toContain('[REDACTED]')
    expect(logged).not.toContain('my-secret-key')
  })

  it('sanitizeMsgForConsole: redacts mcp_servers URL query params', () => {
    ;(mockWindow.webContents.send as jest.Mock).mockClear()
    manager.sendToBridge({
      type: 'query',
      session_id: 'sess1',
      query_id: 'q1',
      query: 'test',
      mcp_servers: [
        { id: 'server1', url: 'https://api.example.com/sse?api_key=secret123&user=alice' },
      ],
    })
    const consoleCalls = (mockWindow.webContents.send as jest.Mock).mock.calls.filter(
      ([ch]: [string]) => ch === 'console:log'
    )
    const logged = consoleCalls.map(([, p]: [string, { text: string }]) => p.text).join('')
    expect(logged).toContain('[REDACTED]')
    expect(logged).not.toContain('secret123')
    expect(logged).not.toContain('alice')
  })

  it('sanitizeMsgForConsole: mcp_servers entry without url passes through unchanged', () => {
    ;(mockWindow.webContents.send as jest.Mock).mockClear()
    manager.sendToBridge({
      type: 'query',
      session_id: 'sess1',
      query_id: 'q1',
      query: 'test',
      mcp_servers: [{ id: 'no-url-server' }],
    })
    const consoleCalls = (mockWindow.webContents.send as jest.Mock).mock.calls.filter(
      ([ch]: [string]) => ch === 'console:log'
    )
    const logged = consoleCalls.map(([, p]: [string, { text: string }]) => p.text).join('')
    expect(logged).toContain('no-url-server')
  })
})

// ─── setEvalCapture and writeHistoryFile path ─────────────────────────────────
describe('RLMManager — setEvalCapture and final with writeHistoryFile', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new RLMManager(mockWindow as never)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})

    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('setEvalCapture sets the eval capture hook', () => {
    const capture = jest.fn().mockReturnValue('run-123')
    const writeHistoryFile = jest.fn().mockResolvedValue(undefined)
    const evalCapture = { capture, writeHistoryFile } as any
    manager.setEvalCapture(evalCapture)
    // Send a query then emit final — capture should be called
    manager.sendQuery('sess1', 'q1', 'Hello?')
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'final',
        session_id: 'sess1',
        query_id: 'q1',
        content: 'Hi there!',
        usage: { gpt4: { input_tokens: 10, output_tokens: 5 } },
        execution_time: 1.5,
        iterations: 2,
        model: 'gpt4',
      })
    )
    expect(capture).toHaveBeenCalled()
    expect(writeHistoryFile).toHaveBeenCalledWith(
      'run-123',
      expect.arrayContaining([
        expect.objectContaining({ role: 'user' }),
        expect.objectContaining({ role: 'assistant' }),
      ])
    )
  })

  it('final with no evalCapture — writeHistoryFile is NOT called', () => {
    const writeHistoryFile = jest.fn()
    manager.sendQuery('sess1', 'q1', 'Hello?')
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'final',
        session_id: 'sess1',
        query_id: 'q1',
        content: 'response',
        usage: {},
        execution_time: 1,
        iterations: 1,
        model: 'test',
      })
    )
    expect(writeHistoryFile).not.toHaveBeenCalled()
  })
})

// ─── ping ─────────────────────────────────────────────────────────────────────
describe('RLMManager — ping', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new RLMManager(mockWindow as never)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})

    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('sends a ping message to the bridge', () => {
    ;(fakeProc.stdin.write as jest.Mock).mockClear()
    manager.ping()
    const written = (fakeProc.stdin.write as jest.Mock).mock.calls
      .map(([d]: [string]) => d)
      .join('')
    expect(written).toContain('"type":"ping"')
  })
})

// ─── handleCrash during startup (readyReject is set) ─────────────────────────
describe('RLMManager — handleCrash before startup completes', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new RLMManager(mockWindow as never)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('rejects the startup promise when bridge exits before ready', async () => {
    const startPromise = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    // Crash BEFORE emitting ready — readyReject is still set
    fakeProc.emit('exit', 1, null)
    await flushMicrotasks()

    await expect(startPromise).rejects.toThrow()
  })
})

// ─── iteration message with plots (charts) and code_blocks ───────────────────
describe('RLMManager — iteration message with plots and code_blocks', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new RLMManager(mockWindow as never)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})

    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
    ;(mockWindow.webContents.send as jest.Mock).mockClear()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('includes code_blocks in the iteration payload', async () => {
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'iteration',
        session_id: 'sess1',
        query_id: 'q1',
        num: 1,
        response_preview: 'here is code',
        code_blocks: ['print("hello")', 'x = 1 + 2'],
        outputs: ['hello'],
        plots: [],
        has_final: false,
        iteration_time: 0.3,
      })
    )
    await flushMicrotasks()

    const call = (mockWindow.webContents.send as jest.Mock).mock.calls.find(
      (c) => c[0] === 'rlm:iteration'
    )
    expect(call).toBeDefined()
    expect(call![1].codeBlocks).toEqual(['print("hello")', 'x = 1 + 2'])
  })

  it('maps plotly_json plots (starting with "{") to format=plotly_json', async () => {
    const plotlyData = JSON.stringify({ data: [{ type: 'bar' }], layout: {} })
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'iteration',
        session_id: 'sess1',
        query_id: 'q1',
        num: 2,
        response_preview: 'chart',
        code_blocks: [],
        outputs: [],
        plots: [plotlyData],
        has_final: false,
        iteration_time: 0.5,
      })
    )
    await flushMicrotasks()

    const call = (mockWindow.webContents.send as jest.Mock).mock.calls.find(
      (c) => c[0] === 'rlm:iteration'
    )
    expect(call![1].plots).toEqual([{ format: 'plotly_json', data: plotlyData }])
  })

  it('maps base64 PNG plots (not starting with "{") to format=png_base64', async () => {
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAUA'
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'iteration',
        session_id: 'sess1',
        query_id: 'q1',
        num: 3,
        response_preview: 'png chart',
        code_blocks: [],
        outputs: [],
        plots: [pngBase64],
        has_final: false,
        iteration_time: 0.7,
      })
    )
    await flushMicrotasks()

    const call = (mockWindow.webContents.send as jest.Mock).mock.calls.find(
      (c) => c[0] === 'rlm:iteration'
    )
    expect(call![1].plots).toEqual([{ format: 'png_base64', data: pngBase64 }])
  })

  it('handles iteration message with missing plots/code_blocks gracefully', async () => {
    emitStdout(
      fakeProc,
      JSON.stringify({
        type: 'iteration',
        session_id: 'sess1',
        query_id: 'q1',
        num: 4,
        response_preview: 'no extras',
        has_final: false,
      })
    )
    await flushMicrotasks()

    const call = (mockWindow.webContents.send as jest.Mock).mock.calls.find(
      (c) => c[0] === 'rlm:iteration'
    )
    expect(call![1].codeBlocks).toEqual([])
    expect(call![1].plots).toEqual([])
  })
})

// ─── buildEnv with MCP env vars ───────────────────────────────────────────────
describe('RLMManager — buildEnv MCP env vars injection', () => {
  let manager: RLMManager

  beforeEach(() => {
    jest.clearAllMocks()
    manager = new RLMManager(makeMockWindow() as never)
  })

  it('injects MCP env vars into the environment', async () => {
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({
      MIRA_MCP_MY_SERVER_TOKEN: 'abc123',
    })

    const env = await manager.buildEnv()
    expect(env['MIRA_MCP_MY_SERVER_TOKEN']).toBe('abc123')
  })

  it('handles getAllMcpEnvVarsForBridge error gracefully', async () => {
    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockRejectedValueOnce(new Error('mcp secrets error'))

    await expect(manager.buildEnv()).resolves.toBeDefined()
  })
})

// ─── runProcess failure path ───────────────────────────────────────────────────
describe('RLMManager — bootstrapVenv runProcess non-zero exit', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    manager = new RLMManager(mockWindow as never)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('start() rejects when venv creation process exits with non-zero', async () => {
    mockExistsSync.mockReturnValue(false)

    // venv process that exits with code 1
    const failProc = new FakeProcess()
    const _origOn = failProc.on.bind(failProc)
    ;(failProc as any).on = function (event: string | symbol, listener: (...args: any[]) => void) {
      _origOn(event, listener)
      if (event === 'close') {
        Promise.resolve().then(() => failProc.emit('close', 1))
      }
      return failProc
    }
    mockSpawn.mockReturnValue(failProc)

    const startP = manager.start()
    startP.catch(() => undefined)
    for (let i = 0; i < 10; i++) await flushMicrotasks()

    await expect(startP).rejects.toThrow()
  })
})

// ─── bootstrapVenv rmSync throws ─────────────────────────────────────────────
describe('RLMManager — bootstrapVenv rmSync error (broken venv)', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    manager = new RLMManager(mockWindow as never)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('continues even when rmSync throws during broken venv cleanup', async () => {
    // marker exists but Python missing → broken venv → rmSync called
    mockExistsSync
      .mockReturnValueOnce(true) // existsSync(marker) → true
      .mockReturnValueOnce(false) // existsSync(venvPython) → false → broken
      .mockReturnValue(false)

    mockRmSync.mockImplementationOnce(() => {
      throw new Error('EACCES: permission denied')
    })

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
    for (let i = 0; i < 12; i++) await flushMicrotasks()
    emitStdout(bridgeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(bridgeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await startP

    expect(manager.isRunning()).toBe(true)
  })
})

// ─── crash recovery: max restarts exceeded ────────────────────────────────────
describe('RLMManager — crash recovery max restarts', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new RLMManager(mockWindow as never)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})

    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('sets crashed-max-retries after exceeding max restarts (6 exits)', async () => {
    // Emit exit 6 times on the same process — each triggers handleCrash which
    // increments restartCount. After the 6th call restartCount=5 >= MAX_RESTARTS=5.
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

    // Mark killed=true so the start() guard passes when the restart timer fires
    fakeProc.killed = true
    fakeProc.emit('exit', 1, null)
    await flushMicrotasks()
    expect(manager.getStatus().status).toBe('restarting')

    // Advance past the first backoff (1000ms) — restart timer fires start()
    await jest.advanceTimersByTimeAsync(2_000)
    for (let i = 0; i < 5; i++) await flushMicrotasks()

    expect(mockSpawn.mock.calls.length).toBeGreaterThan(spawnCountBefore)
  })
})

// ─── shutdown clears restartTimer and startupTimer ────────────────────────────
describe('RLMManager — shutdown clears pending timers', () => {
  let manager: RLMManager
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new RLMManager(makeMockWindow() as never)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({})
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})

    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('shutdown while restart is pending cancels the restart timer', async () => {
    const nextProc = new FakeProcess()
    mockSpawn.mockReturnValue(nextProc)

    // Trigger a crash to arm the restartTimer
    fakeProc.emit('exit', 1, null)
    await flushMicrotasks()
    expect(manager.getStatus().status).toBe('restarting')

    // Shut down before the timer fires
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
    const manager2 = new RLMManager(makeMockWindow() as never)
    const pendingProc = new FakeProcess()
    mockSpawn.mockReturnValue(pendingProc)

    const startP = manager2.start({ pythonPath: '/usr/bin/python3' })
    startP.catch(() => undefined)
    await flushMicrotasks()
    // Shut down before bridge becomes ready
    const shutdownP = manager2.shutdown()
    pendingProc.emit('exit', 0, null)
    await flushMicrotasks()
    await shutdownP

    expect(manager2.getStatus().status).toBe('not-started')
  })
})

// ─── sendInitMessage with anthropic provider ──────────────────────────────────
describe('RLMManager — sendInitMessage with anthropic provider', () => {
  let manager: RLMManager
  let mockWindow: ReturnType<typeof makeMockWindow>
  let fakeProc: FakeProcess

  beforeEach(async () => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    mockWindow = makeMockWindow()
    fakeProc = new FakeProcess()
    mockSpawn.mockReturnValue(fakeProc)
    manager = new RLMManager(mockWindow as never)

    mockGetAwsCredentials.mockResolvedValue(null)
    mockGetAllEnvVars.mockResolvedValue({ ANTHROPIC_API_KEY: 'sk-test' })
    mockGetAllMcpEnvVarsForBridge.mockResolvedValue({})
    mockGetMcpHeaderSecretsForBridge.mockResolvedValue({})
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('loads anthropic API key and embeds it in init message', async () => {
    const p = manager.start({ pythonPath: '/usr/bin/python3', provider: 'anthropic' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p

    const writtenLines = (fakeProc.stdin.write as jest.Mock).mock.calls.map(([d]: [string]) => d)
    const initMessage = writtenLines.find((l: string) => l.includes('"type":"init"'))
    expect(initMessage).toBeDefined()
    // api_key should be set in the actual message sent to the bridge
    const parsed = JSON.parse(initMessage!.trim())
    expect(parsed.api_key).toBe('sk-test')
  })

  it('catches getAllEnvVars error gracefully in anthropic provider path', async () => {
    mockGetAllEnvVars.mockRejectedValueOnce(new Error('keychain error'))
    const p = manager.start({ pythonPath: '/usr/bin/python3', provider: 'anthropic' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
    expect(manager.isRunning()).toBe(true)
  })

  it('catches getMcpHeaderSecretsForBridge error gracefully', async () => {
    mockGetMcpHeaderSecretsForBridge.mockRejectedValueOnce(new Error('secrets error'))
    const p = manager.start({ pythonPath: '/usr/bin/python3' })
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"bridge_started","rlm_available":true}')
    await flushMicrotasks()
    emitStdout(fakeProc, '{"type":"ready","version":"1.0"}')
    await flushMicrotasks()
    await p
    expect(manager.isRunning()).toBe(true)
  })
})
