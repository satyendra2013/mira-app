/**
 * Shared domain types used by both the main process and renderer.
 * These types model the core MIRA entities.
 */

// ─── MCP types (re-exported for convenience) ─────────────────────────────────
export type {
  McpTransport,
  McpServerConfig,
  McpServerStatus,
  McpStatusInfo,
  McpToolInfo,
  McpSecretEntry,
  McpSecretEntryWithValue,
  SessionMcpLink,
} from './mcp-types'

// ─── Session / Conversation ──────────────────────────────────────────────────

export type SessionType = 'chat' | 'skill' | 'workflow'

export interface Session {
  id: string
  title: string
  createdAt: string // ISO 8601
  updatedAt: string // ISO 8601
  modelId?: string
  pinned: boolean
  tags?: string[]
  documentIds?: string[]
  messageCount?: number
  lastMessage?: string
  /** Discriminates the session: plain chat, skill-driven, or workflow-driven */
  sessionType: SessionType
  /** Denormalized name of the attached skill (for sidebar display) */
  skillName?: string
  /** Denormalized name of the attached workflow (for sidebar display) */
  workflowName?: string
}

// ─── Message ─────────────────────────────────────────────────────────────────

export type MessageRole = 'user' | 'assistant' | 'system'

// ─── NAE Task State ──────────────────────────────────────────────────────────

export interface NaeTaskStep {
  id: string
  goal: string
  description?: string
  depends_on?: string[]
  status?: 'pending' | 'running' | 'completed' | 'skipped' | 'error'
  result?: string
}

export interface NaeStepResult {
  step_id: string
  success: boolean
  output: string
  is_error?: boolean
}

export interface NaeTaskState {
  task_id: string
  original_goal: string
  current_intent?: string
  status: 'idle' | 'planning' | 'executing' | 'waiting' | 'completed' | 'error'
  plan: NaeTaskStep[]
  current_step_index: number
  completed_steps: NaeStepResult[]
  findings?: Record<string, unknown>
  active_files?: string[]
  generated_artifacts?: Array<{
    filename?: string
    file_type?: string
    abs_path?: string
  }>
  pending_questions?: string[]
  error?: string
  created_at?: string
  updated_at?: string
}

export interface NaeQuerySummary {
  /** Ordered activity steps for the reasoning timeline */
  steps: Array<{
    type: 'tool_call' | 'tool_result' | 'thinking' | 'compacting' | 'summarising' | 'sub_agent'
    label: string
    detail?: string
    ts: number
  }>
  /** Current agent state at the time the query finished */
  currentState?: NaeAgentStatePayload
  /** Task plan, if any */
  plan?: NaeAgentPlanPayload
  /** Context truncation notice */
  truncation?: { dropped: string; budget: TokenBudgetInfo }
  /** Number of memory facts/preferences loaded */
  memoryFacts?: number
  /** Welcome-back / resume notice */
  resumeNotice?: string
}

export interface ModelUsage {
  inputTokens: number
  outputTokens: number
  totalTokens: number
}

export interface MessageMetadata {
  queryId?: string
  usage?: ModelUsage
  iterationCount?: number
  executionTimeMs?: number
  model?: string
  iterations?: IterationUpdate[]
  // Workflow step annotations (set when the message is produced by a workflow step)
  workflowStepOrder?: number
  workflowStepName?: string
  workflowStepType?: string
  workflowTotalSteps?: number
  isWorkflowFinalStep?: boolean
  /** Which inference engine produced this message ('rlm' or 'nae') */
  engine?: 'rlm' | 'nae'
  /** True when this message is a rendered human-review gate (workflow pause) */
  workflowHumanReview?: boolean
  /** NAE activity steps (tool calls, statuses, sub-agents) — persisted so the
   *  reasoning panel remains visible after streaming ends, just like RLM iterations. */
  naeSteps?: Array<{
    type: 'tool_call' | 'tool_result' | 'thinking' | 'compacting' | 'summarising' | 'sub_agent'
    label: string
    detail?: string
    ts: number
  }>
  /** Full NAE query summary (state, plan, notices) persisted after streaming. */
  naeQuerySummary?: NaeQuerySummary
  /** Plots captured during execute_python tool calls — persisted with the message */
  naePlots?: Array<{ format: string; data: string }>
  /** Plots captured during RLM REPL code execution — persisted with the message */
  rlmPlots?: Array<{ format: string; data: string }>
  /** Citation verification results — set after post-generation claim checking */
  citationVerification?: {
    totalCitations: number
    verified: number
    unverified: number
    verificationRate: number
    details: Array<{
      citationId: string
      claimText: string
      score: number
      verified: boolean
      reason: string
    }>
  }
  /** Generated documents (PDF/XLSX/DOCX/PPTX) attached to this NAE message.
   *  Files are persisted to userData/generated-files/ — only the thin reference is stored in the DB.
   *  fileId is an opaque UUID resolved to an absPath exclusively in the main process. */
  naeFiles?: Array<{
    fileType: 'pdf' | 'xlsx' | 'docx' | 'pptx'
    filename: string
    sizeBytes: number
    fileId: string
  }>
  /** True when the message represents an error fallback rather than a model response. */
  error?: boolean
}

