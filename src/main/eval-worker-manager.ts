/**
 * EvalWorkerManager — spawns and manages the eval-worker.ts worker thread.
 *
 * Responsibilities:
 *   - Spawn worker on startup, restart on crash
 *   - Feed pending jobs from DB into the worker on startup
 *   - Listen for results and write them to eval-db
 *   - Run regression detection after aggregation
 *   - Monitor memory (RSS) — restart at 600 MB
 *   - Schedule 7-day restart
 *   - Emit worker:status IPC events to the renderer
 *   - Network online/offline detection
 */

import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import { type BrowserWindow, type IpcMain, powerMonitor } from 'electron'
import log from 'electron-log'

import type { EvalDatabaseManager } from './eval-db'
import { computeAggregatedScore } from './eval-executors/score-aggregator'
import { EvalNotifications } from './eval-notifications'
import { CredentialStore } from './credential-store'
import type { AwsJobCreds } from './eval-executors/llm-judge-executor'
import type { EvalDefinition, EvalResult, WorkerStatus } from '../shared/eval-types'
import type { WorkerJob, WorkerResult, WorkerError, WorkerStatusMsg } from '../workers/eval-worker'
import { EVAL_IPC } from '../shared/constants'

const MEMORY_WARN_MB = 400
const MEMORY_RESTART_MB = 600

interface TestEvalResult {
  passed: boolean
  score: number
  reasoning?: string
  detail?: string
  errorMessage?: string
}
const MEMORY_SAMPLE_MS = 5 * 60 * 1000 // 5 minutes
const SCHEDULED_RESTART_DAYS = 7

export class EvalWorkerManager {
  private worker: Worker | null = null
  private readonly evalDb: EvalDatabaseManager
  private readonly mainWindow: BrowserWindow | null = null
  private readonly notifications: EvalNotifications
  private lastStatus: WorkerStatus = {
    running: 0,
    queued: 0,
    idle: true,
    paused: false,
    throttled: false,
    memoryMB: 0,
    networkOnline: true,
    localOnlyMode: false,
  }
  private memoryTimer: NodeJS.Timeout | null = null
  private networkTimer: NodeJS.Timeout | null = null
  private restartTimer: NodeJS.Timeout | null = null
  private cachedAwsCreds: AwsJobCreds | null = null
  private cachedApiKeyCreds: {
    anthropicKey?: string
    openaiKey?: string
    ollamaBaseUrl?: string
  } | null = null

  constructor(evalDb: EvalDatabaseManager, mainWindow: BrowserWindow | null) {
    this.evalDb = evalDb
    this.mainWindow = mainWindow
    this.notifications = new EvalNotifications(mainWindow)
  }

  // ─── Startup ─────────────────────────────────────────────────────────────

  async start(): Promise<void> {
    // Fetch credentials in the main process — CredentialStore uses safeStorage
    // which is unavailable in worker threads
    try {
      this.cachedAwsCreds = await CredentialStore.getAwsCredentials()
    } catch {
      this.cachedAwsCreds = null
    }
    try {
      const envVars = await CredentialStore.getAllEnvVars()
      this.cachedApiKeyCreds = {
        anthropicKey: envVars['ANTHROPIC_API_KEY'] || undefined,
        openaiKey: envVars['OPENAI_API_KEY'] || undefined,
        ollamaBaseUrl: envVars['OLLAMA_BASE_URL'] || undefined,
      }
    } catch {
      this.cachedApiKeyCreds = null
    }
    this.spawnWorker()
    this.reloadPendingJobs()
    this.startMemoryMonitor()
    this.scheduleRestart()
    this.setupNetworkMonitor()
  }

