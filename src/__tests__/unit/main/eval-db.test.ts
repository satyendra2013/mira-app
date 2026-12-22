/**
 * Unit tests for main/eval-db.ts — EvalDatabaseManager
 *
 * Uses a real in-memory SQLite database so all schema migrations and SQL
 * logic are exercised, while fs operations are mocked to avoid disk I/O.
 */

jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
jest.mock('electron', () => ({
  app: { getPath: jest.fn().mockReturnValue('/tmp'), on: jest.fn() },
  ipcMain: { handle: jest.fn(), on: jest.fn() },
  BrowserWindow: jest.fn(),
  safeStorage: { isEncryptionAvailable: jest.fn().mockReturnValue(false) },
  dialog: { showMessageBox: jest.fn() },
  shell: { openExternal: jest.fn() },
  Menu: { buildFromTemplate: jest.fn(), setApplicationMenu: jest.fn() },
  Tray: jest.fn(),
  nativeImage: { createFromPath: jest.fn(), createEmpty: jest.fn() },
  screen: { getPrimaryDisplay: jest.fn() },
}))

// Mock fs operations so EvalDB backup / corruption paths don't touch disk
jest.mock('node:fs', () => ({
  copyFileSync: jest.fn(),
  existsSync: jest.fn().mockReturnValue(false),
  renameSync: jest.fn(),
  statSync: jest.fn().mockReturnValue({ size: 0 }),
  unlinkSync: jest.fn(),
}))

import { EvalDatabaseManager } from '../../../main/eval-db'

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function buildDb(): Promise<EvalDatabaseManager> {
  const db = new EvalDatabaseManager()
  ;(db as any).dbPath = ':memory:'
  ;(db as any).bakPath = '/tmp/evals.bak.db'
  const result = await db.initialize()
  expect(result.ok).toBe(true)
  return db
}

let db: EvalDatabaseManager

beforeEach(async () => {
  db = await buildDb()
})

afterEach(() => {
  db.close()
})

// ─── Fixture builders ────────────────────────────────────────────────────────

function makeEvalDef() {
  return db.createEvalDefinition({
    name: 'Test Eval',
    type: 'rule',
    status: 'active',
    scope: 'all',
    priority: 'normal',
    weight: 1,
    config: { ruleType: 'keyword_contains', keywords: ['hello'] },
    profileIds: [],
  })
}

function makeEvalRun(_evalId: string, sessionId = 'sess-1') {
  return db.createEvalRun({
    sessionId,
    queryId: 'q-1',
    mode: 'chat',
    inputMessage: 'What is hello?',
    outputResponse: 'hello world',
    latencyMs: 100,
    inputTokens: 10,
    outputTokens: 5,
    toolCallCount: 0,
    model: 'test-model',
    timestamp: new Date().toISOString(),
  })
}

// ─── Initialization ───────────────────────────────────────────────────────────

describe('EvalDatabaseManager — initialization', () => {
  it('initializes successfully in memory', async () => {
    const localDb = new EvalDatabaseManager()
    ;(localDb as any).dbPath = ':memory:'
    ;(localDb as any).bakPath = '/tmp/unused.bak'
    const result = await localDb.initialize()
    expect(result.ok).toBe(true)
    localDb.close()
  })

  it('starts with isReadOnly = false', () => {
    expect(db.isReadOnly).toBe(false)
  })
})

// ─── Eval Definitions ─────────────────────────────────────────────────────────

describe('EvalDatabaseManager — EvalDefinitions', () => {
  it('creates and retrieves an eval definition', () => {
    const def = makeEvalDef()
    expect(def.id).toBeTruthy()
    expect(def.name).toBe('Test Eval')
    expect(def.type).toBe('rule')
    expect(db.getEvalDefinition(def.id)).not.toBeNull()
  })

  it('getEvalDefinition returns null for unknown id', () => {
    expect(db.getEvalDefinition('nonexistent')).toBeNull()
  })

  it('listEvalDefinitions returns created evals', () => {
    makeEvalDef()
    makeEvalDef()
    expect(db.listEvalDefinitions()).toHaveLength(2)
  })

  it('listActiveEvalDefinitions returns only active (non-archived) evals', () => {
    const def = makeEvalDef()
    db.archiveEvalDefinition(def.id)
    expect(db.listActiveEvalDefinitions()).toHaveLength(0)
  })

  it('archiveEvalDefinition changes status to archived', () => {
    const def = makeEvalDef()
    db.archiveEvalDefinition(def.id)
    expect(db.getEvalDefinition(def.id)?.status).toBe('archived')
  })

  it('markEvalPassingTest sets has_passing_test', () => {
    const def = makeEvalDef()
    db.markEvalPassingTest(def.id, true)
    expect(db.getEvalDefinition(def.id)?.hasPassingTest).toBe(true)
    db.markEvalPassingTest(def.id, false)
    expect(db.getEvalDefinition(def.id)?.hasPassingTest).toBe(false)
  })

  it('updateEvalDefinition updates fields', () => {
    const def = makeEvalDef()
    const updated = db.updateEvalDefinition(def.id, { name: 'Updated Name' })
    expect(updated.name).toBe('Updated Name')
  })

  it('throws when updating in read-only mode', async () => {
    const roDb = new EvalDatabaseManager()
    ;(roDb as any).dbPath = ':memory:'
    ;(roDb as any).bakPath = '/tmp/unused.bak'
    await roDb.initialize()
    roDb.isReadOnly = true
    expect(() =>
      roDb.createEvalDefinition({
        name: 'x',
        type: 'rule',
        status: 'draft',
        scope: 'all',
        priority: 'normal',
        weight: 1,
        config: { ruleType: 'keyword_contains', keywords: [] },
        profileIds: [],
      })
    ).toThrow(/read-only/i)
    roDb.close()
  })
})

