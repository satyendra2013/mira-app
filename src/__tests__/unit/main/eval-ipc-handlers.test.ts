/**
 * Unit tests for main/eval-ipc-handlers.ts
 *
 * Captures ipcMain.handle() registrations and invokes handlers directly,
 * exercising all channels with mocked evalDb/workerManager/evalCapture.
 */

jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
jest.mock('electron', () => ({
  app: { getPath: jest.fn().mockReturnValue('/tmp'), on: jest.fn() },
  ipcMain: { handle: jest.fn(), on: jest.fn() },
}))
jest.mock('node:fs', () => ({
  rmSync: jest.fn(),
  mkdirSync: jest.fn(),
}))
jest.mock('../../../main/log-retention', () => ({
  deleteLogFilesOlderThan: jest.fn().mockReturnValue({ deleted: 0, freedBytes: 0 }),
  computeLogDirSize: jest.fn().mockReturnValue(0),
}))

import { setupEvalIpcHandlers } from '../../../main/eval-ipc-handlers'
import { EVAL_IPC } from '../../../shared/constants'
import { deleteLogFilesOlderThan, computeLogDirSize } from '../../../main/log-retention'
import { rmSync, mkdirSync } from 'node:fs'

const mockDeleteLogFiles = deleteLogFilesOlderThan as jest.MockedFunction<
  typeof deleteLogFilesOlderThan
>
const mockComputeLogDirSize = computeLogDirSize as jest.MockedFunction<typeof computeLogDirSize>
const mockRmSync = rmSync as jest.MockedFunction<typeof rmSync>
const mockMkdirSync = mkdirSync as jest.MockedFunction<typeof mkdirSync>

// ─── Mock objects ─────────────────────────────────────────────────────────────

const mockEvalDb = {
  createEvalDefinition: jest.fn(),
  updateEvalDefinition: jest.fn(),
  archiveEvalDefinition: jest.fn(),
  listActiveEvalDefinitions: jest.fn().mockReturnValue([]),
  listEvalDefinitions: jest.fn().mockReturnValue([]),
  getEvalDefinition: jest.fn(),
  listEvalResults: jest.fn().mockReturnValue([]),
  getEvalRun: jest.fn(),
  listEvalRuns: jest.fn().mockReturnValue([]),
  getRunSummaries: jest.fn().mockReturnValue([]),
  getAggregatedScore: jest.fn(),
  listProfiles: jest.fn().mockReturnValue([]),
  createProfile: jest.fn(),
  updateProfile: jest.fn(),
  deleteProfile: jest.fn(),
  getSetting: jest.fn().mockReturnValue(null),
  setSetting: jest.fn(),
  getDbSizeBytes: jest.fn().mockReturnValue(1000),
  deleteRun: jest.fn(),
  deleteOldRuns: jest.fn().mockReturnValue(5),
  vacuum: jest.fn(),
  getScoresForAB: jest.fn().mockReturnValue({ scoresA: [], scoresB: [] }),
  updateEvalResult: jest.fn(),
  updateProfileOverride: jest.fn(),
  getEvalResultById: jest.fn(),
}

const mockWorkerManager = {
  runTestEval: jest.fn(),
  setupIpcListeners: jest.fn(),
  setConcurrency: jest.fn(),
  reAggregateForReview: jest.fn(),
}

const mockEvalCapture = {
  setEnabled: jest.fn(),
}

const mockIpcMain = {
  handle: jest.fn(),
  on: jest.fn(),
}

const mockWindow = {} as any

// ─── Handler capture helpers ──────────────────────────────────────────────────

const handlers: Map<string, (...args: any[]) => Promise<any>> = new Map()

function call(channel: string, args?: unknown) {
  const h = handlers.get(channel)
  if (!h) throw new Error(`No handler registered for channel: ${channel}`)
  return h({ sender: {} }, args)
}

beforeEach(() => {
  jest.clearAllMocks()
  handlers.clear()
  mockIpcMain.handle.mockImplementation((channel: string, fn: (...args: any[]) => any) => {
    handlers.set(channel, fn)
  })
  setupEvalIpcHandlers(
    mockIpcMain as any,
    mockWindow,
    mockEvalDb as any,
    mockWorkerManager as any,
    mockEvalCapture as any
  )
})

// ─── Eval Definitions ─────────────────────────────────────────────────────────

