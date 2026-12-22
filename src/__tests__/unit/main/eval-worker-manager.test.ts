/**
 * Unit tests for main/eval-worker-manager.ts — EvalWorkerManager
 *
 * Uses fake Worker threads so no actual worker scripts are loaded.
 */

jest.mock('electron-log', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}))
jest.mock('electron', () => ({
  app: { getPath: jest.fn().mockReturnValue('/tmp'), on: jest.fn() },
  powerMonitor: { on: jest.fn() },
  BrowserWindow: jest.fn(),
}))

// Mock Worker so no real worker threads are spawned
const mockWorkerOn = jest.fn()
const mockWorkerPostMessage = jest.fn()
const mockWorkerTerminate = jest.fn().mockResolvedValue(0)
let workerMessageCallback: ((msg: unknown) => void) | null = null

const MockWorker = jest.fn().mockImplementation(() => ({
  on: (event: string, cb: (arg: unknown) => void) => {
    if (event === 'message') workerMessageCallback = cb
    mockWorkerOn(event, cb)
  },
  postMessage: mockWorkerPostMessage,
  terminate: mockWorkerTerminate,
}))

jest.mock('node:worker_threads', () => ({
  Worker: MockWorker,
  isMainThread: true,
}))

jest.mock('../../../main/credential-store', () => ({
  CredentialStore: {
    getAwsCredentials: jest.fn().mockResolvedValue(null),
    getAllEnvVars: jest.fn().mockResolvedValue({}),
  },
}))

jest.mock('../../../main/eval-notifications', () => ({
  EvalNotifications: jest.fn().mockImplementation(() => ({
    notifyWorkerCrash: jest.fn(),
    notifyCriticalFailure: jest.fn(),
  })),
}))

jest.mock('../../../main/eval-executors/score-aggregator', () => ({
  computeAggregatedScore: jest.fn().mockReturnValue({
    runId: 'run1',
    compositeScore: 0.85,
    passed: true,
    criticalFailure: false,
    breakdown: [],
    totalEvals: 1,
    passedEvals: 1,
    regressionDetected: false,
    createdAt: new Date().toISOString(),
  }),
}))

// Mock dynamic imports used in runTestEval
jest.mock('../../../main/eval-executors/rule-executor', () => ({
  executeRule: jest.fn().mockResolvedValue({ passed: true, detail: 'ok' }),
}))
jest.mock('../../../main/eval-executors/metric-executor', () => ({
  executeMetric: jest.fn().mockReturnValue({ passed: true, detail: 'ok' }),
}))
jest.mock('../../../main/eval-executors/similarity-executor', () => ({
  executeSimilarity: jest.fn().mockReturnValue({ passed: true, score: 0.9, detail: 'ok' }),
}))
jest.mock('../../../main/eval-executors/llm-judge-executor', () => ({
  executeLlmJudge: jest.fn().mockResolvedValue({ passed: true, score: 0.9, reasoning: 'good' }),
}))

import { EvalWorkerManager } from '../../../main/eval-worker-manager'
import { CredentialStore } from '../../../main/credential-store'
import { computeAggregatedScore } from '../../../main/eval-executors/score-aggregator'
import { EVAL_IPC } from '../../../shared/constants'

// ─── Mock evalDb ──────────────────────────────────────────────────────────────

function makeEvalDb() {
  return {
    getSetting: jest.fn().mockReturnValue(2),
    loadRecoverableJobs: jest.fn().mockReturnValue([]),
    getEvalRun: jest.fn().mockReturnValue(null),
    getEvalDefinition: jest.fn().mockReturnValue(null),
    updatePendingJobStatus: jest.fn(),
    incrementJobRetry: jest.fn(),
    getRunIdForJob: jest.fn().mockReturnValue(null),
    createEvalResult: jest.fn(),
    listEvalResults: jest.fn().mockReturnValue([]),
    listActiveEvalDefinitions: jest.fn().mockReturnValue([]),
    listEvalDefinitions: jest.fn().mockReturnValue([]),
    computeRollingStats: jest.fn().mockReturnValue(null),
    updateEvalResult: jest.fn(),
    countActiveJobsForRun: jest.fn().mockReturnValue(0),
    upsertAggregatedScore: jest.fn(),
    updateEvalRunStatus: jest.fn(),
    getResultsForRun: jest.fn().mockReturnValue([]),
  }
}