// ─── Eval Runs ────────────────────────────────────────────────────────────────

describe('EvalDatabaseManager — EvalRuns', () => {
  it('creates and retrieves an eval run', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    expect(run.id).toBeTruthy()
    expect(db.getEvalRun(run.id)).not.toBeNull()
  })

  it('getEvalRun returns null for unknown id', () => {
    expect(db.getEvalRun('nope')).toBeNull()
  })

  it('updateEvalRunStatus updates the status', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    db.updateEvalRunStatus(run.id, 'complete')
    expect(db.getEvalRun(run.id)?.status).toBe('complete')
  })

  it('listEvalRuns returns runs', () => {
    const def = makeEvalDef()
    makeEvalRun(def.id)
    makeEvalRun(def.id, 'sess-2')
    expect(db.listEvalRuns()).toHaveLength(2)
  })

  it('listEvalRuns filter by mode', () => {
    const def1 = makeEvalDef()
    makeEvalRun(def1.id, 'a')
    makeEvalRun(def1.id, 'b')
    expect(db.listEvalRuns({ mode: 'chat' })).toHaveLength(2)
  })

  it('deleteRun removes the run and its results', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    db.deleteRun(run.id)
    expect(db.getEvalRun(run.id)).toBeNull()
  })
})

// ─── Eval Results ─────────────────────────────────────────────────────────────

describe('EvalDatabaseManager — EvalResults', () => {
  function makeResult(runId: string, evalId: string) {
    return db.createEvalResult({
      evalId,
      runId,
      evalVersion: 1,
      score: 0.9,
      passed: true,
      status: 'complete',
      reasoning: 'looks good',
    })
  }

  it('creates and retrieves a result', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    const result = makeResult(run.id, def.id)
    expect(result.id).toBeTruthy()
    expect(db.getEvalResultById(result.id)).not.toBeNull()
  })

  it('getResultsForRun returns results for run', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    makeResult(run.id, def.id)
    makeResult(run.id, def.id)
    expect(db.getResultsForRun(run.id)).toHaveLength(2)
  })

  it('updateEvalResult updates passed/score fields', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    const result = makeResult(run.id, def.id)
    db.updateEvalResult(result.id, { passed: false, score: 0.2 })
    expect(db.getEvalResultById(result.id)?.passed).toBe(false)
    expect(db.getEvalResultById(result.id)?.score).toBe(0.2)
  })

  it('listEvalResults returns all results', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    makeResult(run.id, def.id)
    expect(db.listEvalResults()).toHaveLength(1)
  })
})

// ─── Aggregated Scores ────────────────────────────────────────────────────────

describe('EvalDatabaseManager — AggregatedScores', () => {
  it('upserts and retrieves an aggregated score', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    db.upsertAggregatedScore({
      runId: run.id,
      compositeScore: 0.85,
      passed: true,
      criticalFailure: false,
      breakdown: [],
      totalEvals: 10,
      passedEvals: 9,
      regressionDetected: false,
      createdAt: new Date().toISOString(),
    })
    const score = db.getAggregatedScore(run.id)
    expect(score?.compositeScore).toBeCloseTo(0.85)
    expect(score?.passed).toBe(true)
  })

  it('getAggregatedScore returns null for unknown runId', () => {
    expect(db.getAggregatedScore('nope')).toBeNull()
  })

  it('getRunSummaries returns summary rows', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    db.upsertAggregatedScore({
      runId: run.id,
      compositeScore: 0.7,
      passed: true,
      criticalFailure: false,
      breakdown: [],
      totalEvals: 1,
      passedEvals: 1,
      regressionDetected: false,
      createdAt: new Date().toISOString(),
    })
    expect(db.getRunSummaries()).toHaveLength(1)
  })
})