describe('eval-ipc-handlers — eval definitions', () => {
  it('EVAL_CREATE calls createEvalDefinition and returns ok', async () => {
    const def = { id: 'd1', name: 'Test', type: 'rule' }
    mockEvalDb.createEvalDefinition.mockReturnValue(def)
    const result = await call(EVAL_IPC.EVAL_CREATE, { name: 'Test', type: 'rule' })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(def)
    expect(mockEvalDb.createEvalDefinition).toHaveBeenCalled()
  })

  it('EVAL_UPDATE returns ok with updated def', async () => {
    const updated = { id: 'd1', name: 'Updated' }
    mockEvalDb.updateEvalDefinition.mockReturnValue(updated)
    const result = await call(EVAL_IPC.EVAL_UPDATE, { id: 'd1', name: 'Updated' })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(updated)
  })

  it('EVAL_UPDATE returns err when def not found', async () => {
    mockEvalDb.updateEvalDefinition.mockReturnValue(null)
    const result = await call(EVAL_IPC.EVAL_UPDATE, { id: 'nonexistent' })
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/nonexistent/)
  })

  it('EVAL_ARCHIVE calls archiveEvalDefinition', async () => {
    const result = await call(EVAL_IPC.EVAL_ARCHIVE, { id: 'd1' })
    expect(result.ok).toBe(true)
    expect(result.data).toBeNull()
    expect(mockEvalDb.archiveEvalDefinition).toHaveBeenCalledWith('d1')
  })

  it('EVAL_LIST returns all definitions when activeOnly is falsy', async () => {
    const defs = [{ id: 'd1' }, { id: 'd2' }]
    mockEvalDb.listEvalDefinitions.mockReturnValue(defs)
    const result = await call(EVAL_IPC.EVAL_LIST, {})
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(defs)
    expect(mockEvalDb.listEvalDefinitions).toHaveBeenCalled()
  })

  it('EVAL_LIST returns only active definitions when activeOnly is true', async () => {
    const active = [{ id: 'd1' }]
    mockEvalDb.listActiveEvalDefinitions.mockReturnValue(active)
    const result = await call(EVAL_IPC.EVAL_LIST, { activeOnly: true })
    expect(result.ok).toBe(true)
    expect(mockEvalDb.listActiveEvalDefinitions).toHaveBeenCalled()
  })

  it('EVAL_GET returns definition for known id', async () => {
    const def = { id: 'd1', name: 'Test' }
    mockEvalDb.getEvalDefinition.mockReturnValue(def)
    const result = await call(EVAL_IPC.EVAL_GET, { id: 'd1' })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(def)
  })

  it('EVAL_GET returns null for unknown id', async () => {
    mockEvalDb.getEvalDefinition.mockReturnValue(null)
    const result = await call(EVAL_IPC.EVAL_GET, { id: 'nope' })
    expect(result.ok).toBe(true)
    expect(result.data).toBeNull()
  })

  it('EVAL_TEST runs inline test and returns result', async () => {
    const def = { id: 'd1', name: 'Test' }
    const testResult = { score: 0.9, passed: true }
    mockEvalDb.getEvalDefinition.mockReturnValue(def)
    mockWorkerManager.runTestEval.mockResolvedValue(testResult)
    const result = await call(EVAL_IPC.EVAL_TEST, {
      defId: 'd1',
      sample: { input: 'hello', expectedOutput: 'world' },
    })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(testResult)
  })

  it('EVAL_TEST returns err when definition not found', async () => {
    mockEvalDb.getEvalDefinition.mockReturnValue(null)
    const result = await call(EVAL_IPC.EVAL_TEST, {
      defId: 'missing',
      sample: { input: 'x' },
    })
    expect(result.ok).toBe(false)
  })

  it('catches thrown errors and returns err', async () => {
    mockEvalDb.createEvalDefinition.mockImplementation(() => {
      throw new Error('DB failure')
    })
    const result = await call(EVAL_IPC.EVAL_CREATE, {})
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/DB failure/)
  })
})

// ─── Results & Runs ───────────────────────────────────────────────────────────