const mockWindow = {
  isDestroyed: jest.fn().mockReturnValue(false),
  webContents: { send: jest.fn() },
} as any

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function startManager(evalDb = makeEvalDb()): Promise<EvalWorkerManager> {
  const mgr = new EvalWorkerManager(evalDb as any, mockWindow)
  jest.useFakeTimers()
  await mgr.start()
  jest.useRealTimers()
  return mgr
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('EvalWorkerManager — construction & startup', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    workerMessageCallback = null
  })

  it('constructs without errors', () => {
    const mgr = new EvalWorkerManager(makeEvalDb() as any, null)
    expect(mgr).toBeTruthy()
  })

  it('start() spawns a Worker', async () => {
    await startManager()
    expect(MockWorker).toHaveBeenCalled()
  })

  it('start() fetches credentials from CredentialStore', async () => {
    await startManager()
    expect(CredentialStore.getAwsCredentials).toHaveBeenCalled()
    expect(CredentialStore.getAllEnvVars).toHaveBeenCalled()
  })

  it('start() handles CredentialStore errors gracefully', async () => {
    ;(CredentialStore.getAwsCredentials as jest.Mock).mockRejectedValue(new Error('no creds'))
    const mgr = new EvalWorkerManager(makeEvalDb() as any, null)
    jest.useFakeTimers()
    await expect(mgr.start()).resolves.not.toThrow()
    jest.useRealTimers()
  })
})

describe('EvalWorkerManager — getStatus', () => {
  it('returns default status before any worker messages', async () => {
    const mgr = await startManager()
    const status = mgr.getStatus()
    expect(status.idle).toBe(true)
    expect(status.paused).toBe(false)
    expect(typeof status.running).toBe('number')
    mgr.shutdown()
  })
})

describe('EvalWorkerManager — worker controls', () => {
  it('pause() posts pause message to worker', async () => {
    const mgr = await startManager()
    mgr.pause()
    expect(mockWorkerPostMessage).toHaveBeenCalledWith({ type: 'pause' })
    mgr.shutdown()
  })

  it('resume() posts resume message to worker', async () => {
    const mgr = await startManager()
    mgr.resume()
    expect(mockWorkerPostMessage).toHaveBeenCalledWith({ type: 'resume' })
    mgr.shutdown()
  })

  it('setConcurrency() posts set_concurrency message to worker', async () => {
    const mgr = await startManager()
    mgr.setConcurrency(4)
    expect(mockWorkerPostMessage).toHaveBeenCalledWith({ type: 'set_concurrency', concurrency: 4 })
    mgr.shutdown()
  })
})

describe('EvalWorkerManager — shutdown', () => {
  it('shutdown() posts shutdown to worker', async () => {
    const mgr = await startManager()
    mgr.shutdown()
    expect(mockWorkerPostMessage).toHaveBeenCalledWith({ type: 'shutdown' })
  })

  it('shutdown() does not throw when called without a worker', () => {
    const mgr = new EvalWorkerManager(makeEvalDb() as any, null)
    expect(() => mgr.shutdown()).not.toThrow()
  })
})

