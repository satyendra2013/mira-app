/**
 * eval-ipc-handlers.ts
 * All ipcMain.handle() registrations for the eval framework.
 * Follows the same ok/err IpcResult pattern as ipc-handlers.ts.
 */

import { type IpcMain, type BrowserWindow, app } from 'electron'
import { rmSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import log from 'electron-log'

import type { EvalDatabaseManager } from './eval-db'
import type { EvalWorkerManager } from './eval-worker-manager'
import type { EvalCapture } from './eval-capture'
import type { RLMManager } from './rlm-manager'
import type { NAEManager } from './nae-manager'
import { computeLogDirSize, deleteLogFilesOlderThan } from './log-retention'
import type { IpcResult } from '../shared/types'
import { EVAL_IPC } from '../shared/constants'
import type {
  EvalDefinition,
  EvalResultsFilter,
  EvalExportOptions,
  EvalProfile,
  ABConfig,
  ABResult,
  ABStats,
  ABRecommendation,
} from '../shared/eval-types'
import { mannWhitneyU, cohensD, mean, stdDev, median } from '../shared/stats'

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data }
}
function err(error: unknown): IpcResult<never> {
  const message = error instanceof Error ? error.message : JSON.stringify(error)
  return { ok: false, error: message }
}

export function setupEvalIpcHandlers(
  ipcMain: IpcMain,
  _mainWindow: BrowserWindow,
  evalDb: EvalDatabaseManager,
  workerManager: EvalWorkerManager,
  evalCapture: EvalCapture,
  rlmManager?: RLMManager,
  naeManager?: NAEManager
): void {
  function handle<T>(
    channel: string,
    fn: (args: unknown) => Promise<IpcResult<T>> | IpcResult<T>
  ): void {
    ipcMain.handle(channel, async (_event, args) => {
      try {
        return await fn(args)
      } catch (e) {
        log.error(`Eval IPC error [${channel}]:`, e)
        return err(e)
      }
    })
  }

  // ─── Eval Definitions ───────────────────────────────────────────────────────

  handle(EVAL_IPC.EVAL_CREATE, (args) => {
    const payload = args as Omit<EvalDefinition, 'id' | 'createdAt' | 'updatedAt'>
    const def = evalDb.createEvalDefinition(payload)
    return ok(def)
  })

  handle(EVAL_IPC.EVAL_UPDATE, (args) => {
    const { id, ...rest } = args as { id: string } & Partial<EvalDefinition>
    const def = evalDb.updateEvalDefinition(id, rest)
    if (!def) return err(new Error(`Eval definition ${id} not found`))
    return ok(def)
  })

  handle(EVAL_IPC.EVAL_ARCHIVE, (args) => {
    const { id } = args as { id: string }
    evalDb.archiveEvalDefinition(id)
    return ok(null)
  })

  handle(EVAL_IPC.EVAL_LIST, (args) => {
    const { activeOnly } = (args ?? {}) as { profileId?: string; activeOnly?: boolean }
    const defs = activeOnly ? evalDb.listActiveEvalDefinitions() : evalDb.listEvalDefinitions()
    return ok(defs)
  })

  handle(EVAL_IPC.EVAL_GET, (args) => {
    const { id } = args as { id: string }
    const def = evalDb.getEvalDefinition(id)
    return ok(def ?? null)
  })

  // ─── Inline test (runs in main process, no worker) ─────────────────────────

  handle(EVAL_IPC.EVAL_TEST, async (args) => {
    const { defId, sample } = args as {
      defId: string
      sample: { input: string; expectedOutput?: string }
    }
    const def = evalDb.getEvalDefinition(defId)
    if (!def) return err(new Error(`Eval definition ${defId} not found`))
    const result = await workerManager.runTestEval(def, sample)
    return ok(result)
  })

  // ─── Results ────────────────────────────────────────────────────────────────

  handle(EVAL_IPC.RESULTS_QUERY, (args) => {
    const filter = (args ?? {}) as EvalResultsFilter
    const results = evalDb.listEvalResults(filter)
    return ok(results)
  })

  handle(EVAL_IPC.RESULTS_RUN, (args) => {
    const { runId } = args as { runId: string }
    const run = evalDb.getEvalRun(runId)
    return ok(run ?? null)
  })

  handle(EVAL_IPC.RUNS_LIST, (args) => {
    const { limit } = (args ?? {}) as { limit?: number }
    const runs = evalDb.listEvalRuns({ limit: limit ?? 50 })
    return ok(runs)
  })

  handle(EVAL_IPC.RUNS_SUMMARIES, (args) => {
    const { limit } = (args ?? {}) as { limit?: number }
    const summaries = evalDb.getRunSummaries(limit ?? 20)
    return ok(summaries)
  })

  handle(EVAL_IPC.RESULTS_EXPORT, (args) => {
    const opts = (args ?? {}) as EvalExportOptions
    const filter: EvalResultsFilter = {}
    if (opts.evalId) filter.evalId = opts.evalId
    if (opts.dateFrom) filter.dateFrom = opts.dateFrom
    if (opts.dateTo) filter.dateTo = opts.dateTo
    const results = evalDb.listEvalResults(filter)
    // If runId filter requested, apply in-memory
    const filtered = opts.runId ? results.filter((r) => r.runId === opts.runId) : results
    const header = 'id,runId,evalId,score,passed,status,createdAt\n'
    const rows = filtered
      .map(
        (r) => `${r.id},${r.runId},${r.evalId},${r.score},${r.passed},${r.status},${r.createdAt}`
      )
      .join('\n')
    return ok(header + rows)
  })

  handle(EVAL_IPC.RESULTS_HUMAN_REVIEW, (args) => {
    const { resultId, humanScore, humanComment, profileId } = args as {
      resultId: string
      humanScore: number
      humanComment?: string
      profileId?: string
    }
    const override = {
      score: humanScore,
      reviewerNote: humanComment ?? '',
      reviewedAt: new Date().toISOString(),
    }
    if (profileId) {
      // Profile-scoped review: stored separately from the global humanOverride so
      // other profiles that share the same eval are not affected.
      evalDb.updateProfileOverride(resultId, profileId, override)
    } else {
      evalDb.updateEvalResult(resultId, { humanOverride: override })
    }
    // Re-aggregate so the human judgment is immediately reflected in the
    // composite score — resolves resultId → runId via the DB lookup
    const result = evalDb.getEvalResultById(resultId)
    if (result?.runId) workerManager.reAggregateForReview(result.runId)
    return ok(null)
  })

  // ─── Aggregated scores ────────────────────────────────────────────────────

  handle('eval:scores:run', (args) => {
    const { runId } = args as { runId: string }
    const score = evalDb.getAggregatedScore(runId)
    return ok(score ?? null)
  })

  // ─── Profiles ────────────────────────────────────────────────────────────────

  handle(EVAL_IPC.PROFILES_LIST, () => {
    const profiles = evalDb.listProfiles()
    return ok(profiles)
  })

  handle(EVAL_IPC.PROFILES_CREATE, (args) => {
    const payload = args as Omit<EvalProfile, 'id' | 'createdAt'>
    const profile = evalDb.createProfile(payload)
    return ok(profile)
  })

  handle(EVAL_IPC.PROFILES_UPDATE, (args) => {
    const { id, ...rest } = args as { id: string } & Partial<EvalProfile>
    evalDb.updateProfile(id, rest)
    const updated = evalDb.listProfiles().find((p) => p.id === id) ?? null
    return ok(updated)
  })

  handle(EVAL_IPC.PROFILES_DELETE, (args) => {
    const { id } = args as { id: string }
    evalDb.deleteProfile(id)
    return ok(null)
  })

  // ─── Settings ─────────────────────────────────────────────────────────────

  handle(EVAL_IPC.SETTINGS_GET, () => {
    const logsDir = join(app.getPath('userData'), 'logs')
    const settings: Record<string, unknown> = {
      'eval.localOnlyMode': evalDb.getSetting<boolean>('eval.localOnlyMode', false),
      'eval.retentionDays': evalDb.getSetting<number>('eval.retentionDays', 90),
      'eval.llmConcurrency': evalDb.getSetting<number>('eval.llmConcurrency', 2),
      'eval.enabled': evalDb.getSetting<boolean>('eval.enabled', false),
      'eval.autoEval': evalDb.getSetting<boolean>('eval.autoEval', true),
      'eval.llmJudgeDisclosed': evalDb.getSetting<boolean>('eval.llmJudgeDisclosed', false),
      // New multi-profile key — read array first, fall back to legacy single-id for migration
      'eval.activeProfileIds': (() => {
        const ids = evalDb.getSetting<string[] | null>('eval.activeProfileIds', null)
        if (Array.isArray(ids)) return ids
        const legacy = evalDb.getSetting<string | null>('eval.activeProfileId', null)
        return legacy ? [legacy] : []
      })(),
      'eval.dbSizeBytes': evalDb.getDbSizeBytes(),
      // Structured logging settings
      'logging.enabled': evalDb.getSetting<boolean>('logging.enabled', false),
      'logging.retentionDays': evalDb.getSetting<number>('logging.retentionDays', 7),
      'logging.dirSizeBytes': computeLogDirSize(logsDir),
    }
    return ok(settings)
  })

  handle(EVAL_IPC.SETTINGS_SAVE, (args) => {
    const kv = args as Record<string, unknown>
    for (const [k, v] of Object.entries(kv)) {
      evalDb.setSetting(k, v)
    }
    // Apply concurrency change to the live worker immediately — no restart needed
    if (typeof kv['eval.llmConcurrency'] === 'number') {
      workerManager.setConcurrency(kv['eval.llmConcurrency'])
    }
    // Apply enabled toggle live — no restart needed
    if (typeof kv['eval.enabled'] === 'boolean') {
      evalCapture.setEnabled(kv['eval.enabled'])
    }
    // Apply logging.enabled live to both managers
    if (typeof kv['logging.enabled'] === 'boolean') {
      rlmManager?.setLoggingEnabled(kv['logging.enabled'])
      naeManager?.setLoggingEnabled(kv['logging.enabled'])
    }
    return ok(null)
  })

  handle(EVAL_IPC.RUNS_DELETE, (args) => {
    const { runId } = args as { runId: string }
    evalDb.deleteRun(runId)
    return ok(null)
  })

  handle(EVAL_IPC.CLEANUP_NOW, () => {
    const retentionDays = evalDb.getSetting<number>('eval.retentionDays', 90)
    const deleted = evalDb.deleteOldRuns(retentionDays)
    evalDb.vacuum()
    const newSizeBytes = evalDb.getDbSizeBytes()
    return ok({ deleted, newSizeBytes })
  })

  // ─── Structured logging ─────────────────────────────────────────────────────

  handle(EVAL_IPC.LOGGING_CLEANUP, () => {
    const retentionDays = evalDb.getSetting<number>('logging.retentionDays', 7)
    const logsDir = join(app.getPath('userData'), 'logs')
    if (retentionDays === 0) return ok({ deleted: 0, freedBytes: 0 })
    const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000
    const { deleted, freedBytes } = deleteLogFilesOlderThan(logsDir, cutoff)
    log.info(`logging:cleanup — deleted ${deleted} files, freed ${freedBytes} bytes`)
    return ok({ deleted, freedBytes })
  })

  handle(EVAL_IPC.LOGGING_CLEAR, () => {
    const logsDir = join(app.getPath('userData'), 'logs')
    const sizeBeforeClear = computeLogDirSize(logsDir)
    try {
      rmSync(logsDir, { recursive: true, force: true })
    } catch (e) {
      log.warn('logging:clear — rmSync failed:', e)
    }
    mkdirSync(join(logsDir, 'rlm'), { recursive: true })
    mkdirSync(join(logsDir, 'nae'), { recursive: true })
    log.info(`logging:clear — wiped ${sizeBeforeClear} bytes`)
    return ok({ deletedBytes: sizeBeforeClear })
  })

  // ─── A/B Comparison ───────────────────────────────────────────────────────

  handle(EVAL_IPC.AB_COMPARE, (args) => {
    const config = args as ABConfig
    const { scoresA, scoresB } = evalDb.getScoresForAB(config)

    const MIN_SAMPLES = 20
    const insufficientData = scoresA.length < MIN_SAMPLES || scoresB.length < MIN_SAMPLES

    const buildStats = (scores: number[], label: string): ABStats => {
      const histogramBuckets = new Array<number>(10).fill(0)
      scores.forEach((s) => {
        const idx = Math.min(Math.floor(s * 10), 9)
        histogramBuckets[idx]++
      })
      return {
        histogramBuckets,
        mean: mean(scores),
        stdDev: stdDev(scores),
        median: median(scores),
        passRate: scores.length > 0 ? scores.filter((s) => s >= 0.7).length / scores.length : 0,
        sampleSize: scores.length,
        label,
      }
    }

    const labelA = config.aLabel ?? 'Config A'
    const labelB = config.bLabel ?? 'Config B'
    const statsA = buildStats(scoresA, labelA)
    const statsB = buildStats(scoresB, labelB)

    let recommendation: ABRecommendation = 'insufficient_data'
    let uStatistic = 0
    let pValue = 1
    let d = 0

    if (!insufficientData && scoresA.length > 0 && scoresB.length > 0) {
      const mwResult = mannWhitneyU(scoresA, scoresB)
      uStatistic = mwResult.u
      pValue = mwResult.pValue
      d = cohensD(scoresA, scoresB)
      const significant = pValue < 0.05
      if (!significant) {
        recommendation = 'no_difference'
      } else if (statsB.mean > statsA.mean) {
        recommendation = 'improvement' // B is better than A
      } else {
        recommendation = 'regression' // B is worse than A
      }
    }

    const result: ABResult = {
      configA: statsA,
      configB: statsB,
      uStatistic,
      pValue,
      cohensD: d,
      recommendation,
      insufficientData,
    }
    return ok(result)
  })

  // ─── Workers ──────────────────────────────────────────────────────────────

  workerManager.setupIpcListeners(ipcMain)

  log.info('Eval IPC handlers registered')
}