describe('eval-ipc-handlers — results & runs', () => {
  it('RESULTS_QUERY lists results with filter', async () => {
    const results = [{ id: 'r1' }]
    mockEvalDb.listEvalResults.mockReturnValue(results)
    const result = await call(EVAL_IPC.RESULTS_QUERY, { evalId: 'e1' })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(results)
    expect(mockEvalDb.listEvalResults).toHaveBeenCalledWith({ evalId: 'e1' })
  })

  it('RESULTS_RUN returns run for known runId', async () => {
    const run = { id: 'run1', sessionId: 's1' }
    mockEvalDb.getEvalRun.mockReturnValue(run)
    const result = await call(EVAL_IPC.RESULTS_RUN, { runId: 'run1' })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(run)
  })

  it('RESULTS_RUN returns null for unknown runId', async () => {
    mockEvalDb.getEvalRun.mockReturnValue(null)
    const result = await call(EVAL_IPC.RESULTS_RUN, { runId: 'nope' })
    expect(result.ok).toBe(true)
    expect(result.data).toBeNull()
  })

  it('RUNS_LIST lists runs with limit', async () => {
    const runs = [{ id: 'run1' }]
    mockEvalDb.listEvalRuns.mockReturnValue(runs)
    const result = await call(EVAL_IPC.RUNS_LIST, { limit: 10 })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(runs)
    expect(mockEvalDb.listEvalRuns).toHaveBeenCalledWith({ limit: 10 })
  })

  it('RUNS_LIST uses default limit of 50 when not provided', async () => {
    await call(EVAL_IPC.RUNS_LIST, {})
    expect(mockEvalDb.listEvalRuns).toHaveBeenCalledWith({ limit: 50 })
  })

  it('RUNS_SUMMARIES returns summaries', async () => {
    const summaries = [{ runId: 'run1' }]
    mockEvalDb.getRunSummaries.mockReturnValue(summaries)
    const result = await call(EVAL_IPC.RUNS_SUMMARIES, { limit: 5 })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(summaries)
  })

  it('RESULTS_EXPORT returns CSV string', async () => {
    mockEvalDb.listEvalResults.mockReturnValue([
      {
        id: 'r1',
        runId: 'run1',
        evalId: 'e1',
        score: 0.9,
        passed: true,
        status: 'complete',
        createdAt: '2024-01-01',
      },
    ])
    const result = await call(EVAL_IPC.RESULTS_EXPORT, { evalId: 'e1', format: 'csv' })
    expect(result.ok).toBe(true)
    expect(typeof result.data).toBe('string')
    expect(result.data).toContain('id,runId,evalId')
    expect(result.data).toContain('r1')
  })

  it('RESULTS_EXPORT filters by runId in-memory', async () => {
    mockEvalDb.listEvalResults.mockReturnValue([
      {
        id: 'r1',
        runId: 'run1',
        evalId: 'e1',
        score: 1,
        passed: true,
        status: 'complete',
        createdAt: '2024-01-01',
      },
      {
        id: 'r2',
        runId: 'run2',
        evalId: 'e1',
        score: 0,
        passed: false,
        status: 'error',
        createdAt: '2024-01-02',
      },
    ])
    const result = await call(EVAL_IPC.RESULTS_EXPORT, { runId: 'run1', format: 'csv' })
    expect(result.data).toContain('r1')
    expect(result.data).not.toContain('r2')
  })

  it('RESULTS_HUMAN_REVIEW saves global override', async () => {
    mockEvalDb.getEvalResultById.mockReturnValue({ runId: 'run1' })
    const result = await call(EVAL_IPC.RESULTS_HUMAN_REVIEW, {
      resultId: 'r1',
      humanScore: 0.8,
      humanComment: 'good',
    })
    expect(result.ok).toBe(true)
    expect(mockEvalDb.updateEvalResult).toHaveBeenCalledWith(
      'r1',
      expect.objectContaining({ humanOverride: expect.objectContaining({ score: 0.8 }) })
    )
    expect(mockWorkerManager.reAggregateForReview).toHaveBeenCalledWith('run1')
  })

  it('RESULTS_HUMAN_REVIEW saves profile-scoped override', async () => {
    mockEvalDb.getEvalResultById.mockReturnValue({ runId: 'run1' })
    const result = await call(EVAL_IPC.RESULTS_HUMAN_REVIEW, {
      resultId: 'r1',
      humanScore: 0.9,
      profileId: 'p1',
    })
    expect(result.ok).toBe(true)
    expect(mockEvalDb.updateProfileOverride).toHaveBeenCalledWith(
      'r1',
      'p1',
      expect.objectContaining({ score: 0.9 })
    )
  })

  it('RUNS_DELETE calls deleteRun', async () => {
    const result = await call(EVAL_IPC.RUNS_DELETE, { runId: 'run1' })
    expect(result.ok).toBe(true)
    expect(mockEvalDb.deleteRun).toHaveBeenCalledWith('run1')
  })

  it('eval:scores:run returns aggregated score', async () => {
    const score = { runId: 'run1', compositeScore: 0.85 }
    mockEvalDb.getAggregatedScore.mockReturnValue(score)
    const result = await call('eval:scores:run', { runId: 'run1' })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(score)
  })

  it('eval:scores:run returns null for unknown runId', async () => {
    mockEvalDb.getAggregatedScore.mockReturnValue(null)
    const result = await call('eval:scores:run', { runId: 'nope' })
    expect(result.ok).toBe(true)
    expect(result.data).toBeNull()
  })
})

