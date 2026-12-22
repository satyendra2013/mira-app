/**
 * Eval Framework — Shared TypeScript types.
 * Used by both main process (eval-db, executors, workers) and renderer (evalStore, UI).
 */

// ─── Eval Definition ──────────────────────────────────────────────────────────

export type EvalType = 'llm_judge' | 'rule' | 'similarity' | 'metric'
export type EvalStatus = 'draft' | 'active' | 'archived'
export type EvalScope = 'chat' | 'skill' | 'workflow' | 'all'
export type EvalPriority = 'normal' | 'critical'

export type RuleType =
  | 'json_schema'
  | 'regex'
  | 'keyword_contains'
  | 'keyword_excludes'
  | 'length_min'
  | 'length_max'
  | 'custom_js'

export type MetricField = 'latency_ms' | 'input_tokens' | 'output_tokens' | 'tool_call_count'

export interface RuleConfig {
  ruleType: RuleType
  schema?: Record<string, unknown> // json_schema
  pattern?: string // regex
  flags?: string // regex flags
  keywords?: string[] // keyword_contains / keyword_excludes
  minLength?: number // length_min
  maxLength?: number // length_max
  code?: string // custom_js — function body
}

export interface LlmJudgeConfig {
  judgeProvider?: 'bedrock' | 'anthropic' | 'openai' | 'ollama'
  modelId: string
  systemPrompt: string
  judgePrompt: string
  passThreshold: number // 0-1
  maxTokens?: number
  ollamaBaseUrl?: string
}

export interface SimilarityConfig {
  referenceAnswer: string
  passThreshold: number // 0-1 cosine similarity
}

export interface MetricConfig {
  field: MetricField
  operator: 'lt' | 'lte' | 'gt' | 'gte' | 'eq'
  threshold: number
}

export type EvalConfig = RuleConfig | LlmJudgeConfig | SimilarityConfig | MetricConfig

export interface EvalDefinition {
  id: string
  name: string
  description?: string
  type: EvalType
  status: EvalStatus
  scope: EvalScope
  priority: EvalPriority
  weight: number // relative weight 0–10; composite score = Σ(score × weight) / Σ(weight)
  version: number // incremented on edit
  config: EvalConfig
  profileIds: string[] // which profiles include this eval
  hasPassingTest: boolean // gate for activation
  createdAt: string
  updatedAt: string
}

// ─── Eval Run (one per agent response) ───────────────────────────────────────

export type RunMode = 'chat' | 'skill' | 'workflow'
export type RunStatus = 'pending' | 'running' | 'complete' | 'error' | 'skipped'

export interface EvalRun {
  id: string
  sessionId: string
  queryId: string
  mode: RunMode
  inputMessage: string
  outputResponse: string
  latencyMs: number
  inputTokens: number
  outputTokens: number
  toolCallCount: number
  model: string
  historyFile?: string // path to JSONL multi-turn context
  profileId?: string | null // which profile was active when this run was captured (legacy single)
  profileIds?: string[] // all active profiles when this run was captured
  status: RunStatus
  timestamp: string
}

// ─── Eval Result (one per evaluator per run) ─────────────────────────────────

export type ResultStatus = 'pending' | 'running' | 'complete' | 'error'

export interface HumanOverride {
  score: number
  reviewerNote: string
  reviewedAt: string
}

export interface EvalResult {
  id: string
  runId: string
  evalId: string
  evalVersion: number
  score: number // 0-1 normalised
  rawScore?: number // original scale
  passed: boolean
  confidence?: number // LLM judge only
  reasoning?: string // LLM judge only
  matchedRule?: string // rule executor
  detail?: string
  status: ResultStatus
  errorMessage?: string
  humanOverride?: HumanOverride // P1: legacy global human review (no profile scope)
  profileOverrides?: Record<string, HumanOverride> // per-profile human overrides (keyed by profileId)
  regressionDetected?: boolean
  createdAt: string
}

// ─── Aggregated Score ─────────────────────────────────────────────────────────

export interface ScoreBreakdown {
  evalId: string
  evalName: string
  score: number
  weight: number
  passed: boolean
  priority: EvalPriority
}

export interface AggregatedScore {
  runId: string
  compositeScore: number // 0-1
  passed: boolean
  criticalFailure: boolean // any critical eval failed
  breakdown: ScoreBreakdown[]
  totalEvals: number
  passedEvals: number
  regressionDetected: boolean
  createdAt: string
}