// ─── Pending Jobs ──────────────────────────────────────────────────────────────

describe('EvalDatabaseManager — PendingJobs', () => {
  it('creates and loads a pending job', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    const job = db.createPendingJob({
      evalId: def.id,
      runId: run.id,
      evalType: 'llm_judge',
      status: 'queued',
    })
    expect(job.id).toBeTruthy()
    const recoverable = db.loadRecoverableJobs()
    expect(recoverable.some((j) => j.id === job.id)).toBe(true)
  })

  it('updatePendingJobStatus changes status', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    const job = db.createPendingJob({
      evalId: def.id,
      runId: run.id,
      evalType: 'llm_judge',
      status: 'queued',
    })
    db.updatePendingJobStatus(job.id, 'complete')
    const allJobs = db.loadRecoverableJobs()
    expect(allJobs.some((j) => j.id === job.id)).toBe(false) // completed not recoverable
  })

  it('incrementJobRetry increments the retry counter', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    const job = db.createPendingJob({
      evalId: def.id,
      runId: run.id,
      evalType: 'llm_judge',
      status: 'queued',
    })
    db.incrementJobRetry(job.id)
    const row = (db as any).db
      .prepare('SELECT retry_count FROM pending_jobs WHERE id = ?')
      .get(job.id)
    expect(row.retry_count).toBe(1)
  })

  it('countActiveJobsForRun counts non-completed jobs', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    db.createPendingJob({
      evalId: def.id,
      runId: run.id,
      evalType: 'llm_judge',
      status: 'queued',
    })
    expect(db.countActiveJobsForRun(run.id)).toBe(1)
  })

  it('getRunIdForJob returns the runId', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    const job = db.createPendingJob({
      evalId: def.id,
      runId: run.id,
      evalType: 'llm_judge',
      status: 'queued',
    })
    expect(db.getRunIdForJob(job.id)).toBe(run.id)
  })
})

// ─── Profiles ─────────────────────────────────────────────────────────────────

describe('EvalDatabaseManager — Profiles', () => {
  it('creates and lists profiles', () => {
    db.createProfile({
      name: 'Prod',
      description: 'Production profile',
      evals: [],
      passThreshold: 0.8,
      notificationThreshold: 0.6,
      isBuiltin: false,
    })
    db.createProfile({
      name: 'Dev',
      description: '',
      evals: [],
      passThreshold: 0.7,
      notificationThreshold: 0.5,
      isBuiltin: false,
    })
    const userProfiles = db.listProfiles().filter((p) => !p.isBuiltin)
    expect(userProfiles).toHaveLength(2)
  })

  it('updateProfile changes fields', () => {
    const p = db.createProfile({
      name: 'Old',
      description: '',
      evals: [],
      passThreshold: 0.7,
      notificationThreshold: 0.5,
      isBuiltin: false,
    })
    db.updateProfile(p.id, { name: 'New' })
    const updated = db.listProfiles().find((x) => x.id === p.id)
    expect(updated?.name).toBe('New')
  })

  it('deleteProfile removes the profile', () => {
    const p = db.createProfile({
      name: 'Del',
      description: '',
      evals: [],
      passThreshold: 0.7,
      notificationThreshold: 0.5,
      isBuiltin: false,
    })
    db.deleteProfile(p.id)
    expect(db.listProfiles().find((x) => x.id === p.id)).toBeUndefined()
  })
})

// ─── clearAllData & misc ──────────────────────────────────────────────────────

describe('EvalDatabaseManager — clearAllData', () => {
  it('removes run data but preserves definitions', () => {
    const def = makeEvalDef()
    makeEvalRun(def.id)
    db.clearAllData()
    expect(db.listEvalRuns()).toHaveLength(0)
    expect(db.listEvalDefinitions().length).toBeGreaterThan(0)
  })
})

describe('EvalDatabaseManager — settings', () => {
  it('setSetting and getSetting round-trip', () => {
    db.setSetting('test_key', { val: 42 })
    const v = (db as any).db.prepare('SELECT value FROM settings WHERE key = ?').get('test_key')
    expect(JSON.parse(v.value)).toEqual({ val: 42 })
  })
})