// ─── Profiles ─────────────────────────────────────────────────────────────────

describe('eval-ipc-handlers — profiles', () => {
  it('PROFILES_LIST returns profiles', async () => {
    const profiles = [{ id: 'p1', name: 'Prod' }]
    mockEvalDb.listProfiles.mockReturnValue(profiles)
    const result = await call(EVAL_IPC.PROFILES_LIST)
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(profiles)
  })

  it('PROFILES_CREATE creates and returns profile', async () => {
    const profile = { id: 'p1', name: 'New' }
    mockEvalDb.createProfile.mockReturnValue(profile)
    const result = await call(EVAL_IPC.PROFILES_CREATE, { name: 'New', passThreshold: 0.7 })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual(profile)
    expect(mockEvalDb.createProfile).toHaveBeenCalled()
  })

  it('PROFILES_UPDATE updates and returns updated profile', async () => {
    const profiles = [{ id: 'p1', name: 'Updated' }]
    mockEvalDb.listProfiles.mockReturnValue(profiles)
    const result = await call(EVAL_IPC.PROFILES_UPDATE, { id: 'p1', name: 'Updated' })
    expect(result.ok).toBe(true)
    expect(result.data).toEqual({ id: 'p1', name: 'Updated' })
    expect(mockEvalDb.updateProfile).toHaveBeenCalledWith('p1', expect.any(Object))
  })

  it('PROFILES_UPDATE returns null when profile not found after update', async () => {
    mockEvalDb.listProfiles.mockReturnValue([])
    const result = await call(EVAL_IPC.PROFILES_UPDATE, { id: 'nope', name: 'X' })
    expect(result.ok).toBe(true)
    expect(result.data).toBeNull()
  })

  it('PROFILES_DELETE calls deleteProfile', async () => {
    const result = await call(EVAL_IPC.PROFILES_DELETE, { id: 'p1' })
    expect(result.ok).toBe(true)
    expect(mockEvalDb.deleteProfile).toHaveBeenCalledWith('p1')
  })
})

// ─── Settings ─────────────────────────────────────────────────────────────────

describe('eval-ipc-handlers — settings', () => {
  it('SETTINGS_GET returns all settings', async () => {
    mockEvalDb.getSetting.mockImplementation((_key: string, def: unknown) => def)
    mockEvalDb.getDbSizeBytes.mockReturnValue(2048)
    const result = await call(EVAL_IPC.SETTINGS_GET)
    expect(result.ok).toBe(true)
    expect(result.data).toHaveProperty(['eval.enabled'])
    expect(result.data).toHaveProperty(['eval.dbSizeBytes'], 2048)
  })

  it('SETTINGS_GET falls back to legacy activeProfileId if activeProfileIds is null', async () => {
    mockEvalDb.getSetting.mockImplementation((key: string, def: unknown) => {
      if (key === 'eval.activeProfileIds') return null
      if (key === 'eval.activeProfileId') return 'p1'
      return def
    })
    const result = await call(EVAL_IPC.SETTINGS_GET)
    expect(result.ok).toBe(true)
    expect(result.data['eval.activeProfileIds']).toEqual(['p1'])
  })

  it('SETTINGS_GET returns empty array when no profile set', async () => {
    mockEvalDb.getSetting.mockReturnValue(null)
    const result = await call(EVAL_IPC.SETTINGS_GET)
    expect(result.data['eval.activeProfileIds']).toEqual([])
  })

  it('SETTINGS_SAVE persists each key-value pair', async () => {
    const result = await call(EVAL_IPC.SETTINGS_SAVE, {
      'eval.enabled': true,
      'eval.retentionDays': 30,
    })
    expect(result.ok).toBe(true)
    expect(mockEvalDb.setSetting).toHaveBeenCalledWith('eval.enabled', true)
    expect(mockEvalDb.setSetting).toHaveBeenCalledWith('eval.retentionDays', 30)
  })

  it('SETTINGS_SAVE updates concurrency on workerManager', async () => {
    await call(EVAL_IPC.SETTINGS_SAVE, { 'eval.llmConcurrency': 4 })
    expect(mockWorkerManager.setConcurrency).toHaveBeenCalledWith(4)
  })

  it('SETTINGS_SAVE sets enabled on evalCapture', async () => {
    await call(EVAL_IPC.SETTINGS_SAVE, { 'eval.enabled': false })
    expect(mockEvalCapture.setEnabled).toHaveBeenCalledWith(false)
  })
})