describe('EvalWorkerManager — worker message handling', () => {
  let evalDb: ReturnType<typeof makeEvalDb>
  let mgr: EvalWorkerManager

  beforeEach(async () => {
    jest.clearAllMocks()
    workerMessageCallback = null
    evalDb = makeEvalDb()
    mgr = await startManager(evalDb)
  })

  afterEach(() => mgr.shutdown())

  it('handles result message by creating eval result and aggregating', () => {
    evalDb.countActiveJobsForRun.mockReturnValue(0)
    workerMessageCallback?.({
      type: 'result',
      jobId: 'job1',
      runId: 'run1',
      evalId: 'eval1',
      evalVersion: 1,
      score: 0.9,
      passed: true,
      confidence: 0.95,
      reasoning: 'good',
    })
    expect(evalDb.createEvalResult).toHaveBeenCalled()
    expect(evalDb.updatePendingJobStatus).toHaveBeenCalledWith('job1', 'complete')
    expect(computeAggregatedScore).toHaveBeenCalled()
    expect(evalDb.upsertAggregatedScore).toHaveBeenCalled()
  })

  it('handles error message — permanent failure', () => {
    evalDb.getRunIdForJob.mockReturnValue('run1')
    workerMessageCallback?.({
      type: 'error',
      jobId: 'job1',
      message: 'permanent error',
      retryable: false,
      networkUnavailable: false,
    })
    expect(evalDb.updatePendingJobStatus).toHaveBeenCalledWith('job1', 'failed', 'permanent error')
  })

  it('handles error message — retryable error re-queues job', () => {
    evalDb.getRunIdForJob.mockReturnValue('run1')
    workerMessageCallback?.({
      type: 'error',
      jobId: 'job1',
      message: 'transient',
      retryable: true,
      networkUnavailable: false,
    })
    expect(evalDb.incrementJobRetry).toHaveBeenCalledWith('job1')
    expect(evalDb.updatePendingJobStatus).toHaveBeenCalledWith('job1', 'queued')
  })

  it('handles error message — network unavailable sets waiting status', () => {
    evalDb.getRunIdForJob.mockReturnValue('run1')
    workerMessageCallback?.({
      type: 'error',
      jobId: 'job1',
      message: 'network',
      retryable: false,
      networkUnavailable: true,
    })
    expect(evalDb.updatePendingJobStatus).toHaveBeenCalledWith('job1', 'waiting_for_network')
  })

  it('handles status message and updates lastStatus', () => {
    workerMessageCallback?.({
      type: 'status',
      running: 2,
      queued: 3,
      paused: false,
      throttled: false,
      memoryMB: 100,
      networkOnline: true,
    })
    const status = mgr.getStatus()
    expect(status.running).toBe(2)
    expect(status.queued).toBe(3)
    expect(status.idle).toBe(false)
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      EVAL_IPC.EVT_WORKER_STATUS,
      expect.any(Object)
    )
  })

  it('handles throttled status and emits throttle event', () => {
    const resumeAt = new Date().toISOString()
    workerMessageCallback?.({
      type: 'status',
      running: 0,
      queued: 1,
      paused: false,
      throttled: true,
      throttleResumeAt: resumeAt,
      memoryMB: 50,
      networkOnline: true,
    })
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      EVAL_IPC.EVT_THROTTLE_STATUS,
      expect.objectContaining({ throttled: true, resumeAt })
    )
  })
})

describe('EvalWorkerManager — reAggregateForReview', () => {
  it('recomputes and emits composite score', async () => {
    const evalDb = makeEvalDb()
    evalDb.getResultsForRun.mockReturnValue([{ id: 'r1', score: 0.9 }])
    evalDb.getEvalRun.mockReturnValue({ id: 'run1', mode: 'chat' })
    const mgr = await startManager(evalDb)
    mgr.reAggregateForReview('run1')
    expect(computeAggregatedScore).toHaveBeenCalled()
    expect(evalDb.upsertAggregatedScore).toHaveBeenCalled()
    expect(mockWindow.webContents.send).toHaveBeenCalledWith(
      EVAL_IPC.EVT_EVAL_COMPLETE,
      expect.objectContaining({ runId: 'run1' })
    )
    mgr.shutdown()
  })
})