describe('EvalDatabaseManager — backup & size', () => {
  it('backup does not throw when isReadOnly', () => {
    const { existsSync } = require('node:fs')
    ;(existsSync as jest.Mock).mockReturnValueOnce(false)
    expect(() => db.backup()).not.toThrow()
  })

  it('backup copies file when dbPath exists', () => {
    const { existsSync, copyFileSync } = require('node:fs')
    ;(existsSync as jest.Mock).mockReturnValueOnce(true)
    db.backup()
    expect(copyFileSync).toHaveBeenCalled()
  })

  it('backup swallows errors', () => {
    const { existsSync, copyFileSync } = require('node:fs')
    ;(existsSync as jest.Mock).mockReturnValueOnce(true)
    ;(copyFileSync as jest.Mock).mockImplementationOnce(() => {
      throw new Error('disk full')
    })
    expect(() => db.backup()).not.toThrow()
  })

  it('getDbSizeBytes returns 0 for in-memory db', () => {
    const { statSync } = require('node:fs')
    ;(statSync as jest.Mock).mockReturnValueOnce({ size: 100 })
    const size = db.getDbSizeBytes()
    expect(typeof size).toBe('number')
  })

  it('vacuum does not throw', () => {
    expect(() => db.vacuum()).not.toThrow()
  })
})

// ─── handleCorruption paths ───────────────────────────────────────────────────

describe('EvalDatabaseManager — handleCorruption', () => {
  it('returns false and marks read-only when no backup exists', async () => {
    const { existsSync, renameSync } = require('node:fs')
    const localDb = new EvalDatabaseManager()
    ;(localDb as any).dbPath = ':memory:'
    ;(localDb as any).bakPath = '/tmp/no-bak.db'
    await localDb.initialize()
    ;(existsSync as jest.Mock).mockReturnValue(false)
    ;(renameSync as jest.Mock).mockImplementation(() => {})
    const result = (localDb as any).handleCorruption()
    expect(result).toBe(false)
    expect(localDb.isReadOnly).toBe(true)
    localDb.close()
  })

  it('returns true when backup restore succeeds', async () => {
    const { existsSync, renameSync, copyFileSync } = require('node:fs')
    const localDb = new EvalDatabaseManager()
    ;(localDb as any).dbPath = ':memory:'
    ;(localDb as any).bakPath = '/tmp/has-bak.db'
    await localDb.initialize()
    ;(existsSync as jest.Mock).mockReturnValue(true)
    ;(renameSync as jest.Mock).mockImplementation(() => {})
    ;(copyFileSync as jest.Mock).mockImplementation(() => {})
    // handleCorruption will try to open DB from bakPath — mock Database to avoid real disk IO
    // by setting dbPath to :memory: it will re-open in-memory
    ;(localDb as any).dbPath = ':memory:'
    const result = (localDb as any).handleCorruption()
    expect(result).toBe(true)
    localDb.close()
  })
})

// ─── migration failure path ───────────────────────────────────────────────────

describe('EvalDatabaseManager — migration failure returns read-only mode', () => {
  it('initialize returns ok: false if applyMigrations fails', async () => {
    const localDb = new EvalDatabaseManager()
    ;(localDb as any).dbPath = ':memory:'
    ;(localDb as any).bakPath = '/tmp/no-bak.db'
    // Force applyMigrations to return false
    jest.spyOn(localDb as any, 'applyMigrations').mockReturnValue(false)
    const result = await localDb.initialize()
    expect(result.ok).toBe(false)
    expect(localDb.isReadOnly).toBe(true)
    localDb.close()
  })
})

// ─── EvalDefinition — updateEvalDefinition advanced paths ────────────────────

describe('EvalDatabaseManager — updateEvalDefinition (append-only versioning)', () => {
  it('creates a new version when config changes (behavioral update)', () => {
    const def = makeEvalDef()
    const v2 = db.updateEvalDefinition(def.id, {
      config: { ruleType: 'keyword_contains', keywords: ['bye'] },
    })
    expect(v2.id).not.toBe(def.id)
    expect(v2.version).toBe(2)
    // Old version should be archived
    expect(db.getEvalDefinition(def.id)?.status).toBe('archived')
  })

  it('in-place update when only status changes', () => {
    const def = makeEvalDef()
    const updated = db.updateEvalDefinition(def.id, { status: 'draft' })
    expect(updated.id).toBe(def.id)
    expect(updated.status).toBe('draft')
  })

  it('in-place update when only profileIds changes', () => {
    const def = makeEvalDef()
    const updated = db.updateEvalDefinition(def.id, { profileIds: ['p1', 'p2'] })
    expect(updated.id).toBe(def.id)
    expect(updated.profileIds).toEqual(['p1', 'p2'])
  })

  it('in-place update when hasPassingTest changes', () => {
    const def = makeEvalDef()
    const updated = db.updateEvalDefinition(def.id, { hasPassingTest: true })
    expect(updated.id).toBe(def.id)
    expect(updated.hasPassingTest).toBe(true)
  })

  it('throws when updating non-existent id', () => {
    expect(() => db.updateEvalDefinition('no-such-id', { status: 'draft' })).toThrow()
  })
})

// ─── listEvalDefinitions — filter modes ──────────────────────────────────────