// ─── Cleanup ──────────────────────────────────────────────────────────────────

describe('eval-ipc-handlers — cleanup', () => {
  it('CLEANUP_NOW deletes old runs and vacuums', async () => {
    mockEvalDb.getSetting.mockReturnValue(30)
    mockEvalDb.deleteOldRuns.mockReturnValue(10)
    mockEvalDb.getDbSizeBytes.mockReturnValue(512)
    const result = await call(EVAL_IPC.CLEANUP_NOW)
    expect(result.ok).toBe(true)
    expect(result.data).toEqual({ deleted: 10, newSizeBytes: 512 })
    expect(mockEvalDb.vacuum).toHaveBeenCalled()
  })
})

// ─── A/B Compare ──────────────────────────────────────────────────────────────

describe('eval-ipc-handlers — AB compare', () => {
  it('AB_COMPARE returns insufficient_data when samples < 20', async () => {
    mockEvalDb.getScoresForAB.mockReturnValue({
      scoresA: [0.8, 0.9],
      scoresB: [0.7, 0.85],
    })
    const result = await call(EVAL_IPC.AB_COMPARE, {
      aLabel: 'Model A',
      bLabel: 'Model B',
    })
    expect(result.ok).toBe(true)
    expect(result.data.recommendation).toBe('insufficient_data')
  })

  it('AB_COMPARE returns no_difference when samples >= 20 and p >= 0.05', async () => {
    const scores = Array(25).fill(0.8)
    mockEvalDb.getScoresForAB.mockReturnValue({ scoresA: scores, scoresB: scores })
    const result = await call(EVAL_IPC.AB_COMPARE, {})
    expect(result.ok).toBe(true)
    // Identical distributions → no difference
    expect(result.data.recommendation).toBe('no_difference')
  })

  it('AB_COMPARE uses default "Config A"/"Config B" labels', async () => {
    mockEvalDb.getScoresForAB.mockReturnValue({ scoresA: [], scoresB: [] })
    const result = await call(EVAL_IPC.AB_COMPARE, {})
    expect(result.ok).toBe(true)
    expect(result.data.configA.label).toBe('Config A')
    expect(result.data.configB.label).toBe('Config B')
  })

  it('AB_COMPARE includes histogram buckets, mean, stdDev stats', async () => {
    const scoresA = Array(22).fill(0.75)
    const scoresB = Array(22).fill(0.85)
    mockEvalDb.getScoresForAB.mockReturnValue({ scoresA, scoresB })
    const result = await call(EVAL_IPC.AB_COMPARE, {})
    expect(result.data.configA.mean).toBeCloseTo(0.75)
    expect(result.data.configB.mean).toBeCloseTo(0.85)
    expect(result.data.configA.histogramBuckets).toHaveLength(10)
  })
})

// ─── workerManager.setupIpcListeners is called ───────────────────────────────

describe('eval-ipc-handlers — registration', () => {
  it('calls workerManager.setupIpcListeners during setup', () => {
    expect(mockWorkerManager.setupIpcListeners).toHaveBeenCalledWith(mockIpcMain)
  })
})

// ─── Structured Logging IPC ───────────────────────────────────────────────────