describe('EvalWorkerManager — enqueueCapture', () => {
  it('skips enqueue when run not found', async () => {
    const evalDb = makeEvalDb()
    evalDb.getEvalRun.mockReturnValue(null)
    const mgr = await startManager(evalDb)
    mgr.enqueueCapture({ runId: 'run1', sessionId: 's1', queryId: 'q1', evalIds: ['e1'] })
    expect(mockWorkerPostMessage).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'job' }))
    mgr.shutdown()
  })

  it('sends job to worker for each valid evalId', async () => {
    const evalDb = makeEvalDb()
    evalDb.getEvalRun.mockReturnValue({
      id: 'run1',
      inputMessage: 'hi',
      outputResponse: 'hello',
      latencyMs: 100,
      inputTokens: 5,
      outputTokens: 10,
      toolCallCount: 0,
      model: 'm',
    })
    evalDb.getEvalDefinition.mockReturnValue({
      id: 'e1',
      type: 'rule',
      config: {},
      version: 1,
      priority: 'normal',
    })
    evalDb.getSetting.mockReturnValue(false) // localOnlyMode = false
    evalDb.loadRecoverableJobs.mockReturnValue([
      { id: 'job1', runId: 'run1', evalId: 'e1', retryCount: 0, evalType: 'rule' },
    ])
    const mgr = await startManager(evalDb)
    jest.clearAllMocks()
    mgr.enqueueCapture({ runId: 'run1', sessionId: 's1', queryId: 'q1', evalIds: ['e1'] })
    expect(mockWorkerPostMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'job' }))
    mgr.shutdown()
  })
})

describe('EvalWorkerManager — setupIpcListeners', () => {
  it('registers pause/resume/status handlers via ipcMain.handle', async () => {
    const mgr = await startManager()
    const mockIpcMain = { handle: jest.fn(), removeAllListeners: jest.fn() }
    mgr.setupIpcListeners(mockIpcMain as any)
    expect(mockIpcMain.handle).toHaveBeenCalledWith(EVAL_IPC.WORKERS_PAUSE, expect.any(Function))
    expect(mockIpcMain.handle).toHaveBeenCalledWith(EVAL_IPC.WORKERS_RESUME, expect.any(Function))
    expect(mockIpcMain.handle).toHaveBeenCalledWith(EVAL_IPC.WORKERS_STATUS, expect.any(Function))
    mgr.shutdown()
  })

  it('teardownIpcListeners removes listeners', async () => {
    const mgr = await startManager()
    const mockIpcMain = { handle: jest.fn(), removeAllListeners: jest.fn() }
    mgr.teardownIpcListeners(mockIpcMain as any)
    expect(mockIpcMain.removeAllListeners).toHaveBeenCalledTimes(3)
    mgr.shutdown()
  })
})

describe('EvalWorkerManager — runTestEval', () => {
  let mgr: EvalWorkerManager

  beforeEach(async () => {
    jest.clearAllMocks()
    workerMessageCallback = null
    mgr = await startManager()
  })

  afterEach(() => mgr.shutdown())

  it('runs rule eval test and returns result', async () => {
    const def = {
      id: 'e1',
      type: 'rule',
      config: { ruleType: 'keyword_contains', keywords: ['hello'] },
      version: 1,
    }
    const result = await mgr.runTestEval(def as any, { input: 'hello world' })
    expect(result.passed).toBe(true)
    expect(typeof result.durationMs).toBe('number')
  })

  it('runs metric eval test', async () => {
    const def = {
      id: 'e1',
      type: 'metric',
      config: { field: 'latency_ms', operator: 'lt', threshold: 500 },
      version: 1,
    }
    const result = await mgr.runTestEval(def as any, { input: '200' })
    expect(result.passed).toBe(true)
  })

  it('runs similarity eval test', async () => {
    const def = {
      id: 'e1',
      type: 'similarity',
      config: { referenceAnswer: 'hello', passThreshold: 0.7 },
      version: 1,
    }
    const result = await mgr.runTestEval(def as any, { input: 'hello world' })
    expect(typeof result.score).toBe('number')
  })

  it('runs llm_judge eval test', async () => {
    const def = {
      id: 'e1',
      type: 'llm_judge',
      config: {
        judgeProvider: 'bedrock',
        modelId: 'claude',
        systemPrompt: 'eval',
        judgePrompt: 'rate',
        passThreshold: 0.7,
      },
      version: 1,
    }
    const result = await mgr.runTestEval(def as any, { input: 'hello', expectedOutput: 'world' })
    expect(result.passed).toBe(true)
  })

  it('returns error result for unknown eval type', async () => {
    const def = { id: 'e1', type: 'unknown', config: {}, version: 1 }
    const result = await mgr.runTestEval(def as any, { input: 'x' })
    expect(result.passed).toBe(false)
    expect(result.errorMessage).toMatch(/Unknown eval type/)
  })

  it('handles exceptions in eval execution', async () => {
    const { executeRule } = require('../../../main/eval-executors/rule-executor')
    ;(executeRule as jest.Mock).mockRejectedValueOnce(new Error('executor crash'))
    const def = { id: 'e1', type: 'rule', config: {}, version: 1 }
    const result = await mgr.runTestEval(def as any, { input: 'x' })
    expect(result.passed).toBe(false)
    expect(result.errorMessage).toMatch(/executor crash/)
  })
})