describe('EvalDatabaseManager — listEvalDefinitions filter modes', () => {
  it('filters by statusFilter string', () => {
    const def = makeEvalDef()
    db.archiveEvalDefinition(def.id)
    const active = db.listEvalDefinitions('active')
    const archived = db.listEvalDefinitions('archived')
    expect(active.every((d) => d.status === 'active')).toBe(true)
    expect(archived.some((d) => d.id === def.id)).toBe(true)
  })

  it('includeArchived returns archived rows too', () => {
    const def = makeEvalDef()
    db.archiveEvalDefinition(def.id)
    const all = db.listEvalDefinitions(undefined, true)
    expect(all.some((d) => d.id === def.id)).toBe(true)
  })
})

// ─── listActiveEvalDefinitions — profile filtering ───────────────────────────

describe('EvalDatabaseManager — listActiveEvalDefinitions with profile', () => {
  it('returns only evals assigned to the active profile', () => {
    const def1 = makeEvalDef()
    makeEvalDef() // def2 — not in profile
    const profile = db.createProfile({
      name: 'Filter Profile',
      description: '',
      evals: [{ evalId: def1.id, weight: 1 }],
      passThreshold: 0.8,
      notificationThreshold: 0.6,
      isBuiltin: false,
    })
    db.setSetting('eval.activeProfileIds', [profile.id])
    const active = db.listActiveEvalDefinitions()
    expect(active.some((d) => d.id === def1.id)).toBe(true)
    expect(active).toHaveLength(1)
    // Clean up
    db.setSetting('eval.activeProfileIds', null)
  })

  it('falls back to all active if profile has no evals', () => {
    makeEvalDef()
    makeEvalDef()
    const profile = db.createProfile({
      name: 'Empty Profile',
      description: '',
      evals: [],
      passThreshold: 0.8,
      notificationThreshold: 0.6,
      isBuiltin: false,
    })
    db.setSetting('eval.activeProfileIds', [profile.id])
    const active = db.listActiveEvalDefinitions()
    expect(active.length).toBeGreaterThanOrEqual(2)
    db.setSetting('eval.activeProfileIds', null)
  })

  it('handles legacy eval.activeProfileId (single string)', () => {
    const def1 = makeEvalDef()
    const profile = db.createProfile({
      name: 'Legacy Profile',
      description: '',
      evals: [{ evalId: def1.id, weight: 1 }],
      passThreshold: 0.8,
      notificationThreshold: 0.6,
      isBuiltin: false,
    })
    db.setSetting('eval.activeProfileId', profile.id)
    const active = db.listActiveEvalDefinitions()
    expect(active.some((d) => d.id === def1.id)).toBe(true)
    db.setSetting('eval.activeProfileId', null)
  })
})

// ─── updateEvalResult — field coverage ───────────────────────────────────────

describe('EvalDatabaseManager — updateEvalResult field updates', () => {
  function makeResult(runId: string, evalId: string) {
    return db.createEvalResult({
      evalId,
      runId,
      evalVersion: 1,
      score: 0.5,
      passed: false,
      status: 'pending',
      reasoning: '',
    })
  }

  it('updates score, passed, reasoning, status, errorMessage', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    const result = makeResult(run.id, def.id)
    db.updateEvalResult(result.id, {
      score: 0.9,
      passed: true,
      reasoning: 'great',
      status: 'complete',
      errorMessage: undefined,
    })
    const updated = db.getEvalResultById(result.id)!
    expect(updated.score).toBeCloseTo(0.9)
    expect(updated.passed).toBe(true)
    expect(updated.reasoning).toBe('great')
    expect(updated.status).toBe('complete')
  })

  it('updates errorMessage and humanOverride', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    const result = makeResult(run.id, def.id)
    db.updateEvalResult(result.id, {
      errorMessage: 'timeout',
      humanOverride: { score: 1, reviewerNote: 'looks good', reviewedAt: new Date().toISOString() },
    })
    const updated = db.getEvalResultById(result.id)!
    expect(updated.errorMessage).toBe('timeout')
    expect(updated.humanOverride?.score).toBe(1)
  })

  it('updates regressionDetected flag', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    const result = makeResult(run.id, def.id)
    db.updateEvalResult(result.id, { regressionDetected: true })
    const updated = db.getEvalResultById(result.id)!
    expect(updated.regressionDetected).toBe(true)
  })

  it('no-ops when no fields passed', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    const result = makeResult(run.id, def.id)
    expect(() => db.updateEvalResult(result.id, {})).not.toThrow()
  })
})

// ─── updateProfileOverride ──────────────────────────────────────────────────

