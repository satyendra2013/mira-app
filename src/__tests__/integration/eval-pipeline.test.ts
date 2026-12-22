/**
 * Integration tests for the eval scoring pipeline.
 *
 * Tests how EvalCapture + computeAggregatedScore + the rule/metric/similarity
 * executors work together: a captured agent response flows through the scheduler
 * and produces a coherent aggregated score.
 *
 * External dependencies mocked: EvalDatabaseManager (to avoid SQLite on disk),
 * electron (app.getPath), electron-log.
 */

import { EvalCapture } from '../../main/eval-capture'
import { computeAggregatedScore } from '../../main/eval-executors/score-aggregator'
import { executeRule } from '../../main/eval-executors/rule-executor'
import { executeMetric } from '../../main/eval-executors/metric-executor'
import { executeSimilarity } from '../../main/eval-executors/similarity-executor'
import type { EvalDefinition, EvalResult } from '../../shared/eval-types'

// ─── Mocks ────────────────────────────────────────────────────────────────────

jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
jest.mock('electron-log/node', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
jest.mock('node:fs', () => ({
  mkdirSync: jest.fn(),
  writeFileSync: jest.fn(),
  existsSync: jest.fn().mockReturnValue(false),
}))

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeDef(partial: Partial<EvalDefinition>): EvalDefinition {
  return {
    id: 'e1',
    name: 'Test Eval',
    type: 'rule',
    status: 'active',
    scope: 'chat',
    priority: 'normal',
    weight: 1,
    version: 1,
    config: { ruleType: 'keyword_contains', keywords: [] },
    profileIds: [],
    hasPassingTest: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...partial,
  }
}

function makeResult(partial: Partial<EvalResult>): EvalResult {
  return {
    id: 'r1',
    runId: 'run-1',
    evalId: 'e1',
    evalVersion: 1,
    score: 1.0,
    passed: true,
    detail: '',
    status: 'complete',
    regressionDetected: false,
    createdAt: new Date().toISOString(),
    ...partial,
  }
}

// ─── EvalCapture integration (with mocked DB) ─────────────────────────────────

describe('EvalCapture + EvalDatabaseManager integration', () => {
  function makeMockEvalDb() {
    const runs: unknown[] = []
    const jobs: unknown[] = []
    let evalEnabled = false

    return {
      getSetting: jest.fn((key: string, def: unknown) => {
        if (key === 'eval.enabled') return evalEnabled
        return def
      }),
      listActiveEvalDefinitions: jest.fn().mockReturnValue([]),
      createEvalRun: jest.fn((data) => {
        const run = { id: `run-${Date.now()}`, ...data }
        runs.push(run)
        return run
      }),
      createPendingJob: jest.fn((data) => {
        jobs.push(data)
      }),
      _runs: runs,
      _jobs: jobs,
      _setEnabled: (v: boolean) => {
        evalEnabled = v
      },
    }
  }

  it('returns null and creates no DB run when auto-capture is disabled', () => {
    const mockDb = makeMockEvalDb()
    const capture = new EvalCapture(mockDb as never)
    // enabled defaults to false (from getSetting)

    const result = capture.capture({
      sessionId: 's1',
      queryId: 'q1',
      content: 'Hello world response',
    })

    expect(result).toBeNull()
    expect(mockDb.createEvalRun).not.toHaveBeenCalled()
  })

  it('returns null when enabled but no active eval definitions match', () => {
    const mockDb = makeMockEvalDb()
    mockDb._setEnabled(true)
    mockDb.getSetting.mockImplementation((key: string, def: unknown) => {
      if (key === 'eval.enabled') return true
      return def
    })
    mockDb.listActiveEvalDefinitions.mockReturnValue([])

    const capture = new EvalCapture(mockDb as never)
    capture.setEnabled(true)

    const result = capture.capture({
      sessionId: 's1',
      queryId: 'q1',
      content: 'Hello world',
    })

    expect(result).toBeNull()
    expect(mockDb.createEvalRun).not.toHaveBeenCalled()
  })

  it('creates a run and pending jobs when enabled with matching eval definitions', () => {
    const mockDb = makeMockEvalDb()
    const evalDef = makeDef({ id: 'e-active', scope: 'chat' })
    mockDb.listActiveEvalDefinitions.mockReturnValue([evalDef])

    const capture = new EvalCapture(mockDb as never)
    capture.setEnabled(true)

    const runId = capture.capture({
      sessionId: 'sess-1',
      queryId: 'query-1',
      content: 'The answer is 42',
      mode: 'chat',
    })

    expect(runId).toBeTruthy()
    expect(mockDb.createEvalRun).toHaveBeenCalledTimes(1)
    expect(mockDb.createPendingJob).toHaveBeenCalledWith(
      expect.objectContaining({ evalId: 'e-active' })
    )
  })

  it('filters out evals whose scope does not match the run mode', () => {
    const mockDb = makeMockEvalDb()
    const chatDef = makeDef({ id: 'chat-eval', scope: 'chat' })
    const skillDef = makeDef({ id: 'skill-eval', scope: 'skill' })
    const allDef = makeDef({ id: 'all-eval', scope: 'all' })
    mockDb.listActiveEvalDefinitions.mockReturnValue([chatDef, skillDef, allDef])

    const capture = new EvalCapture(mockDb as never)
    capture.setEnabled(true)

    capture.capture({
      sessionId: 's1',
      queryId: 'q1',
      content: 'response',
      mode: 'chat',
    })

    // Only chat-eval and all-eval should create pending jobs
    const jobCalls = mockDb.createPendingJob.mock.calls.map(
      (c: [unknown]) => (c[0] as { evalId: string }).evalId
    )
    expect(jobCalls).toContain('chat-eval')
    expect(jobCalls).toContain('all-eval')
    expect(jobCalls).not.toContain('skill-eval')
  })

  it('invokes the onCapture callback with the correct runId', () => {
    const mockDb = makeMockEvalDb()
    const evalDef = makeDef({ id: 'e1', scope: 'all' })
    mockDb.listActiveEvalDefinitions.mockReturnValue([evalDef])

    const capture = new EvalCapture(mockDb as never)
    capture.setEnabled(true)

    const onCapture = jest.fn()
    capture.setOnCapture(onCapture)

    const runId = capture.capture({
      sessionId: 's1',
      queryId: 'q1',
      content: 'response',
    })

    expect(onCapture).toHaveBeenCalledWith(
      expect.objectContaining({ runId, sessionId: 's1', queryId: 'q1' })
    )
  })
})

// ─── Executor → Aggregator pipeline ──────────────────────────────────────────

describe('Executor results → score aggregation pipeline', () => {
  it('produces a passing aggregate when all executors pass', async () => {
    // Step 1: run executors
    const ruleResult = await executeRule(
      { ruleType: 'keyword_contains', keywords: ['answer'] },
      'The final answer is here'
    )
    const metricResult = executeMetric(
      { field: 'latency_ms', operator: 'lt', threshold: 1000 },
      { latencyMs: 300, inputTokens: 500, outputTokens: 100, toolCallCount: 1 }
    )
    const simResult = executeSimilarity(
      { referenceAnswer: 'The final answer is here', passThreshold: 0.8 },
      'The final answer is here'
    )

    // Step 2: map executor results to EvalResult shape
    const defs = [
      makeDef({ id: 'rule-1', weight: 1, type: 'rule' }),
      makeDef({ id: 'metric-1', weight: 1, type: 'metric' }),
      makeDef({ id: 'sim-1', weight: 1, type: 'similarity' }),
    ]

    const results: EvalResult[] = [
      makeResult({ evalId: 'rule-1', score: ruleResult.passed ? 1 : 0, passed: ruleResult.passed }),
      makeResult({
        evalId: 'metric-1',
        score: metricResult.passed ? 1 : 0,
        passed: metricResult.passed,
      }),
      makeResult({ evalId: 'sim-1', score: simResult.score, passed: simResult.passed }),
    ]

    // Step 3: aggregate
    const agg = computeAggregatedScore('run-1', results, defs)

    expect(agg.passed).toBe(true)
    expect(agg.compositeScore).toBeGreaterThanOrEqual(0.7)
    expect(agg.criticalFailure).toBe(false)
  })

  it('produces a failing aggregate when a critical rule executor fails', async () => {
    const ruleResult = await executeRule(
      { ruleType: 'keyword_contains', keywords: ['MISSING_KEYWORD'] },
      'Completely different response'
    )

    const defs = [makeDef({ id: 'rule-crit', weight: 1, type: 'rule', priority: 'critical' })]
    const results: EvalResult[] = [
      makeResult({
        evalId: 'rule-crit',
        score: ruleResult.passed ? 1 : 0,
        passed: ruleResult.passed,
      }),
    ]

    const agg = computeAggregatedScore('run-fail', results, defs)

    expect(agg.passed).toBe(false)
    expect(agg.compositeScore).toBe(0)
    expect(agg.criticalFailure).toBe(true)
  })

  it('accumulates regression detection across the pipeline', async () => {
    const defs = [makeDef({ id: 'e1', weight: 1 }), makeDef({ id: 'e2', weight: 1 })]
    const results: EvalResult[] = [
      makeResult({ evalId: 'e1', score: 1.0, passed: true, regressionDetected: false }),
      makeResult({ evalId: 'e2', score: 0.9, passed: true, regressionDetected: true }),
    ]

    const agg = computeAggregatedScore('run-reg', results, defs)
    expect(agg.regressionDetected).toBe(true)
  })
})

// ─── EvalRetention integration (timer management) ─────────────────────────────

describe('EvalRetention timer management', () => {
  beforeEach(() => {
    jest.useFakeTimers()
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('does not call cleanup before the 30-second startup delay', () => {
    const { EvalRetention } = require('../../main/eval-retention')
    const mockDb = {
      getSetting: jest.fn().mockReturnValue(90),
      deleteOldRuns: jest.fn().mockReturnValue(0),
      getDbSizeBytes: jest.fn().mockReturnValue(0),
      vacuum: jest.fn(),
    }

    const retention = new EvalRetention(mockDb)
    retention.start()

    // Advance 29 seconds — cleanup should NOT have run yet
    jest.advanceTimersByTime(29_000)
    expect(mockDb.deleteOldRuns).not.toHaveBeenCalled()
  })

  it('calls cleanup after the 30-second startup delay', async () => {
    const { EvalRetention } = require('../../main/eval-retention')
    const mockDb = {
      getSetting: jest.fn().mockReturnValue(90),
      deleteOldRuns: jest.fn().mockReturnValue(0),
      getDbSizeBytes: jest.fn().mockReturnValue(0),
      vacuum: jest.fn(),
    }

    const retention = new EvalRetention(mockDb)
    retention.start()

    jest.advanceTimersByTime(30_500)
    // Flush async microtasks
    await Promise.resolve()

    expect(mockDb.deleteOldRuns).toHaveBeenCalledWith(90)
  })

  it('stops cleanly without throwing when stop() is called', () => {
    const { EvalRetention } = require('../../main/eval-retention')
    const mockDb = {
      getSetting: jest.fn().mockReturnValue(90),
      deleteOldRuns: jest.fn().mockReturnValue(0),
      getDbSizeBytes: jest.fn().mockReturnValue(0),
      vacuum: jest.fn(),
    }

    const retention = new EvalRetention(mockDb)
    retention.start()

    expect(() => retention.stop()).not.toThrow()
  })
})