  private spawnWorker(): void {
    const workerPath = join(__dirname, 'eval-worker.js')

    try {
      this.worker = new Worker(workerPath, {
        workerData: { llmConcurrency: this.evalDb.getSetting<number>('eval.llmConcurrency', 2) },
      })

      this.worker.on('message', (msg: WorkerResult | WorkerError | WorkerStatusMsg) => {
        this.handleWorkerMessage(msg)
      })

      this.worker.on('error', (err) => {
        log.error('EvalWorker error:', err)
      })

      this.worker.on('exit', (code) => {
        if (code !== 0) {
          log.warn(`EvalWorker exited with code ${code}, restarting in 3s…`)
          setTimeout(() => this.spawnWorker(), 3000)
          this.notifications.notifyWorkerCrash()
        }
      })

      log.info('EvalWorker spawned')
    } catch (e) {
      log.error('Failed to spawn EvalWorker:', e)
    }
  }

  // ─── Feed pending jobs from DB ────────────────────────────────────────────

  private reloadPendingJobs(): void {
    const jobs = this.evalDb.loadRecoverableJobs()
    if (jobs.length === 0) return

    log.info(`EvalWorker: reloading ${jobs.length} pending jobs from DB`)
    for (const job of jobs) {
      const run = this.evalDb.getEvalRun(job.runId)
      const def = this.evalDb.getEvalDefinition(job.evalId)
      if (!run || !def) continue

      this.sendJob({
        type: 'job',
        jobId: job.id,
        runId: job.runId,
        evalId: job.evalId,
        evalType: job.evalType as WorkerJob['evalType'],
        evalConfig: def.config as unknown as Record<string, unknown>,
        evalVersion: def.version,
        evalPriority: def.priority,
        inputMessage: run.inputMessage,
        outputResponse: run.outputResponse,
        latencyMs: run.latencyMs,
        inputTokens: run.inputTokens,
        outputTokens: run.outputTokens,
        toolCallCount: run.toolCallCount,
        model: run.model,
        historyFile: run.historyFile,
        retryCount: job.retryCount,
      })
    }
  }

  // ─── Enqueue a new capture (called from EvalCapture) ────────────────────

  enqueueCapture(payload: {
    runId: string
    sessionId: string
    queryId: string
    evalIds: string[]
  }): void {
    const localOnlyMode = this.evalDb.getSetting<boolean>('eval.localOnlyMode', false)
    const run = this.evalDb.getEvalRun(payload.runId)
    if (!run) return

    for (const evalId of payload.evalIds) {
      const def = this.evalDb.getEvalDefinition(evalId)
      if (!def) continue

      // Skip LLM judge if local-only mode is enabled
      if (localOnlyMode && def.type === 'llm_judge') continue

      // Find the pending job created by EvalCapture
      const job = this.evalDb
        .loadRecoverableJobs()
        .find((j) => j.runId === payload.runId && j.evalId === evalId)
      if (!job) continue

      this.sendJob({
        type: 'job',
        jobId: job.id,
        runId: payload.runId,
        evalId,
        evalType: def.type as WorkerJob['evalType'],
        evalConfig: def.config as unknown as Record<string, unknown>,
        evalVersion: def.version,
        evalPriority: def.priority,
        inputMessage: run.inputMessage,
        outputResponse: run.outputResponse,
        latencyMs: run.latencyMs,
        inputTokens: run.inputTokens,
        outputTokens: run.outputTokens,
        toolCallCount: run.toolCallCount,
        model: run.model,
        historyFile: run.historyFile,
        retryCount: 0,
      })
    }
  }

  private sendJob(job: WorkerJob): void {
    if (!this.worker) return
    this.evalDb.updatePendingJobStatus(job.jobId, 'running')
    // Attach cached AWS credentials for LLM judge jobs — CredentialStore uses
    // electron.safeStorage which is unavailable in worker threads
    const jobToSend: WorkerJob =
      job.evalType === 'llm_judge'
        ? {
            ...job,
            awsCreds: this.cachedAwsCreds ?? undefined,
            apiKeyCreds: this.cachedApiKeyCreds ?? undefined,
          }
        : job
    this.worker.postMessage(jobToSend)
  }