describe('EvalWorkerManager — refreshCredentials', () => {
  it('refreshes AWS and API key credentials', async () => {
    const mgr = await startManager()
    ;(CredentialStore.getAwsCredentials as jest.Mock).mockResolvedValue({ accessKeyId: 'NEW' })
    ;(CredentialStore.getAllEnvVars as jest.Mock).mockResolvedValue({ ANTHROPIC_API_KEY: 'sk-ant' })
    await mgr.refreshCredentials()
    expect(CredentialStore.getAwsCredentials).toHaveBeenCalled()
    expect(CredentialStore.getAllEnvVars).toHaveBeenCalled()
    mgr.shutdown()
  })

  it('handles refresh errors gracefully', async () => {
    const mgr = await startManager()
    ;(CredentialStore.getAwsCredentials as jest.Mock).mockRejectedValue(new Error('store error'))
    await expect(mgr.refreshCredentials()).resolves.not.toThrow()
    mgr.shutdown()
  })
})

// ─── Additional coverage tests ────────────────────────────────────────────────

describe('EvalWorkerManager — worker error and exit handlers', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    workerMessageCallback = null
  })

  it('worker error event is logged', async () => {
    const mgr = await startManager()
    const errorCb = mockWorkerOn.mock.calls.find(([e]) => e === 'error')?.[1]
    expect(errorCb).toBeDefined()
    expect(() => errorCb(new Error('worker crashed'))).not.toThrow()
    mgr.shutdown()
  })

  it('worker exit with code 0 does not restart', async () => {
    const mgr = await startManager()
    const callsBefore = MockWorker.mock.calls.length
    const exitCb = mockWorkerOn.mock.calls.find(([e]) => e === 'exit')?.[1]
    jest.useFakeTimers()
    exitCb(0)
    await jest.advanceTimersByTimeAsync(5000)
    jest.useRealTimers()
    expect(MockWorker.mock.calls.length).toBe(callsBefore) // no restart
    mgr.shutdown()
  })

  it('worker exit with code != 0 schedules a restart', async () => {
    const callsBefore = MockWorker.mock.calls.length
    const mgr = await startManager()
    const exitCb = mockWorkerOn.mock.calls.find(([e]) => e === 'exit')?.[1]
    jest.useFakeTimers()
    exitCb(1) // non-zero exit
    await jest.advanceTimersByTimeAsync(4000) // > 3s restart delay
    jest.useRealTimers()
    expect(MockWorker.mock.calls.length).toBeGreaterThan(callsBefore + 1) // spawned again
    mgr.shutdown()
  })
})

describe('EvalWorkerManager — spawnWorker error path', () => {
  it('catches Worker construction error gracefully', async () => {
    jest.clearAllMocks()
    workerMessageCallback = null
    MockWorker.mockImplementationOnce(() => {
      throw new Error('Cannot create worker')
    })
    const evalDb = makeEvalDb()
    const mgr = new EvalWorkerManager(evalDb as any, null)
    jest.useFakeTimers()
    await expect(mgr.start()).resolves.not.toThrow()
    jest.useRealTimers()
    mgr.shutdown()
  })
})