export interface Message {
  id: string
  sessionId: string
  role: MessageRole
  content: string
  createdAt: string // ISO 8601
  metadata?: MessageMetadata
}

// ─── RLM Iteration (streaming update) ────────────────────────────────────────

export interface IterationUpdate {
  sessionId: string
  queryId: string
  num: number
  responsePreview: string
  codeBlocks: string[]
  outputs: string[]
  plots: Array<{ format: string; data: string }>
  hasFinal: boolean
  iterationTime: number
}

// ─── Document ────────────────────────────────────────────────────────────────

/** 'done' is the terminal success status */
export type DocumentParseStatus = 'pending' | 'parsing' | 'done' | 'error'

export type DocumentMimeType =
  | 'application/pdf'
  | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  | 'text/plain'
  | 'text/markdown'
  | 'text/csv'
  | 'application/json'
  | 'text/x-python'
  | 'text/javascript'
  | 'text/html'
  | string

export interface Document {
  id: string
  filename: string
  filePath?: string
  /** Raw byte size */
  size: number
  mimeType: DocumentMimeType
  parseStatus: DocumentParseStatus
  parseError?: string
  /** Total character count of extracted content */
  contentLength?: number
  /** First 400 chars of content for preview */
  preview?: string
  chunkCount?: number
  createdAt: string // ISO 8601
  metadata?: Record<string, unknown>
}

export interface DocumentChunk {
  index: number
  content: string
  charStart: number
  charEnd: number
}

// ─── RLM Process Status ───────────────────────────────────────────────────────

export type RLMStatus =
  | 'not-started'
  | 'starting'
  | 'ready'
  | 'busy'
  | 'error'
  | 'restarting'
  | 'crashed-max-retries'

export interface RLMStatusInfo {
  status: RLMStatus
  error?: string
  pid?: number
  restartCount?: number
  model?: string
}

// ─── Console log ─────────────────────────────────────────────────────────────

export type ConsoleStream = 'stdin' | 'stdout' | 'stderr' | 'system'

export interface ConsoleLogEntry {
  id: string
  timestamp: string // ISO 8601
  stream: ConsoleStream
  text: string
}

// ─── AWS Credentials ─────────────────────────────────────────────────────────

export interface AwsCredentials {
  accessKeyId: string
  secretAccessKey: string // secret — cleared from renderer immediately after save
  sessionToken?: string // secret
  region?: string
  profile?: string
}

/** Simple status string for the renderer credential store */
export type AwsCredentialStatus = 'configured' | 'not-configured' | 'unknown'

export interface AwsTestResult {
  success: boolean
  account?: string
  arn?: string
  userId?: string
  error?: string
}

// ─── API Token ────────────────────────────────────────────────────────────────

export interface ApiToken {
  id: string
  label: string
  envVar: string // UPPER_CASE env var name, e.g. OPENAI_API_KEY
  description?: string
  createdAt: string // ISO 8601
}

/** Transient — only used during save flow, cleared from renderer after */
export interface ApiTokenWithValue extends ApiToken {
  value: string
}

// ─── Settings ────────────────────────────────────────────────────────────────

export type Theme = 'dark' | 'light' | 'system'
export type FontSize = 'small' | 'medium' | 'large'
export type LogLevel = 'debug' | 'info' | 'warn' | 'error'
export type ChunkStrategy = 'fixed' | 'paragraph' | 'sentence'

export type RlmProvider = 'bedrock' | 'anthropic' | 'openai' | 'ollama'

export interface RlmSettings {
  pythonPath: string
  rlmPath: string
  /** LLM provider: 'bedrock' (default) | 'anthropic' | 'openai' | 'ollama' */
  provider: RlmProvider
  modelId: string
  awsRegion: string
  /** Custom base URL — primarily for Ollama (http://localhost:11434) or self-hosted APIs */
  baseUrl?: string
  maxIterations: number
  temperature: number
  maxTokens: number
  verboseMode: boolean
  /** Maximum number of sessions that may process concurrently (1–5, default 3) */
  maxConcurrentSessions?: number
  /** Show a toast when a background session completes */
  backgroundNotifications?: boolean
  /** Automatically switch to a background session when it finishes */
  autoFocusOnCompletion?: boolean
}