describe('eval-ipc-handlers — LOGGING_CLEANUP', () => {
  it('returns { deleted: 0, freedBytes: 0 } when retentionDays is 0 (keep forever)', async () => {
    mockEvalDb.getSetting.mockReturnValue(0)
    const result = await call(EVAL_IPC.LOGGING_CLEANUP)
    expect(result.ok).toBe(true)
    expect(result.data).toEqual({ deleted: 0, freedBytes: 0 })
    expect(mockDeleteLogFiles).not.toHaveBeenCalled()
  })

  it('calls deleteLogFilesOlderThan with correct cutoff when retentionDays > 0', async () => {
    mockEvalDb.getSetting.mockReturnValue(7)
    mockDeleteLogFiles.mockReturnValue({ deleted: 3, freedBytes: 1024 })
    const before = Date.now()
    const result = await call(EVAL_IPC.LOGGING_CLEANUP)
    const after = Date.now()
    expect(result.ok).toBe(true)
    expect(result.data).toEqual({ deleted: 3, freedBytes: 1024 })
    expect(mockDeleteLogFiles).toHaveBeenCalledTimes(1)
    const [logsDir, cutoff] = mockDeleteLogFiles.mock.calls[0]
    expect(logsDir).toContain('logs')
    // cutoff should be ~7 days ago
    const sevenDaysMs = 7 * 24 * 60 * 60 * 1000
    expect(cutoff).toBeGreaterThanOrEqual(before - sevenDaysMs - 100)
    expect(cutoff).toBeLessThanOrEqual(after - sevenDaysMs + 100)
  })

  it('returns deleted:0 freedBytes:0 when no files match cutoff', async () => {
    mockEvalDb.getSetting.mockReturnValue(30)
    mockDeleteLogFiles.mockReturnValue({ deleted: 0, freedBytes: 0 })
    const result = await call(EVAL_IPC.LOGGING_CLEANUP)
    expect(result.ok).toBe(true)
    expect(result.data).toEqual({ deleted: 0, freedBytes: 0 })
  })

  it('uses logsDir derived from app.getPath("userData")', async () => {
    mockEvalDb.getSetting.mockReturnValue(14)
    mockDeleteLogFiles.mockReturnValue({ deleted: 1, freedBytes: 512 })
    await call(EVAL_IPC.LOGGING_CLEANUP)
    const [logsDir] = mockDeleteLogFiles.mock.calls[0]
    expect(logsDir).toBe('/tmp/logs')
  })
})

describe('eval-ipc-handlers — LOGGING_CLEAR', () => {
  it('returns { deletedBytes } equal to the size before clear', async () => {
    mockComputeLogDirSize.mockReturnValue(4096)
    const result = await call(EVAL_IPC.LOGGING_CLEAR)
    expect(result.ok).toBe(true)
    expect(result.data).toEqual({ deletedBytes: 4096 })
  })

  it('calls rmSync on the logs dir', async () => {
    mockComputeLogDirSize.mockReturnValue(0)
    await call(EVAL_IPC.LOGGING_CLEAR)
    expect(mockRmSync).toHaveBeenCalledWith('/tmp/logs', { recursive: true, force: true })
  })

  it('recreates rlm and nae subdirs after clearing', async () => {
    mockComputeLogDirSize.mockReturnValue(0)
    await call(EVAL_IPC.LOGGING_CLEAR)
    expect(mockMkdirSync).toHaveBeenCalledWith('/tmp/logs/rlm', { recursive: true })
    expect(mockMkdirSync).toHaveBeenCalledWith('/tmp/logs/nae', { recursive: true })
  })

  it('still returns ok even if rmSync throws', async () => {
    mockComputeLogDirSize.mockReturnValue(100)
    mockRmSync.mockImplementationOnce(() => {
      throw new Error('permission denied')
    })
    const result = await call(EVAL_IPC.LOGGING_CLEAR)
    // The handler catches the error internally via log.warn, so the outer ok/err
    // wrapper still resolves ok because the error is swallowed
    expect(result.ok).toBe(true)
  })

  it('computes size before deletion, not after', async () => {
    mockComputeLogDirSize.mockReturnValue(8192)
    const result = await call(EVAL_IPC.LOGGING_CLEAR)
    expect(result.data.deletedBytes).toBe(8192)
    // computeLogDirSize called once (before deletion)
    expect(mockComputeLogDirSize).toHaveBeenCalledTimes(1)
  })
})