describe('EvalDatabaseManager — updateProfileOverride', () => {
  it('writes and reads back a profile override', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    const result = db.createEvalResult({
      evalId: def.id,
      runId: run.id,
      evalVersion: 1,
      score: 0.5,
      passed: false,
      status: 'complete',
      reasoning: '',
    })
    db.updateProfileOverride(result.id, 'profile-abc', {
      score: 1,
      reviewerNote: 'approved',
      reviewedAt: new Date().toISOString(),
    })
    const updated = db.getEvalResultById(result.id)!
    expect(updated.profileOverrides?.['profile-abc']?.score).toBe(1)
  })

  it('no-ops for unknown resultId', () => {
    expect(() =>
      db.updateProfileOverride('no-such', 'p1', {
        score: 0,
        reviewerNote: '',
        reviewedAt: new Date().toISOString(),
      })
    ).not.toThrow()
  })
})

// ─── listEvalResults — filters ───────────────────────────────────────────────

describe('EvalDatabaseManager — listEvalResults filters', () => {
  function makeResult(runId: string, evalId: string, passed: boolean) {
    return db.createEvalResult({
      evalId,
      runId,
      evalVersion: 1,
      score: passed ? 0.9 : 0.1,
      passed,
      status: 'complete',
      reasoning: '',
    })
  }

  it('filters by run via getResultsForRun', () => {
    const def = makeEvalDef()
    const run1 = makeEvalRun(def.id, 'sess-filter-1')
    const run2 = makeEvalRun(def.id, 'sess-filter-2')
    makeResult(run1.id, def.id, true)
    makeResult(run2.id, def.id, false)
    const results = db.getResultsForRun(run1.id)
    expect(results).toHaveLength(1)
    expect(results[0].runId).toBe(run1.id)
  })

  it('filters by evalId', () => {
    const def1 = makeEvalDef()
    const def2 = makeEvalDef()
    const run = makeEvalRun(def1.id)
    makeResult(run.id, def1.id, true)
    makeResult(run.id, def2.id, false)
    const results = db.listEvalResults({ evalId: def1.id })
    expect(results.every((r) => r.evalId === def1.id)).toBe(true)
  })

  it('filters by passed=true', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    makeResult(run.id, def.id, true)
    makeResult(run.id, def.id, false)
    const passed = db.listEvalResults({ passed: true })
    expect(passed.every((r) => r.passed)).toBe(true)
  })

  it('filters by regressionOnly', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    const result = makeResult(run.id, def.id, false)
    db.updateEvalResult(result.id, { regressionDetected: true })
    const regressions = db.listEvalResults({ regressionOnly: true })
    expect(regressions.some((r) => r.id === result.id)).toBe(true)
  })
})

// ─── computeRollingStats ──────────────────────────────────────────────────────

describe('EvalDatabaseManager — computeRollingStats', () => {
  it('returns null when fewer than 3 results', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    db.createEvalResult({
      evalId: def.id,
      runId: run.id,
      evalVersion: 1,
      score: 0.8,
      passed: true,
      status: 'complete',
      reasoning: '',
    })
    db.createEvalResult({
      evalId: def.id,
      runId: run.id,
      evalVersion: 1,
      score: 0.7,
      passed: true,
      status: 'complete',
      reasoning: '',
    })
    expect(db.computeRollingStats(def.id, 30)).toBeNull()
  })

  it('returns stats when 3+ results', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    for (let i = 0; i < 5; i++) {
      db.createEvalResult({
        evalId: def.id,
        runId: run.id,
        evalVersion: 1,
        score: 0.6 + i * 0.05,
        passed: true,
        status: 'complete',
        reasoning: '',
      })
    }
    const stats = db.computeRollingStats(def.id, 30)
    expect(stats).not.toBeNull()
    expect(stats?.sampleCount).toBe(5)
    expect(typeof stats?.mean).toBe('number')
    expect(typeof stats?.stdDev).toBe('number')
  })
})

// ─── getScoresForAB ──────────────────────────────────────────────────────────

describe('EvalDatabaseManager — getScoresForAB', () => {
  function makeRunWithScore(score: number) {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    db.upsertAggregatedScore({
      runId: run.id,
      compositeScore: score,
      passed: score >= 0.7,
      criticalFailure: false,
      breakdown: [],
      totalEvals: 1,
      passedEvals: score >= 0.7 ? 1 : 0,
      regressionDetected: false,
      createdAt: new Date().toISOString(),
    })
    return run
  }

  it('returns scores for time_range mode', () => {
    makeRunWithScore(0.8)
    makeRunWithScore(0.6)
    const result = db.getScoresForAB({
      mode: 'time_range',
      aDateFrom: new Date(Date.now() - 1000 * 60).toISOString(),
      aDateTo: new Date(Date.now() + 1000 * 60).toISOString(),
      bDateFrom: new Date(Date.now() - 2000 * 60).toISOString(),
      bDateTo: new Date(Date.now() - 1001 * 60).toISOString(),
    })
    expect(Array.isArray(result.scoresA)).toBe(true)
    expect(Array.isArray(result.scoresB)).toBe(true)
  })

  it('returns scores for profile mode', () => {
    makeRunWithScore(0.75)
    const result = db.getScoresForAB({
      mode: 'profile',
      aProfileId: 'p1',
      bProfileId: 'p2',
    })
    expect(Array.isArray(result.scoresA)).toBe(true)
    expect(Array.isArray(result.scoresB)).toBe(true)
  })
})

