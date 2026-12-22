/**
 * Eval Worker Thread — dedicated Node.js worker_threads context.
 * Processes eval jobs using p-queue with separate queues for fast (rule/metric) and LLM judge evals.
 */

import { parentPort, workerData } from 'node:worker_threads'
import PQueue from 'p-queue'
import log from 'electron-log/node'
import { executeRule } from '../main/eval-executors/rule-executor'
import { executeMetric } from '../main/eval-executors/metric-executor'
import { executeSimilarity } from '../main/eval-executors/similarity-executor'
import { executeLlmJudge, type AwsJobCreds } from '../main/eval-executors/llm-judge-executor'

export interface WorkerJob {
  type: 'job'
  jobId: string
  runId: string
  evalId: string
  evalType: 'llm_judge' | 'rule' | 'similarity' | 'metric'
  evalConfig: Record<string, unknown>
  evalVersion: number
  evalPriority: 'normal' | 'critical'
  inputMessage: string
  outputResponse: string
  latencyMs: number
  inputTokens: number
  outputTokens: number
  toolCallCount: number
  model: string
  historyFile?: string
  retryCount: number
  awsCreds?: AwsJobCreds
  apiKeyCreds?: { anthropicKey?: string; openaiKey?: string; ollamaBaseUrl?: string }
}

export interface WorkerControl {
  type:
    | 'pause'
    | 'resume'
    | 'set_concurrency'
    | 'battery_saver'
    | 'shutdown'
    | 'network_online'
    | 'network_offline'
  concurrency?: number
  batterySaver?: boolean
}

export interface WorkerResult {
  type: 'result'
  jobId: string
  runId: string
  evalId: string
  evalVersion: number
  score: number
  passed: boolean
  confidence?: number
  reasoning?: string
  matchedRule?: string
  detail?: string
  error?: string
  durationMs: number
}

export interface WorkerStatusMsg {
  type: 'status'
  running: number
  queued: number
  paused: boolean
  throttled: boolean
  throttleResumeAt?: string
  memoryMB: number
  networkOnline: boolean
}

export interface WorkerError {
  type: 'error'
  jobId: string
  message: string
  retryable: boolean
  networkUnavailable?: boolean
}

const initialConcurrency = (workerData as { llmConcurrency?: number } | null)?.llmConcurrency ?? 2
const fastQueue = new PQueue({ concurrency: 10 })
const llmQueue = new PQueue({ concurrency: initialConcurrency })

let isThrottled = false
let throttleResumeAt: string | undefined
let isNetworkOnline = true
let runningCount = 0

// ─── RPM sliding window (REQ-07b pre-emptive throttle) ────────────────────────
const LLM_RPM_LIMIT = 60 // default Bedrock limit per minute
const LLM_RPM_WARN_RATIO = 0.8 // pre-emptively slow at 80% of limit
const llmRequestTimestamps: number[] = []

function getLlmRpm(): number {
  const windowStart = Date.now() - 60_000
  // Evict old entries
  while (llmRequestTimestamps.length > 0 && (llmRequestTimestamps[0] ?? 0) < windowStart) {
    llmRequestTimestamps.shift()
  }
  return llmRequestTimestamps.length
}

function recordLlmRequest(): void {
  llmRequestTimestamps.push(Date.now())
  const rpm = getLlmRpm()
  const warnThreshold = Math.floor(LLM_RPM_LIMIT * LLM_RPM_WARN_RATIO)
  if (rpm >= warnThreshold && !isThrottled && !llmQueue.isPaused) {
    // Pre-emptively pause — wait one inter-request interval before continuing
    const intervalMs = Math.ceil((60_000 / LLM_RPM_LIMIT) * 2)
    log.warn(
      `EvalWorker: approaching RPM limit (${rpm}/${LLM_RPM_LIMIT}), pausing LLM queue for ${intervalMs}ms`
    )
    llmQueue.pause()
    setTimeout(() => {
      if (!isThrottled) {
        llmQueue.start()
        log.info('EvalWorker: LLM queue resumed after pre-emptive RPM pause')
      }
    }, intervalMs)
  }
}

function emitStatus(): void {
  parentPort?.postMessage({
    type: 'status',
    running: runningCount,
    queued: fastQueue.size + llmQueue.size,
    paused: fastQueue.isPaused,
    throttled: isThrottled,
    throttleResumeAt,
    memoryMB: Math.round(process.memoryUsage().rss / 1024 / 1024),
    networkOnline: isNetworkOnline,
  } as WorkerStatusMsg)
}