export interface AppPreferencesSettings {
  theme: Theme
  fontSize: FontSize
  sendOnEnter: boolean
  showIterations: boolean
  logLevel: LogLevel
  autoScroll: boolean
  compactMode: boolean
}

export interface AppSettings {
  rlm: RlmSettings
  preferences: AppPreferencesSettings
  /** Native Agent Engine settings (optional — added in v2) */
  nae?: NaeSettings
}

// ─── IPC result wrapper ───────────────────────────────────────────────────────

export type IpcResult<T = void> = { ok: true; data: T } | { ok: false; error: string }

export type NativeAgentStatus =
  | 'not-started'
  | 'starting'
  | 'ready'
  | 'busy'
  | 'error'
  | 'restarting'
  | 'crashed-max-retries'

export interface NativeAgentStatusInfo {
  status: NativeAgentStatus
  error?: string
  pid?: number
  restartCount?: number
}

/** Live token budget snapshot emitted with every status update */
export interface TokenBudgetInfo {
  contextBudgetCeiling: number
  outputReserve: number
  used: number
  available: number
  percentUsed: number
}

/** Per-session NAE streaming state */
export interface NaeChunkPayload {
  sessionId: string
  queryId: string
  text: string
}

export interface NaeFinalPayload {
  sessionId: string
  queryId: string
  content: string
  usage?: { inputTokens: number; outputTokens: number }
  executionTime: number
  iterations: number
  model: string
  inputMessage?: string
  tokenBudget?: TokenBudgetInfo | null
  subAgentsUsed?: number
  /** Workflow step order this query was executing (stored at sendQuery time, avoids local-store race) */
  workflowStepOrder?: number
}

export interface NaeErrorPayload {
  sessionId: string
  queryId: string
  error: string
  code?: string
}

export interface NaeToolCallPayload {
  sessionId: string
  queryId: string
  toolName: string
  toolInput: Record<string, unknown>
  agentIndex?: number | null
  taskId?: string | null
}

export interface NaeToolResultPayload {
  sessionId: string
  queryId: string
  toolName: string
  result: string
  agentIndex?: number | null
  taskId?: string | null
}

export interface NaeSubAgentPayload {
  sessionId: string
  queryId: string
  agentIndex: number
  agentTotal: number
  subStatus: string
}

/** One planned step emitted with agent_plan events */
export interface NaePlanStep {
  id: string
  goal: string
  status: 'pending' | 'running' | 'completed' | 'error'
  dependencies?: string[]
}

/** Emitted when NAE creates or resumes a task plan */
export interface NaeAgentPlanPayload {
  sessionId: string
  queryId: string
  taskId: string
  originalGoal: string
  steps: NaePlanStep[]
  currentStepIndex: number
}

/** Emitted when NAE transitions between task states (planning, executing, reflecting, etc.) */
export interface NaeAgentStatePayload {
  sessionId: string
  queryId: string
  state: string
  status: string
  stepId?: string
  stepGoal?: string
  stepIndex?: number
  stepTotal?: number
  decision?: string
  explanation?: string
}

export interface NaePlotPayload {
  sessionId: string
  queryId: string
  /** 'png_base64' | 'plotly_json' */
  format: string
  /** base64-encoded PNG or Plotly JSON string */
  data: string
}

/** Emitted when NAE has generated a document file and it is ready for preview/download.
 *  The file has been copied to userData/generated-files/ — no bytes are sent over the IPC bus. */
export interface NaeFileReadyPayload {
  sessionId: string
  queryId: string
  /** PDF, XLSX, DOCX, or PPTX */
  fileType: 'pdf' | 'xlsx' | 'docx' | 'pptx'
  filename: string
  /** Opaque UUID — maps to absPath in main process only, never exposed to renderer directly */
  fileId: string
  sizeBytes: number
}

/** One rendered slide returned by nae:pptx-slides */
export interface NaePptxSlide {
  index: number
  /** Base64-encoded SVG string */
  svg: string
}

// ─── NAE Settings ─────────────────────────────────────────────────────────────

export type NaeProvider = 'openai' | 'anthropic' | 'ollama' | 'bedrock'

export interface NaeSettings {
  enabled: boolean
  provider: NaeProvider
  modelId: string
  baseUrl?: string
  contextBudgetCeiling: number
  maxOutputTokens: number
  compactionWarnThreshold: number
  maxSubAgents: number
  subAgentParallelism: number
  mcpToolTimeout: number
  awsRegion?: string
}