  // ─── Handle worker messages ───────────────────────────────────────────────

  private handleWorkerMessage(msg: WorkerResult | WorkerError | WorkerStatusMsg): void {
    if (msg.type === 'result') {
      this.handleResult(msg)
    } else if (msg.type === 'error') {
      this.handleError(msg)
    } else if (msg.type === 'status') {
      this.handleStatus(msg)
    }
  }

  private handleResult(result: WorkerResult): void {
    const evalResult: Omit<EvalResult, 'id' | 'createdAt'> = {
      runId: result.runId,
      evalId: result.evalId,
      evalVersion: result.evalVersion,
      score: result.score,
      passed: result.passed,
      confidence: result.confidence,
      reasoning: result.reasoning,
      matchedRule: result.matchedRule,
      detail: result.detail,
      status: result.error ? 'error' : 'complete',
      errorMessage: result.error,
    }

    this.evalDb.createEvalResult(evalResult)
    this.evalDb.updatePendingJobStatus(result.jobId, 'complete')

    // Check regression - mark the DB eval result
    const stats = this.evalDb.computeRollingStats(result.evalId)
    if (stats && stats.sampleCount >= 20 && result.score < stats.mean - 1.5 * stats.stdDev) {
      const existingResults = this.evalDb.listEvalResults({ evalId: result.evalId, limit: 1 })
      if (existingResults[0]) {
        this.evalDb.updateEvalResult(existingResults[0].id, { regressionDetected: true })
      }
    }

    // Attempt score aggregation after each result
    this.maybeAggregate(result.runId)
  }

  private handleError(err: WorkerError): void {
    if (err.networkUnavailable) {
      this.evalDb.updatePendingJobStatus(err.jobId, 'waiting_for_network')
      // waiting_for_network is excluded from countActiveJobsForRun, so
      // maybeAggregate will fire immediately (aggregating whatever rule/metric
      // results exist) and again when network comes back and jobs are re-queued.
    } else if (err.retryable) {
      this.evalDb.incrementJobRetry(err.jobId)
      this.evalDb.updatePendingJobStatus(err.jobId, 'queued')
      // Back in queue — not terminal yet, but attempt aggregation in case
      // other evals in this run are already done.
    } else {
      // Permanent failure
      this.evalDb.updatePendingJobStatus(err.jobId, 'failed', err.message)
    }
    // Always attempt aggregation — the guard inside maybeAggregate only fires
    // when no running/queued jobs remain for this run.
    const runId = this.evalDb.getRunIdForJob(err.jobId)
    if (runId) this.maybeAggregate(runId)
    log.warn(`EvalWorker job ${err.jobId} error:`, err.message)
  }

  private handleStatus(status: WorkerStatusMsg): void {
    this.lastStatus = {
      running: status.running,
      queued: status.queued,
      idle: status.running === 0 && status.queued === 0,
      paused: status.paused,
      throttled: status.throttled,
      throttleResumeAt: status.throttleResumeAt,
      memoryMB: status.memoryMB,
      networkOnline: status.networkOnline,
      localOnlyMode: this.evalDb.getSetting<boolean>('eval.localOnlyMode', false),
    }
    this.emitStatus()

    if (status.throttled && status.throttleResumeAt) {
      this.emitToRenderer(EVAL_IPC.EVT_THROTTLE_STATUS, {
        throttled: true,
        resumeAt: status.throttleResumeAt,
        reason: 'ThrottlingException',
      })
    }
  }

  // ─── Score aggregation ─────────────────────────────────────────────────────