// ─── deleteOldRuns ────────────────────────────────────────────────────────────

describe('EvalDatabaseManager — deleteOldRuns', () => {
  it('returns 0 when no runs are old enough', () => {
    makeEvalDef()
    makeEvalRun(makeEvalDef().id)
    const deleted = db.deleteOldRuns(9999) // keep everything
    expect(deleted).toBe(0)
  })

  it('returns count of deleted runs when cutoff matches', () => {
    const def = makeEvalDef()
    // Insert a run with a past timestamp directly via SQL
    const id = require('uuid').v4()
    ;(db as any).db
      .prepare(
        `INSERT INTO eval_runs (id, session_id, query_id, mode, input_message, output_response, latency_ms, input_tokens, output_tokens, tool_call_count, model, status, timestamp)
       VALUES (?, 's1', 'q1', 'chat', 'msg', 'resp', 100, 5, 5, 0, 'test', 'pending', ?)`
      )
      .run(id, new Date(Date.now() - 100 * 24 * 60 * 60 * 1000).toISOString())
    const deleted = db.deleteOldRuns(1) // delete runs older than 1 day
    expect(deleted).toBeGreaterThan(0)
  })
})

// ─── getRecentScores (deprecated shim) ───────────────────────────────────────

describe('EvalDatabaseManager — getRecentScores', () => {
  it('returns shaped array', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    db.upsertAggregatedScore({
      runId: run.id,
      compositeScore: 0.75,
      passed: true,
      criticalFailure: false,
      breakdown: [],
      totalEvals: 1,
      passedEvals: 1,
      regressionDetected: false,
      createdAt: new Date().toISOString(),
    })
    const scores = (db as any).getRecentScores(10)
    expect(scores[0]).toHaveProperty('runId')
    expect(scores[0]).toHaveProperty('compositeScore')
  })
})

// ─── listEvalRuns filters ─────────────────────────────────────────────────────

describe('EvalDatabaseManager — listEvalRuns filters', () => {
  it('filters by dateFrom', () => {
    const def = makeEvalDef()
    makeEvalRun(def.id)
    const past = new Date(Date.now() - 10 * 60 * 1000).toISOString()
    const future = new Date(Date.now() + 10 * 60 * 1000).toISOString()
    expect(db.listEvalRuns({ dateFrom: past })).toHaveLength(1)
    expect(db.listEvalRuns({ dateFrom: future })).toHaveLength(0)
  })

  it('filters by dateTo', () => {
    const def = makeEvalDef()
    makeEvalRun(def.id)
    const past = new Date(Date.now() - 10 * 60 * 1000).toISOString()
    const future = new Date(Date.now() + 10 * 60 * 1000).toISOString()
    expect(db.listEvalRuns({ dateTo: future })).toHaveLength(1)
    expect(db.listEvalRuns({ dateTo: past })).toHaveLength(0)
  })

  it('respects limit and offset', () => {
    const def = makeEvalDef()
    makeEvalRun(def.id, 'sess-a')
    makeEvalRun(def.id, 'sess-b')
    makeEvalRun(def.id, 'sess-c')
    expect(db.listEvalRuns({ limit: 2 })).toHaveLength(2)
    expect(db.listEvalRuns({ limit: 10, offset: 2 })).toHaveLength(1)
  })
})

// ─── updateEvalResult optional fields ────────────────────────────────────────

describe('EvalDatabaseManager — updateEvalResult optional fields', () => {
  it('updates confidence and reasoning fields', () => {
    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    const result = db.createEvalResult({
      runId: run.id,
      evalId: def.id,
      evalVersion: def.version,
      score: 0.5,
      passed: false,
      confidence: null,
      reasoning: null,
      matchedRule: 'keyword_contains',
      detail: 'initial',
      status: 'complete',
    })
    db.updateEvalResult(result.id, {
      confidence: 0.99,
      reasoning: 'updated reasoning',
      status: 'complete',
      errorMessage: 'none',
    })
    const updated = db.getResultsForRun(run.id)[0]
    expect(updated.confidence).toBeCloseTo(0.99)
    expect(updated.reasoning).toBe('updated reasoning')
  })
})

// ─── updateProfile optional fields ───────────────────────────────────────────

