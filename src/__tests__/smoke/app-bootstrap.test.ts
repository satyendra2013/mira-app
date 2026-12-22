/**
 * Smoke tests — app bootstrap and critical module initialisation.
 *
 * These tests verify the app can be required and that core modules
 * can be initialised without throwing. They must complete in < 30 seconds
 * and are designed to run as a fast gate in CI before the full unit/integration suite.
 *
 * No real processes are spawned. All Electron, filesystem, and DB dependencies
 * are stubbed at the module boundary.
 */

// ─── Global stubs ─────────────────────────────────────────────────────────────
// The jest.config.json moduleNameMapper already maps `electron` → the manual mock,
// so we only need to stub modules not covered by moduleNameMapper.
jest.mock('electron-log', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
  transports: {
    file: { level: 'info', maxSize: 0, format: '', getFile: () => ({ path: '/tmp/test.log' }) },
    console: { level: 'warn', format: '' },
  },
  hooks: { push: jest.fn() },
}))
jest.mock('better-sqlite3', () => {
  const mockDb = {
    pragma: jest.fn(),
    prepare: jest.fn(() => ({ run: jest.fn(), get: jest.fn(), all: jest.fn() })),
    exec: jest.fn(),
    close: jest.fn(),
    transaction: jest.fn((fn: (...args: unknown[]) => unknown) => fn),
  }
  return jest.fn(() => mockDb)
})
jest.mock('node:fs', () => ({
  existsSync: jest.fn().mockReturnValue(false),
  writeFileSync: jest.fn(),
  readFileSync: jest.fn().mockReturnValue('{}'),
  mkdirSync: jest.fn(),
  rmSync: jest.fn(),
  copyFileSync: jest.fn(),
  renameSync: jest.fn(),
  statSync: jest.fn().mockReturnValue({ size: 0 }),
  unlinkSync: jest.fn(),
}))
jest.mock('fs', () => ({
  existsSync: jest.fn().mockReturnValue(false),
  writeFileSync: jest.fn(),
  readFileSync: jest.fn().mockReturnValue('{}'),
}))

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('Smoke: shared constants module', () => {
  it('loads without throwing', () => {
    expect(() => require('../../shared/constants')).not.toThrow()
  })

  it('exports APP_NAME', () => {
    const { APP_NAME } = require('../../shared/constants')
    expect(typeof APP_NAME).toBe('string')
    expect(APP_NAME.length).toBeGreaterThan(0)
  })

  it('exports a non-empty IPC map', () => {
    const { IPC } = require('../../shared/constants')
    expect(Object.keys(IPC).length).toBeGreaterThan(0)
  })
})

describe('Smoke: shared types module', () => {
  it('can be imported without throwing', () => {
    expect(() => require('../../shared/types')).not.toThrow()
  })
})

describe('Smoke: eval-types module', () => {
  it('can be imported without throwing', () => {
    expect(() => require('../../shared/eval-types')).not.toThrow()
  })
})

describe('Smoke: stats module', () => {
  it('loads and all four functions are callable', () => {
    const stats = require('../../shared/stats')

    expect(typeof stats.mean).toBe('function')
    expect(typeof stats.stdDev).toBe('function')
    expect(typeof stats.median).toBe('function')
    expect(typeof stats.mannWhitneyU).toBe('function')
    expect(typeof stats.cohensD).toBe('function')
  })

  it('mean([]) returns 0 — confirming live module behaviour', () => {
    const { mean } = require('../../shared/stats')
    expect(mean([])).toBe(0)
  })
})

describe('Smoke: score-aggregator module', () => {
  it('loads and exports computeAggregatedScore as a function', () => {
    const { computeAggregatedScore } = require('../../main/eval-executors/score-aggregator')
    expect(typeof computeAggregatedScore).toBe('function')
  })

  it('can be invoked with empty inputs without throwing', () => {
    const { computeAggregatedScore } = require('../../main/eval-executors/score-aggregator')
    expect(() => computeAggregatedScore('smoke-run', [], [])).not.toThrow()
  })
})

describe('Smoke: rule-executor module', () => {
  it('loads and exports executeRule as a function', () => {
    const { executeRule } = require('../../main/eval-executors/rule-executor')
    expect(typeof executeRule).toBe('function')
  })

  it('can execute a basic keyword rule without throwing', async () => {
    const { executeRule } = require('../../main/eval-executors/rule-executor')
    const result = await executeRule(
      { ruleType: 'keyword_contains', keywords: ['hello'] },
      'hello world'
    )
    expect(result).toHaveProperty('passed')
  })
})

describe('Smoke: similarity-executor module', () => {
  it('loads and exports executeSimilarity as a function', () => {
    const { executeSimilarity } = require('../../main/eval-executors/similarity-executor')
    expect(typeof executeSimilarity).toBe('function')
  })

  it('returns a valid result for a simple input without throwing', () => {
    const { executeSimilarity } = require('../../main/eval-executors/similarity-executor')
    const result = executeSimilarity(
      { referenceAnswer: 'hello world', passThreshold: 0.8 },
      'hello world'
    )
    expect(result).toHaveProperty('score')
    expect(result).toHaveProperty('passed')
  })
})

describe('Smoke: metric-executor module', () => {
  it('loads and exports executeMetric as a function', () => {
    const { executeMetric } = require('../../main/eval-executors/metric-executor')
    expect(typeof executeMetric).toBe('function')
  })

  it('can evaluate a basic metric without throwing', () => {
    const { executeMetric } = require('../../main/eval-executors/metric-executor')
    const result = executeMetric(
      { field: 'latency_ms', operator: 'lt', threshold: 5000 },
      { latencyMs: 100, inputTokens: 0, outputTokens: 0, toolCallCount: 0 }
    )
    expect(result.passed).toBe(true)
  })
})

describe('Smoke: document-parser module', () => {
  beforeAll(() => {
    jest.mock('worker_threads', () => ({ Worker: jest.fn() }))
  })

  it('loads and exports buildContextString as a function', () => {
    const { buildContextString } = require('../../main/document-parser')
    expect(typeof buildContextString).toBe('function')
  })

  it('buildContextString returns empty string for no documents', () => {
    const { buildContextString } = require('../../main/document-parser')
    expect(buildContextString([])).toBe('')
  })
})

describe('Smoke: EvalCapture class instantiation', () => {
  it('can be constructed with a mock DB without throwing', () => {
    const mockDb = {
      getSetting: jest.fn().mockReturnValue(false),
      listActiveEvalDefinitions: jest.fn().mockReturnValue([]),
      createEvalRun: jest.fn(),
      createPendingJob: jest.fn(),
    }

    const { EvalCapture } = require('../../main/eval-capture')
    expect(() => new EvalCapture(mockDb)).not.toThrow()
  })
})

describe('Smoke: EvalRetention class instantiation', () => {
  it('can be constructed and started/stopped without throwing', () => {
    const mockDb = {
      getSetting: jest.fn().mockReturnValue(90),
      deleteOldRuns: jest.fn().mockReturnValue(0),
      getDbSizeBytes: jest.fn().mockReturnValue(0),
      vacuum: jest.fn(),
    }

    const { EvalRetention } = require('../../main/eval-retention')
    const retention = new EvalRetention(mockDb)

    expect(() => {
      retention.start()
      retention.stop()
    }).not.toThrow()
  })
})