  /**
   * Re-aggregates the composite score for a run after a human review override.
   * Unlike maybeAggregate, this skips the pending-jobs guard — the run is
   * already complete; we just need to recompute with the new humanOverride.
   */
  reAggregateForReview(runId: string): void {
    const results = this.evalDb.getResultsForRun(runId)
    const defs = this.evalDb.listActiveEvalDefinitions()
    const score = computeAggregatedScore(runId, results, defs)
    this.evalDb.upsertAggregatedScore(score)

    // Emit so the renderer score pill updates live
    const run = this.evalDb.getEvalRun(runId)
    this.emitToRenderer(EVAL_IPC.EVT_EVAL_COMPLETE, {
      runId,
      compositeScore: score.compositeScore,
      passed: score.passed,
      criticalFailure: score.criticalFailure,
      mode: run?.mode,
    })

    log.info(
      `EvalDB: re-aggregated after human review for run ${runId}: ${score.compositeScore.toFixed(3)} (${score.passed ? 'PASS' : 'FAIL'})`
    )
  }

  private maybeAggregate(runId: string): void {
    // Wait until ALL jobs for this run have reached a terminal state
    // (complete, failed) — not just queued ones. loadRecoverableJobs only
    // returns queued/waiting, so we query the count directly.
    const activeJobCount = this.evalDb.countActiveJobsForRun(runId)
    if (activeJobCount > 0) return

    const results = this.evalDb.getResultsForRun(runId)
    // Use ALL eval definitions including archived ones (not just currently-active /
    // profile-filtered ones) so that a score is always computed correctly even if
    // the active profile changes or the eval is archived after the run was captured.
    const defs = this.evalDb.listEvalDefinitions(undefined, true)
    const score = computeAggregatedScore(runId, results, defs)
    this.evalDb.upsertAggregatedScore(score)
    this.evalDb.updateEvalRunStatus(runId, 'complete')

    // Emit eval complete event
    const run = this.evalDb.getEvalRun(runId)
    this.emitToRenderer(EVAL_IPC.EVT_EVAL_COMPLETE, {
      runId,
      compositeScore: score.compositeScore,
      passed: score.passed,
      criticalFailure: score.criticalFailure,
      mode: run?.mode,
    })

    // Notifications
    if (score.criticalFailure) {
      this.notifications.notifyCriticalFailure(runId, score.compositeScore)
    }

    log.info(
      `EvalDB: aggregated score for run ${runId}: ${score.compositeScore.toFixed(3)} (${score.passed ? 'PASS' : 'FAIL'})`
    )
  }

  // ─── Memory monitor ────────────────────────────────────────────────────────

  private startMemoryMonitor(): void {
    this.memoryTimer = setInterval(() => {
      const rss = Math.round(process.memoryUsage().rss / 1024 / 1024)
      log.debug(`EvalWorker memory: ${rss} MB RSS`)

      if (rss >= MEMORY_RESTART_MB) {
        log.warn(`EvalWorker: RSS ${rss} MB >= ${MEMORY_RESTART_MB} MB, restarting worker`)
        this.restartWorker()
      } else if (rss >= MEMORY_WARN_MB) {
        log.warn(`EvalWorker: RSS ${rss} MB >= ${MEMORY_WARN_MB} MB`)
      }
    }, MEMORY_SAMPLE_MS)
  }

  private restartWorker(): void {
    if (!this.worker) return
    const old = this.worker
    this.worker = null
    old.postMessage({ type: 'shutdown' })
    setTimeout(() => {
      old.terminate().catch(() => {
        /* ignore */
      })
      this.spawnWorker()
      log.info('EvalWorker restarted due to memory pressure')
    }, 3000)
  }

  // ─── Scheduled restart ─────────────────────────────────────────────────────

  private scheduleRestart(): void {
    const ms = SCHEDULED_RESTART_DAYS * 24 * 60 * 60 * 1000
    this.restartTimer = setTimeout(() => {
      log.info('EvalWorker: scheduled 7-day restart')
      this.restartWorker()
      this.scheduleRestart()
    }, ms)
    if (this.restartTimer.unref) this.restartTimer.unref()
  }

  // ─── Network monitor ──────────────────────────────────────────────────────