/** One row per conversation shown on the dashboard. Joins run + aggregated score. */
export interface RunSummary {
  runId: string
  inputMessage: string
  timestamp: string
  mode: RunMode
  profileId: string | null
  profileIds: string[] // all active profiles (empty for legacy runs)
  compositeScore: number
  passed: boolean
  criticalFailure: boolean
  breakdown: ScoreBreakdown[]
}

// ─── Pending Job (worker queue persistence) ───────────────────────────────────

export type JobStatus =
  | 'queued'
  | 'running'
  | 'waiting_for_network'
  | 'throttled'
  | 'complete'
  | 'failed'

export interface PendingJob {
  id: string
  runId: string
  evalId: string
  evalType: EvalType
  status: JobStatus
  retryCount: number
  createdAt: string
  scheduledAt?: string
  error?: string
}

// ─── Eval Profile ─────────────────────────────────────────────────────────────

export interface EvalProfileEval {
  evalId: string
  weight: number // overrides eval default weight in this profile
}

export interface EvalProfile {
  id: string
  name: string
  description?: string
  evals: EvalProfileEval[]
  passThreshold: number // 0-1 composite threshold
  notificationThreshold: number // notify if score drops below this
  isBuiltin: boolean
  createdAt: string
  updatedAt: string
}

// ─── Worker Status (emitted via IPC) ─────────────────────────────────────────

export interface WorkerStatus {
  running: number
  queued: number
  idle: boolean
  paused: boolean
  throttled: boolean
  throttleResumeAt?: string // ISO8601
  throttleReason?: string
  memoryMB: number
  lastEvalAt?: string // ISO8601
  networkOnline: boolean
  localOnlyMode: boolean
}

// ─── IPC Payloads ─────────────────────────────────────────────────────────────

export interface EvalCompletePayload {
  runId: string
  compositeScore: number
  passed: boolean
  criticalFailure: boolean
  mode: RunMode
}

export interface EvalThrottleStatus {
  throttled: boolean
  resumeAt?: string
  reason: string
}

// ─── Query / Filter types ─────────────────────────────────────────────────────

export interface EvalResultsFilter {
  evalId?: string
  mode?: RunMode
  passed?: boolean
  regressionOnly?: boolean
  dateFrom?: string
  dateTo?: string
  limit?: number
  offset?: number
}

export interface EvalExportOptions {
  scope: 'all' | 'eval' | 'run'
  evalId?: string
  runId?: string
  dateFrom?: string
  dateTo?: string
  format: 'csv' | 'json'
  includeHistory?: boolean
}

// ─── Migration log ────────────────────────────────────────────────────────────

export interface MigrationLogEntry {
  migrationId: string
  status: 'success' | 'failed'
  error?: string
  appliedAt: string
}

// ─── Test sample for inline test runner ───────────────────────────────────────

export interface EvalTestSample {
  input: string
  expectedOutput?: string
}

export interface EvalTestResult {
  passed: boolean
  score: number
  reasoning?: string
  detail?: string
  errorMessage?: string
  durationMs: number
}

// ─── A/B Comparison ─────────────────────────────────────────────────────────

export type ABConfigMode = 'time_range' | 'profile'

export interface ABConfig {
  mode: ABConfigMode
  // time_range mode
  aDateFrom?: string
  aDateTo?: string
  bDateFrom?: string
  bDateTo?: string
  // profile mode
  aProfileId?: string
  bProfileId?: string
  // display labels (auto-derived if not set)
  aLabel?: string
  bLabel?: string
}

export interface ABStats {
  histogramBuckets: number[] // 10 values: run count per 10%-wide score bucket
  mean: number
  stdDev: number
  median: number
  passRate: number // fraction of runs with composite_score >= 0.7
  sampleSize: number
  label: string
}

export type ABRecommendation = 'improvement' | 'no_difference' | 'regression' | 'insufficient_data'

export interface ABResult {
  configA: ABStats
  configB: ABStats
  uStatistic: number
  pValue: number
  cohensD: number // positive = A > B, negative = B > A
  recommendation: ABRecommendation
  insufficientData: boolean // true if either config has < 20 runs
}

// ─── Rolling stats for regression detection ──────────────────────────────────

export interface RollingStats {
  evalId: string
  mean: number
  stdDev: number
  sampleCount: number
}