describe('EvalWorkerManager — regression detection', () => {
  let evalDb: ReturnType<typeof makeEvalDb>
  let mgr: EvalWorkerManager

  beforeEach(async () => {
    jest.clearAllMocks()
    workerMessageCallback = null
    evalDb = makeEvalDb()
    mgr = await startManager(evalDb)
  })

  afterEach(() => mgr.shutdown())

  it('marks regression when score is far below rolling mean', () => {
    evalDb.countActiveJobsForRun.mockReturnValue(0)
    evalDb.computeRollingStats.mockReturnValue({
      evalId: 'eval1',
      mean: 0.9,
      stdDev: 0.05,
      sampleCount: 25,
    })
    evalDb.listEvalResults.mockReturnValue([{ id: 'result1' }])
    workerMessageCallback?.({
      type: 'result',
      jobId: 'job1',
      runId: 'run1',
      evalId: 'eval1',
      evalVersion: 1,
      score: 0.5, // 0.9 - 1.5*0.05 = 0.825 — this is below it
      passed: false,
    })
    expect(evalDb.updateEvalResult).toHaveBeenCalledWith('result1', { regressionDetected: true })
  })

  it('does not mark regression when sample count < 20', () => {
    evalDb.countActiveJobsForRun.mockReturnValue(0)
    evalDb.computeRollingStats.mockReturnValue({
      evalId: 'eval1',
      mean: 0.9,
      stdDev: 0.05,
      sampleCount: 10, // below 20
    })
    evalDb.listEvalResults.mockReturnValue([{ id: 'result1' }])
    workerMessageCallback?.({
      type: 'result',
      jobId: 'job2',
      runId: 'run1',
      evalId: 'eval1',
      evalVersion: 1,
      score: 0.1,
      passed: false,
    })
    expect(evalDb.updateEvalResult).not.toHaveBeenCalled()
  })
})

describe('EvalWorkerManager — setupIpcListeners handler callbacks', () => {
  it('PAUSE handler invokes pause() and returns ok', async () => {
    const mgr = await startManager()
    const capturedHandlers: Map<string, (...args: any[]) => any> = new Map()
    const mockIpc = {
      handle: jest.fn((ch: string, fn: (...a: any[]) => any) => capturedHandlers.set(ch, fn)),
      removeAllListeners: jest.fn(),
    }
    mgr.setupIpcListeners(mockIpc as any)
    const pauseHandler = capturedHandlers.get(EVAL_IPC.WORKERS_PAUSE)!
    const result = pauseHandler()
    expect(result).toEqual({ ok: true, data: null })
    expect(mockWorkerPostMessage).toHaveBeenCalledWith({ type: 'pause' })
    mgr.shutdown()
  })

  it('RESUME handler invokes resume() and returns ok', async () => {
    const mgr = await startManager()
    const capturedHandlers: Map<string, (...args: any[]) => any> = new Map()
    const mockIpc = {
      handle: jest.fn((ch: string, fn: (...a: any[]) => any) => capturedHandlers.set(ch, fn)),
      removeAllListeners: jest.fn(),
    }
    mgr.setupIpcListeners(mockIpc as any)
    const resumeHandler = capturedHandlers.get(EVAL_IPC.WORKERS_RESUME)!
    const result = resumeHandler()
    expect(result).toEqual({ ok: true, data: null })
    expect(mockWorkerPostMessage).toHaveBeenCalledWith({ type: 'resume' })
    mgr.shutdown()
  })
})