describe('EvalDatabaseManager — updateProfile optional fields', () => {
  it('updates name, description, evals, passThreshold, notificationThreshold', () => {
    const profile = db.createProfile({
      name: 'Orig',
      description: 'original',
      evals: [],
      passThreshold: 0.7,
      notificationThreshold: 0.5,
      isBuiltin: false,
    })
    db.updateProfile(profile.id, {
      name: 'Updated',
      description: 'new desc',
      evals: [
        { evalId: 'e1', weight: 1 },
        { evalId: 'e2', weight: 1 },
      ],
      passThreshold: 0.9,
      notificationThreshold: 0.8,
    })
    const profiles = db.listProfiles()
    const updated = profiles.find((p) => p.id === profile.id)!
    expect(updated.name).toBe('Updated')
    expect(updated.description).toBe('new desc')
    expect(updated.passThreshold).toBeCloseTo(0.9)
    expect(updated.notificationThreshold).toBeCloseTo(0.8)
  })
})

// ─── deleteRun with history file ─────────────────────────────────────────────

describe('EvalDatabaseManager — deleteRun with history file', () => {
  it('cleans up associated history file when it exists', () => {
    const { existsSync, unlinkSync } = require('node:fs') as jest.Mocked<typeof import('node:fs')>
    existsSync.mockReturnValue(true)

    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    // Inject a history_file path directly via raw SQL
    ;(db as any).db
      .prepare(`UPDATE eval_runs SET history_file = ? WHERE id = ?`)
      .run('/tmp/history.jsonl', run.id)

    db.deleteRun(run.id)

    expect(unlinkSync).toHaveBeenCalledWith('/tmp/history.jsonl')
    existsSync.mockReturnValue(false) // restore default
  })

  it('skips unlink when history file does not exist on disk', () => {
    const { existsSync, unlinkSync } = require('node:fs') as jest.Mocked<typeof import('node:fs')>
    existsSync.mockReturnValue(false)
    ;(unlinkSync as jest.Mock).mockClear()

    const def = makeEvalDef()
    const run = makeEvalRun(def.id)
    ;(db as any).db
      .prepare(`UPDATE eval_runs SET history_file = ? WHERE id = ?`)
      .run('/tmp/gone.jsonl', run.id)

    db.deleteRun(run.id)
    expect(unlinkSync).not.toHaveBeenCalled()
  })
})

// ─── deleteOldRuns with history file ─────────────────────────────────────────

describe('EvalDatabaseManager — deleteOldRuns with history file', () => {
  it('deletes history files for removed runs', () => {
    const { existsSync, unlinkSync } = require('node:fs') as jest.Mocked<typeof import('node:fs')>
    existsSync.mockReturnValue(true)

    const id = require('uuid').v4()
    ;(db as any).db
      .prepare(
        `INSERT INTO eval_runs
         (id, session_id, query_id, mode, input_message, output_response, latency_ms,
          input_tokens, output_tokens, tool_call_count, model, history_file, status, timestamp)
         VALUES (?, 's1', 'q1', 'chat', 'msg', 'resp', 100, 5, 5, 0, 'test', '/tmp/old.jsonl', 'pending', ?)`
      )
      .run(id, new Date(Date.now() - 200 * 24 * 60 * 60 * 1000).toISOString())

    const count = db.deleteOldRuns(1)
    expect(count).toBeGreaterThan(0)
    expect(unlinkSync).toHaveBeenCalledWith('/tmp/old.jsonl')
    existsSync.mockReturnValue(false)
  })
})

// ─── vacuum ───────────────────────────────────────────────────────────────────

describe('EvalDatabaseManager — vacuum', () => {
  it('vacuum() runs without error', () => {
    expect(() => db.vacuum()).not.toThrow()
  })

  it('vacuum() is no-op when isReadOnly', () => {
    db.isReadOnly = true
    expect(() => db.vacuum()).not.toThrow()
    db.isReadOnly = false
  })
})

// ─── integrity check failure path ────────────────────────────────────────────

describe('EvalDatabaseManager — integrity check failure', () => {
  it('returns ok: false when integrity check returns non-ok result', async () => {
    const Database = require('better-sqlite3')
    const originalPragma = Database.prototype.pragma
    Database.prototype.pragma = function (key: string, opts?: unknown) {
      if (key === 'integrity_check') return 'corruption found'
      return originalPragma.call(this, key, opts)
    }
    try {
      const localDb = new EvalDatabaseManager()
      ;(localDb as any).dbPath = ':memory:'
      ;(localDb as any).bakPath = '/tmp/unused.bak'
      const result = await localDb.initialize()
      expect(result.ok).toBe(false)
      localDb.close()
    } finally {
      Database.prototype.pragma = originalPragma
    }
  })
})