  private setupNetworkMonitor(): void {
    let online = true

    // Try multiple endpoints in parallel — succeed if ANY responds.
    // 1.1.1.1 alone is frequently blocked by corporate proxies/VPNs, so we
    // add well-known fallbacks. Promise.any resolves on first success.
    const NETWORK_CHECK_URLS = [
      'https://www.google.com/generate_204',
      'https://aws.amazon.com/favicon.ico',
      'https://1.1.1.1/favicon.ico',
    ]

    const checkNetwork = (): void => {
      const probes = NETWORK_CHECK_URLS.map((url) =>
        fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(4000) }).then(() => true)
      )
      void Promise.any(probes)
        .then(() => {
          if (!online) {
            online = true
            this.worker?.postMessage({ type: 'network_online' })
            log.info('EvalWorker: network back online, re-queuing waiting jobs')
            this.reloadPendingJobs()
          }
        })
        .catch(() => {
          // All probes failed
          if (online) {
            online = false
            this.worker?.postMessage({ type: 'network_offline' })
            log.warn('EvalWorker: network offline')
          }
        })
    }

    // Run once immediately so we don't wait 30 s for first check
    checkNetwork()
    this.networkTimer = setInterval(checkNetwork, 30 * 1000)
  }

  // ─── Worker controls ──────────────────────────────────────────────────────

  pause(): void {
    this.worker?.postMessage({ type: 'pause' })
  }
  resume(): void {
    this.worker?.postMessage({ type: 'resume' })
  }
  setConcurrency(n: number): void {
    this.worker?.postMessage({ type: 'set_concurrency', concurrency: n })
  }

  setupBatterySaver(): void {
    powerMonitor.on('on-battery', () => {
      this.worker?.postMessage({ type: 'battery_saver', batterySaver: true })
      log.info('EvalWorker: battery saver on')
    })
    powerMonitor.on('on-ac', () => {
      this.worker?.postMessage({ type: 'battery_saver', batterySaver: false })
      log.info('EvalWorker: battery saver off')
    })
  }

  getStatus(): WorkerStatus {
    return this.lastStatus
  }

  // ─── Run test eval helpers ─────────────────────────────────────────────────

  private async runRuleTest(def: EvalDefinition, input: string): Promise<TestEvalResult> {
    const { executeRule } = await import('./eval-executors/rule-executor')
    const r = await executeRule(def.config as Parameters<typeof executeRule>[0], input)
    return { passed: r.passed, score: r.passed ? 1 : 0, detail: r.detail }
  }

  private async runMetricTest(def: EvalDefinition, input: string): Promise<TestEvalResult> {
    const { executeMetric } = await import('./eval-executors/metric-executor')
    const metricConfig = def.config as Parameters<typeof executeMetric>[0]
    const testValue = Number.parseFloat(input) || 0
    const metricsInput = {
      latencyMs: metricConfig.field === 'latency_ms' ? testValue : 0,
      inputTokens: metricConfig.field === 'input_tokens' ? testValue : 0,
      outputTokens: metricConfig.field === 'output_tokens' ? testValue : 0,
      toolCallCount: metricConfig.field === 'tool_call_count' ? testValue : 0,
    }
    const r = executeMetric(metricConfig, metricsInput)
    return { passed: r.passed, score: r.passed ? 1 : 0, detail: r.detail }
  }

  private async runSimilarityTest(def: EvalDefinition, input: string): Promise<TestEvalResult> {
    const { executeSimilarity } = await import('./eval-executors/similarity-executor')
    const r = executeSimilarity(def.config as Parameters<typeof executeSimilarity>[0], input)
    return { passed: r.passed, score: r.score, reasoning: r.detail, errorMessage: r.error }
  }

  private async runLlmJudgeTest(
    def: EvalDefinition,
    sample: { input: string; expectedOutput?: string }
  ): Promise<TestEvalResult> {
    if (!this.cachedAwsCreds) await this.refreshCredentials()
    const { executeLlmJudge } = await import('./eval-executors/llm-judge-executor')
    const r = await executeLlmJudge(
      def.config as Parameters<typeof executeLlmJudge>[0],
      { input: sample.input, output: sample.expectedOutput ?? '' },
      this.cachedAwsCreds ?? undefined,
      this.cachedApiKeyCreds ?? undefined
    )
    return { passed: r.passed, score: r.score, reasoning: r.reasoning, errorMessage: r.error }
  }

  // ─── Run test eval (inline, synchronous in main process) ─────────────────

  async runTestEval(
    def: EvalDefinition,
    sample: { input: string; expectedOutput?: string }
  ): Promise<TestEvalResult & { durationMs: number }> {
    const start = Date.now()
    try {
      let result: TestEvalResult
      if (def.type === 'rule') result = await this.runRuleTest(def, sample.input)
      else if (def.type === 'metric') result = await this.runMetricTest(def, sample.input)
      else if (def.type === 'similarity') result = await this.runSimilarityTest(def, sample.input)
      else if (def.type === 'llm_judge') result = await this.runLlmJudgeTest(def, sample)
      else result = { passed: false, score: 0, errorMessage: `Unknown eval type: ${def.type}` }
      return { ...result, durationMs: Date.now() - start }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return { passed: false, score: 0, errorMessage: msg, durationMs: Date.now() - start }
    }
  }

  // ─── IPC setup ────────────────────────────────────────────────────────────

  setupIpcListeners(ipcMain: IpcMain): void {
    ipcMain.handle(EVAL_IPC.WORKERS_PAUSE, () => {
      this.pause()
      return { ok: true, data: null }
    })
    ipcMain.handle(EVAL_IPC.WORKERS_RESUME, () => {
      this.resume()
      return { ok: true, data: null }
    })
    ipcMain.handle(EVAL_IPC.WORKERS_STATUS, () => ({ ok: true, data: this.lastStatus }))
  }

  teardownIpcListeners(ipcMain: IpcMain): void {
    ipcMain.removeAllListeners(EVAL_IPC.WORKERS_PAUSE)
    ipcMain.removeAllListeners(EVAL_IPC.WORKERS_RESUME)
    ipcMain.removeAllListeners(EVAL_IPC.WORKERS_STATUS)
  }

  /** Call after AWS credentials are saved/updated so LLM judge jobs pick up the new creds. */
  async refreshCredentials(): Promise<void> {
    try {
      this.cachedAwsCreds = await CredentialStore.getAwsCredentials()
    } catch {
      this.cachedAwsCreds = null
    }
    try {
      const envVars = await CredentialStore.getAllEnvVars()
      this.cachedApiKeyCreds = {
        anthropicKey: envVars['ANTHROPIC_API_KEY'] || undefined,
        openaiKey: envVars['OPENAI_API_KEY'] || undefined,
        ollamaBaseUrl: envVars['OLLAMA_BASE_URL'] || undefined,
      }
    } catch {
      this.cachedApiKeyCreds = null
    }
  }

  // ─── Shutdown ─────────────────────────────────────────────────────────────

  shutdown(): void {
    if (this.memoryTimer) clearInterval(this.memoryTimer)
    if (this.networkTimer) clearInterval(this.networkTimer)
    if (this.restartTimer) clearTimeout(this.restartTimer)
    this.worker?.postMessage({ type: 'shutdown' })
    log.info('EvalWorkerManager shutdown')
  }

  // ─── Helpers ─────────────────────────────────────────────────────────────

  private emitToRenderer(channel: string, payload: unknown): void {
    if (this.mainWindow?.webContents && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(channel, payload)
    }
  }

  private emitStatus(): void {
    this.emitToRenderer(EVAL_IPC.EVT_WORKER_STATUS, this.lastStatus)
  }
}