describe('EvalWorkerManager — setupBatterySaver', () => {
  it('posts battery_saver=true on on-battery event', () => {
    jest.clearAllMocks()
    workerMessageCallback = null
    const { powerMonitor } = require('electron')
    const capturedListeners: Map<string, () => void> = new Map()
    ;(powerMonitor.on as jest.Mock).mockImplementation((event: string, cb: () => void) => {
      capturedListeners.set(event, cb)
    })
    startManager().then((mgr) => {
      mgr.setupBatterySaver()
      capturedListeners.get('on-battery')?.()
      expect(mockWorkerPostMessage).toHaveBeenCalledWith({
        type: 'battery_saver',
        batterySaver: true,
      })
      capturedListeners.get('on-ac')?.()
      expect(mockWorkerPostMessage).toHaveBeenCalledWith({
        type: 'battery_saver',
        batterySaver: false,
      })
      mgr.shutdown()
    })
  })
})

describe('EvalWorkerManager — start() with actual API keys', () => {
  it('caches OLLAMA_BASE_URL when present in env vars', async () => {
    jest.clearAllMocks()
    workerMessageCallback = null
    ;(CredentialStore.getAllEnvVars as jest.Mock).mockResolvedValue({
      ANTHROPIC_API_KEY: 'sk-ant',
      OPENAI_API_KEY: 'sk-oai',
      OLLAMA_BASE_URL: 'http://localhost:11434',
    })
    const mgr = new EvalWorkerManager(makeEvalDb() as any, null)
    jest.useFakeTimers()
    await mgr.start()
    jest.useRealTimers()
    expect((mgr as any).cachedApiKeyCreds?.ollamaBaseUrl).toBe('http://localhost:11434')
    mgr.shutdown()
  })
})

describe('EvalWorkerManager — memory monitor triggers restart', () => {
  it('restartWorker is a no-op when worker is null', async () => {
    jest.clearAllMocks()
    workerMessageCallback = null
    const mgr = await startManager()
    // Simulate worker becoming null (e.g. after shutdown)
    ;(mgr as any).worker = null
    expect(() => (mgr as any).restartWorker()).not.toThrow()
  })

  it('restartWorker tears down and respawns the worker', async () => {
    jest.clearAllMocks()
    workerMessageCallback = null
    const callsBefore = MockWorker.mock.calls.length
    const mgr = await startManager()
    jest.useFakeTimers()
    ;(mgr as any).restartWorker()
    await jest.advanceTimersByTimeAsync(4000)
    jest.useRealTimers()
    expect(MockWorker.mock.calls.length).toBeGreaterThan(callsBefore + 1)
    mgr.shutdown()
  })

  it('memory monitor fires restartsWorker when RSS >= MEMORY_RESTART_MB', async () => {
    jest.clearAllMocks()
    workerMessageCallback = null
    const evalDb = makeEvalDb()
    const mgr = new EvalWorkerManager(evalDb as any, null)
    const restartSpy = jest.spyOn(mgr as any, 'restartWorker').mockImplementation(() => {})
    jest.spyOn(process, 'memoryUsage').mockReturnValue({
      rss: 650 * 1024 * 1024, // 650 MB > MEMORY_RESTART_MB=600
      heapUsed: 0,
      heapTotal: 0,
      external: 0,
      arrayBuffers: 0,
    })
    jest.useFakeTimers()
    await mgr.start() // registers interval under fake timers
    await jest.advanceTimersByTimeAsync(5 * 60 * 1000 + 100)
    jest.useRealTimers()
    jest.restoreAllMocks()
    expect(restartSpy).toHaveBeenCalled()
    mgr.shutdown()
  })

  it('memory monitor logs warning when RSS >= MEMORY_WARN_MB but < RESTART', async () => {
    jest.clearAllMocks()
    workerMessageCallback = null
    const evalDb = makeEvalDb()
    const mgr = new EvalWorkerManager(evalDb as any, null)
    const restartSpy = jest.spyOn(mgr as any, 'restartWorker').mockImplementation(() => {})
    jest.spyOn(process, 'memoryUsage').mockReturnValue({
      rss: 500 * 1024 * 1024, // 500 MB > MEMORY_WARN_MB=400 but < RESTART=600
      heapUsed: 0,
      heapTotal: 0,
      external: 0,
      arrayBuffers: 0,
    })
    jest.useFakeTimers()
    await mgr.start()
    await jest.advanceTimersByTimeAsync(5 * 60 * 1000 + 100)
    jest.useRealTimers()
    jest.restoreAllMocks()
    expect(restartSpy).not.toHaveBeenCalled()
    mgr.shutdown()
  })
})