function handleThrottle(err: unknown): void {
  const meta = (err as { $metadata?: { retryAfterSeconds?: number } } | null)?.$metadata
  const retryAfterSec = meta?.retryAfterSeconds ?? 60
  const resumeAt = new Date(Date.now() + retryAfterSec * 1000).toISOString()
  isThrottled = true
  throttleResumeAt = resumeAt
  llmQueue.pause()
  log.warn(`EvalWorker: LLM judge throttled — resuming at ${resumeAt}`)
  emitStatus()
  setTimeout(() => {
    isThrottled = false
    throttleResumeAt = undefined
    llmQueue.start()
    emitStatus()
    log.info('EvalWorker: LLM judge queue resumed after throttle')
  }, retryAfterSec * 1000)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function runJobLogic(job: WorkerJob, base: WorkerResult): Promise<WorkerResult> {
  if (job.evalType === 'rule') {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await executeRule(job.evalConfig as any, job.outputResponse)
    return {
      ...base,
      score: r.passed ? 1 : 0,
      passed: r.passed,
      matchedRule: r.matchedRule,
      detail: r.detail,
      error: r.error,
    }
  }
  if (job.evalType === 'metric') {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = executeMetric(job.evalConfig as any, {
      latencyMs: job.latencyMs,
      inputTokens: job.inputTokens,
      outputTokens: job.outputTokens,
      toolCallCount: job.toolCallCount,
    })
    return { ...base, score: r.passed ? 1 : 0, passed: r.passed, detail: r.detail }
  }
  if (job.evalType === 'similarity') {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = executeSimilarity(job.evalConfig as any, job.outputResponse)
    return { ...base, score: r.score, passed: r.passed, detail: r.detail }
  }
  if (job.evalType === 'llm_judge') {
    if (!isNetworkOnline)
      throw Object.assign(new Error('network_unavailable'), { networkUnavailable: true })
    recordLlmRequest()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r = await executeLlmJudge(
      job.evalConfig as any,
      { input: job.inputMessage, output: job.outputResponse, historyFile: job.historyFile },
      job.awsCreds,
      job.apiKeyCreds
    )
    return {
      ...base,
      score: r.score,
      passed: r.passed,
      confidence: r.confidence,
      reasoning: r.reasoning,
      error: r.error,
    }
  }
  return { ...base, error: `Unknown eval type: ${job.evalType}` }
}

async function dispatch(job: WorkerJob): Promise<void> {
  const start = Date.now()
  runningCount++
  emitStatus()

  const base: WorkerResult = {
    type: 'result',
    jobId: job.jobId,
    runId: job.runId,
    evalId: job.evalId,
    evalVersion: job.evalVersion,
    score: 0,
    passed: false,
    durationMs: 0,
  }

  try {
    const result = await runJobLogic(job, base)
    result.durationMs = Date.now() - start
    parentPort?.postMessage(result)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const isThrottle = msg.includes('ThrottlingException') || msg.includes('ServiceQuota')
    if (isThrottle) handleThrottle(err)
    const workerErr: WorkerError = {
      type: 'error',
      jobId: job.jobId,
      message: msg,
      retryable: msg === 'network_unavailable' || isThrottle || job.retryCount < 2,
      networkUnavailable: msg === 'network_unavailable',
    }
    parentPort?.postMessage(workerErr)
  } finally {
    runningCount = Math.max(0, runningCount - 1)
    emitStatus()
  }
}

parentPort?.on('message', (msg: WorkerJob | WorkerControl) => {
  if (msg.type === 'job') {
    const job: WorkerJob = msg
    const queue = job.evalType === 'llm_judge' ? llmQueue : fastQueue
    queue.add(() => dispatch(job)).catch((e: unknown) => log.error('EvalWorker queue error:', e))
    emitStatus()
    return
  }
  const ctrl: WorkerControl = msg
  if (ctrl.type === 'pause') {
    fastQueue.pause()
    llmQueue.pause()
    emitStatus()
  } else if (ctrl.type === 'resume') {
    fastQueue.start()
    if (!isThrottled) llmQueue.start()
    emitStatus()
  } else if (ctrl.type === 'set_concurrency' && ctrl.concurrency) {
    llmQueue.concurrency = ctrl.concurrency
  } else if (ctrl.type === 'battery_saver') {
    llmQueue.concurrency = ctrl.batterySaver ? 1 : 2
  } else if (ctrl.type === 'network_online') {
    isNetworkOnline = true
    emitStatus()
  } else if (ctrl.type === 'network_offline') {
    isNetworkOnline = false
    emitStatus()
  } else if (ctrl.type === 'shutdown') {
    fastQueue.pause()
    llmQueue.pause()
    process.exit(0)
  }
})

log.info(`EvalWorker started. LLM concurrency: ${initialConcurrency}`)
emitStatus()