// ─── scheduleRestart executes callback ───────────────────────────────────────

describe('EvalWorkerManager — scheduleRestart', () => {
  it('scheduleRestart timer calls restartWorker and re-schedules', () => {
    jest.clearAllMocks()
    const evalDb = makeEvalDb()
    const mgr = new EvalWorkerManager(evalDb as any, null)
    const restartSpy = jest.spyOn(mgr as any, 'restartWorker').mockImplementation(() => {})
    const rescheduleSpy = jest.spyOn(mgr as any, 'scheduleRestart')
    jest.useFakeTimers()
    // Call scheduleRestart directly to avoid network-monitor intervals
    ;(mgr as any).scheduleRestart()
    // Fire only the pending timer (not the re-scheduled one)
    jest.runOnlyPendingTimers()
    jest.useRealTimers()
    expect(restartSpy).toHaveBeenCalled()
    // It re-schedules itself
    expect(rescheduleSpy).toHaveBeenCalledTimes(2) // initial + re-schedule
    mgr.shutdown()
  })
})

// ─── sendJob for non-llm_judge type ──────────────────────────────────────────

describe('EvalWorkerManager — sendJob for non-llm_judge', () => {
  it('posts job without aws/api key creds for rule-type evals', async () => {
    jest.clearAllMocks()
    workerMessageCallback = null
    const evalDb = makeEvalDb()
    const runId = 'run-rule'
    const run = {
      id: runId,
      inputMessage: 'q',
      outputResponse: 'a',
      latencyMs: 50,
      inputTokens: 5,
      outputTokens: 5,
      toolCallCount: 0,
      model: 'test',
      historyFile: null,
    }
    const def = {
      id: 'eval-rule',
      type: 'rule',
      version: 1,
      priority: 'normal',
      config: { ruleType: 'keyword_contains', keywords: ['hello'] },
    }
    const job = {
      id: 'job-rule',
      runId,
      evalId: 'eval-rule',
      evalType: 'rule' as const,
      retryCount: 0,
    }
    evalDb.loadRecoverableJobs.mockReturnValue([job])
    evalDb.getEvalRun.mockReturnValue(run)
    evalDb.getEvalDefinition.mockReturnValue(def)

    const mgr = await startManager(evalDb)
    // After start, reloadPendingJobs fires sendJob — message should have been posted
    expect(mockWorkerPostMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'job', evalType: 'rule' })
    )
    // For non-llm_judge, no awsCreds field should be added
    const calls = mockWorkerPostMessage.mock.calls
    const jobCall = calls.find(([m]: [any]) => m.type === 'job')
    expect(jobCall?.[0]).not.toHaveProperty('awsCreds')
    mgr.shutdown()
  })
})

// ─── refreshCredentials catch blocks ─────────────────────────────────────────

describe('EvalWorkerManager — refreshCredentials error handling', () => {
  it('sets cachedAwsCreds to null when getAwsCredentials throws', async () => {
    const mgr = await startManager()
    ;(CredentialStore.getAwsCredentials as jest.Mock).mockRejectedValueOnce(new Error('denied'))
    await mgr.refreshCredentials()
    expect((mgr as any).cachedAwsCreds).toBeNull()
    mgr.shutdown()
  })

  it('sets cachedApiKeyCreds to null when getAllEnvVars throws', async () => {
    const mgr = await startManager()
    ;(CredentialStore.getAwsCredentials as jest.Mock).mockResolvedValueOnce(null)
    ;(CredentialStore.getAllEnvVars as jest.Mock).mockRejectedValueOnce(new Error('denied'))
    await mgr.refreshCredentials()
    expect((mgr as any).cachedApiKeyCreds).toBeNull()
    mgr.shutdown()
  })
})
