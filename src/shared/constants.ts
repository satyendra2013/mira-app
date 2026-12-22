/**
 * Application-wide constants shared between main and renderer.
 */

export const APP_NAME = 'MIRA'
export const APP_DESCRIPTION = 'Multi-Step Intelligent Reasoning Agent'
export const APP_BUNDLE_ID = 'com.mira.app'
export const APP_VERSION = '0.1.0-beta.1'

// ─── Credential storage ───────────────────────────────────────────────────────
export const CRED_FILENAME = 'credentials.json'

// ─── Database ────────────────────────────────────────────────────────────────
export const DB_FILENAME = 'mira.db'
export const DB_SCHEMA_VERSION = 1

// ─── RLM defaults ────────────────────────────────────────────────────────────
/** Supported LLM providers for the RLM Engine */
export const RLM_PROVIDERS = ['bedrock', 'anthropic', 'openai', 'ollama'] as const
export type RlmProvider = (typeof RLM_PROVIDERS)[number]
export const RLM_DEFAULT_PROVIDER: RlmProvider = 'bedrock'
export const RLM_DEFAULT_MODEL_ID = 'eu.anthropic.claude-sonnet-4-20250514-v1:0'
export const RLM_DEFAULT_REGION = 'eu-west-1'

/** Model suggestions per provider for the RLM engine */
export const RLM_PROVIDER_MODELS: Record<string, { id: string; label: string }[]> = {
  openai: [
    { id: 'gpt-4o', label: 'GPT-4o' },
    { id: 'gpt-4o-mini', label: 'GPT-4o Mini' },
    { id: 'gpt-4-turbo', label: 'GPT-4 Turbo' },
    { id: 'gpt-3.5-turbo', label: 'GPT-3.5 Turbo' },
  ],
  anthropic: [
    { id: 'claude-3-5-sonnet-20241022', label: 'Claude 3.5 Sonnet' },
    { id: 'claude-3-5-haiku-20241022', label: 'Claude 3.5 Haiku (fast)' },
    { id: 'claude-3-opus-20240229', label: 'Claude 3 Opus' },
  ],
  ollama: [
    { id: 'llama3.2', label: 'Llama 3.2' },
    { id: 'llama3.1', label: 'Llama 3.1' },
    { id: 'mistral', label: 'Mistral' },
    { id: 'qwen2.5-coder', label: 'Qwen 2.5 Coder' },
    { id: 'deepseek-r1', label: 'DeepSeek R1' },
  ],
  bedrock: [
    { id: 'eu.anthropic.claude-sonnet-4-20250514-v1:0', label: 'Claude Sonnet 4 (EU)' },
    { id: 'us.anthropic.claude-sonnet-4-20250514-v1:0', label: 'Claude Sonnet 4 (US)' },
    { id: 'eu.anthropic.claude-3-5-sonnet-20241022-v2:0', label: 'Claude 3.5 Sonnet v2 (EU)' },
    { id: 'eu.anthropic.claude-3-5-haiku-20241022-v1:0', label: 'Claude 3.5 Haiku (EU)' },
  ],
}
export const RLM_DEFAULT_TEMPERATURE = 0.7
export const RLM_DEFAULT_MAX_TOKENS = 4096
export const RLM_DEFAULT_MAX_ITERATIONS = 30
export const RLM_DEFAULT_MAX_DEPTH = 1
export const RLM_DEFAULT_MAX_CONTEXT_CHARS = 800_000
export const RLM_DEFAULT_CHUNK_SIZE = 8_000
export const RLM_DEFAULT_CHUNK_OVERLAP = 200
export const RLM_STARTUP_TIMEOUT_MS = 30_000 // 30 seconds
export const RLM_SHUTDOWN_TIMEOUT_MS = 5_000 // 5 seconds
export const RLM_RESTART_BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 30000]
export const RLM_MAX_RESTARTS = 5

// ─── NAE defaults ─────────────────────────────────────────────────────────────
/** Supported LLM providers for the Native Agent Engine */
export const NAE_PROVIDERS = ['openai', 'anthropic', 'ollama', 'bedrock'] as const
export type NaeProvider = (typeof NAE_PROVIDERS)[number]

export const NAE_DEFAULT_PROVIDER: NaeProvider = 'openai'
export const NAE_DEFAULT_MODEL_ID = 'gpt-4o'
export const NAE_DEFAULT_CONTEXT_BUDGET = 120_000
export const NAE_DEFAULT_MAX_OUTPUT_TOKENS = 8_000
export const NAE_DEFAULT_COMPACTION_WARN_THRESHOLD = 0.75
export const NAE_DEFAULT_MAX_SUB_AGENTS = 4
export const NAE_DEFAULT_SUB_AGENT_PARALLELISM = 2
export const NAE_DEFAULT_MCP_TOOL_TIMEOUT = 10

export const NAE_STARTUP_TIMEOUT_MS = 30_000
export const NAE_SHUTDOWN_TIMEOUT_MS = 5_000
export const NAE_RESTART_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000]
export const NAE_MAX_RESTARTS = 5

// ─── Document ────────────────────────────────────────────────────────────────
export const SUPPORTED_MIME_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
  'text/x-python',
  'text/javascript',
  'text/html',
]

export const SUPPORTED_EXTENSIONS = [
  '.pdf',
  '.docx',
  '.txt',
  '.md',
  '.csv',
  '.json',
  '.py',
  '.js',
  '.ts',
  '.html',
]

export const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024 // 50 MB

// ─── IPC channels (type-safe re-exports for use without importing the map) ───
export const IPC = {
  // Sessions
  SESSIONS_LIST: 'sessions:list',
  SESSIONS_GET: 'sessions:get',
  SESSIONS_CREATE: 'sessions:create',
  SESSIONS_UPDATE: 'sessions:update',
  SESSIONS_DELETE: 'sessions:delete',

  // Messages
  MESSAGES_LIST: 'messages:list',
  MESSAGES_ADD: 'messages:add',
  MESSAGES_DELETE: 'messages:delete',
  MESSAGES_UPDATE_META: 'messages:update-metadata',

  // RLM
  RLM_QUERY: 'rlm:query',
  RLM_CANCEL: 'rlm:cancel',
  RLM_STATUS: 'rlm:status',
  RLM_RESTART: 'rlm:restart',

  // Documents
  DOCS_LIST: 'documents:list',
  DOCS_LIST_SESSION: 'documents:list-session',
  DOCS_UPLOAD: 'documents:upload',
  DOCS_REMOVE: 'documents:remove',
  DOCS_TOGGLE_SESSION: 'documents:toggle-session',
  DOCS_GET_CHUNK: 'documents:get-chunk',

  // Credentials
  CREDS_AWS_STATUS: 'credentials:aws-status',
  CREDS_AWS_SAVE: 'credentials:save-aws',
  CREDS_AWS_CLEAR: 'credentials:clear-aws',
  CREDS_AWS_TEST: 'credentials:test-aws',
  CREDS_TOKENS_LIST: 'credentials:list-tokens',
  CREDS_TOKENS_SAVE: 'credentials:save-token',
  CREDS_TOKENS_DELETE: 'credentials:delete-token',
  CREDS_ENCRYPTION_AVAILABLE: 'credentials:encryption-available',

  // MCP Servers — invoke channels
  MCP_LIST: 'mcp:list',
  MCP_ADD: 'mcp:add',
  MCP_UPDATE: 'mcp:update',
  MCP_REMOVE: 'mcp:remove',
  MCP_TOGGLE: 'mcp:toggle',
  MCP_TEST: 'mcp:test',
  MCP_LIST_SESSION: 'mcp:list-session',
  MCP_TOGGLE_SESSION: 'mcp:toggle-session',
  MCP_LIST_TOOLS: 'mcp:list-tools',
  MCP_SAVE_SECRETS: 'mcp:save-secrets',
  MCP_DELETE_SECRETS: 'mcp:delete-secrets',
  MCP_LIST_SECRET_KEYS: 'mcp:list-secret-keys',

  // MCP Servers — event channels
  EVT_MCP_STATUS_CHANGE: 'mcp:status-change',
  MCP_STATUS_CHANGE: 'mcp:status-change',

  // Settings
  SETTINGS_GET: 'settings:get',
  SETTINGS_SAVE: 'settings:save',

  // App
  APP_OPEN_LOGS: 'app:open-logs',
  APP_GET_VERSION: 'app:get-version',
  APP_CHECK_UPDATE: 'app:check-update',
  APP_RESET_DATA: 'app:reset-data',

  // Events (emitted from main → renderer)
  EVT_RLM_ITERATION: 'rlm:iteration',
  EVT_RLM_FINAL: 'rlm:final',
  EVT_RLM_ERROR: 'rlm:error',
  EVT_RLM_WARNING: 'rlm:warning',
  EVT_RLM_STATUS_CHANGE: 'rlm:status-change',
  /** Emitted whenever the set of in-flight queries changes. */
  EVT_RLM_ACTIVE_QUERIES: 'rlm:active-queries',
  EVT_CONSOLE_LOG: 'console:log',
  EVT_DOC_PARSE_PROGRESS: 'document:parse-progress',
  EVT_UPDATE_AVAILABLE: 'app:update-available',

  // Short aliases (same values, more convenient import name)
  RLM_ITERATION: 'rlm:iteration',
  RLM_FINAL: 'rlm:final',
  RLM_ERROR: 'rlm:error',
  RLM_WARNING: 'rlm:warning',
  RLM_STATUS_CHANGE: 'rlm:status-change',
  RLM_ACTIVE_QUERIES: 'rlm:active-queries',
  CONSOLE_LOG: 'console:log',
  DOCUMENT_PARSE_PROGRESS: 'document:parse-progress',
  APP_UPDATE_AVAILABLE: 'app:update-available',

  // Skills
  SKILLS_LIST: 'skills:list',
  SKILLS_GET: 'skills:get',
  SKILLS_CREATE: 'skills:create',
  SKILLS_UPDATE: 'skills:update',
  SKILLS_DELETE: 'skills:delete',
  SKILLS_LIST_VERSIONS: 'skills:list-versions',
  SKILLS_RESTORE_VERSION: 'skills:restore-version',
  SKILLS_PRUNE_VERSIONS: 'skills:prune-versions',
  SKILLS_EXPORT: 'skills:export',
  SKILLS_IMPORT: 'skills:import',
  SKILLS_DUPLICATE: 'skills:duplicate',
  SKILLS_GET_SESSION: 'skills:get-session',
  SKILLS_APPLY_SESSION: 'skills:apply-session',
  SKILLS_DETACH_SESSION: 'skills:detach-session',
  SKILLS_OPEN_FILE_DIALOG: 'skills:open-file-dialog',

  // Workflows
  WORKFLOWS_LIST: 'workflows:list',
  WORKFLOWS_GET: 'workflows:get',
  WORKFLOWS_CREATE: 'workflows:create',
  WORKFLOWS_UPDATE: 'workflows:update',
  WORKFLOWS_DELETE: 'workflows:delete',
  WORKFLOWS_ADD_STEP: 'workflows:add-step',
  WORKFLOWS_UPDATE_STEP: 'workflows:update-step',
  WORKFLOWS_DELETE_STEP: 'workflows:delete-step',
  WORKFLOWS_REORDER_STEPS: 'workflows:reorder-steps',
  WORKFLOWS_LIST_VERSIONS: 'workflows:list-versions',
  WORKFLOWS_RESTORE_VERSION: 'workflows:restore-version',
  WORKFLOWS_PRUNE_VERSIONS: 'workflows:prune-versions',
  WORKFLOWS_EXPORT: 'workflows:export',
  WORKFLOWS_IMPORT: 'workflows:import',
  WORKFLOWS_DUPLICATE: 'workflows:duplicate',
  WORKFLOWS_GET_SESSION: 'workflows:get-session',
  WORKFLOWS_APPLY_SESSION: 'workflows:apply-session',
  WORKFLOWS_DETACH_SESSION: 'workflows:detach-session',
  WORKFLOWS_ADVANCE_STEP: 'workflows:advance-step',
  WORKFLOWS_RESET_SESSION: 'workflows:reset-session',
  WORKFLOWS_UPDATE_SESSION_STATUS: 'workflows:update-session-status',
  WORKFLOWS_OPEN_FILE_DIALOG: 'workflows:open-file-dialog',

  // Workflow push events (main → renderer)
  EVT_WORKFLOW_STEP_COMPLETE: 'workflow:step-complete',
  EVT_WORKFLOW_STEP_START: 'workflow:step-start',
  EVT_WORKFLOW_COMPLETE: 'workflow:complete',
  EVT_WORKFLOW_FAILED: 'workflow:failed',
  EVT_WORKFLOW_HUMAN_REVIEW: 'workflow:human-review',

  // ── Native Agent Engine (NAE) — invoke channels ─────────────────────────
  NAE_QUERY: 'nae:query',
  NAE_SEND_SIGNAL: 'nae:send-signal',
  NAE_CANCEL: 'nae:cancel',
  NAE_STATUS: 'nae:status',
  NAE_RESTART: 'nae:restart',
  NAE_SET_MODE: 'nae:set-mode',
  NAE_RESET_SESSION: 'nae:reset-session',

  // ── Native Agent Engine (NAE) — push event channels (main → renderer) ──
  EVT_NAE_CHUNK: 'nae:chunk',
  EVT_NAE_STATUS: 'nae:status-update',
  EVT_NAE_FINAL: 'nae:final',
  EVT_NAE_ERROR: 'nae:error',
  EVT_NAE_WARNING: 'nae:warning',
  EVT_NAE_STATUS_CHANGE: 'nae:status-change',
  EVT_NAE_ACTIVE_QUERIES: 'nae:active-queries',
  EVT_NAE_TOOL_CALL: 'nae:tool-call',
  EVT_NAE_TOOL_RESULT: 'nae:tool-result',
  EVT_NAE_SUB_AGENT: 'nae:sub-agent',
  EVT_NAE_AGENT_PLAN: 'nae:agent-plan',
  EVT_NAE_AGENT_STATE: 'nae:agent-state',
  EVT_NAE_TOKEN_BUDGET: 'nae:token-budget',
  EVT_NAE_PLOT: 'nae:plot',
  // ── NAE Document Generation ───────────────────────────────────────────────
  EVT_NAE_FILE_READY: 'nae:file-ready',
  EVT_NAE_CITATION_VERIFICATION: 'nae:citation-verification',
  NAE_READ_FILE: 'nae:read-file',
  NAE_OPEN_FILE: 'nae:open-file',
  NAE_PPTX_SLIDES: 'nae:pptx-slides',
  NAE_XLSX_HTML: 'nae:xlsx-html',

  // ── Boards ────────────────────────────────────────────────────────────────
  BOARDS_LIST: 'boards:list',
  BOARDS_GET: 'boards:get',
  BOARDS_CREATE: 'boards:create',
  BOARDS_UPDATE: 'boards:update',
  BOARDS_DELETE: 'boards:delete',
  BOARDS_EXPORT: 'boards:export',
  BOARDS_IMPORT: 'boards:import',
  BOARDS_DUPLICATE: 'boards:duplicate',
  BOARDS_LIST_VERSIONS: 'boards:list-versions',
  BOARDS_RESTORE_VERSION: 'boards:restore-version',
  BOARDS_PRUNE_VERSIONS: 'boards:prune-versions',
  // Board sources
  BOARD_SOURCES_LIST: 'board-sources:list',
  BOARD_SOURCES_ADD: 'board-sources:add',
  BOARD_SOURCES_UPDATE: 'board-sources:update',
  BOARD_SOURCES_REMOVE: 'board-sources:remove',
  BOARD_SOURCES_TEST: 'board-sources:test',
  BOARD_SOURCES_DISCOVER_SCHEMA: 'board-sources:discover-schema',
  // Board schedule
  BOARD_SCHEDULE_GET: 'board-schedule:get',
  BOARD_SCHEDULE_SET: 'board-schedule:set',
  BOARD_REFRESH_TRIGGER: 'board-refresh:trigger',
  BOARD_REFRESH_STATUS: 'board-refresh:status',
  // Board cache
  BOARD_CACHE_QUERY: 'board-cache:query',
  BOARD_CACHE_SCHEMA: 'board-cache:schema',
  // Board Q&A
  BOARD_QA_HISTORY: 'board-qa:history',
  BOARD_QA_ASK: 'board-qa:ask',
  // Board NL builder
  BOARD_GENERATE_SPEC: 'board:generate-spec',
  // Board session
  BOARD_APPLY_SESSION: 'board:apply-session',
  BOARD_DETACH_SESSION: 'board:detach-session',
  BOARD_GET_SESSION: 'board:get-session',
  // Board settings
  BOARD_SETTINGS_GET: 'board:settings:get',
  BOARD_SETTINGS_SAVE: 'board:settings:save',
  // Board events
  EVT_BOARD_REFRESH_COMPLETE: 'board:refresh-complete',
  EVT_BOARD_REFRESH_PROGRESS: 'board:refresh-progress',
  EVT_BOARD_SPEC_GENERATED: 'board:spec-generated',
  EVT_BOARD_QA_CHUNK: 'board-qa:chunk',
  EVT_BOARD_QA_FINAL: 'board-qa:final',
} as const

// ─── Keyboard shortcuts ───────────────────────────────────────────────────────
export const SHORTCUTS = {
  NEW_CHAT: 'CmdOrCtrl+N',
  UPLOAD_FILE: 'CmdOrCtrl+U',
  TOGGLE_CONSOLE: 'CmdOrCtrl+`',
  OPEN_SETTINGS: 'CmdOrCtrl+,',
  TOGGLE_DOCS_PANEL: 'CmdOrCtrl+D',
  FOCUS_INPUT: 'CmdOrCtrl+L',
  QUIT: 'CmdOrCtrl+Q',
  VIEW_ACTIVITY: 'CmdOrCtrl+4',
} as const

// ─── Theme CSS class ─────────────────────────────────────────────────────────
export const THEME_CLASS = {
  dark: 'dark',
  light: 'light',
  system: 'system',
} as const

// ─── Available Bedrock models ─────────────────────────────────────────────────
export const BEDROCK_MODELS = [
  {
    id: 'eu.anthropic.claude-sonnet-4-20250514-v1:0',
    name: 'Claude Sonnet 4 (EU)',
    provider: 'Anthropic',
  },
  {
    id: 'us.anthropic.claude-sonnet-4-20250514-v1:0',
    name: 'Claude Sonnet 4 (US)',
    provider: 'Anthropic',
  },
  {
    id: 'eu.anthropic.claude-3-5-sonnet-20241022-v2:0',
    name: 'Claude Sonnet 3.5 v2 (EU)',
    provider: 'Anthropic',
  },
  {
    id: 'anthropic.claude-3-5-sonnet-20241022-v2:0',
    name: 'Claude Sonnet 3.5 v2',
    provider: 'Anthropic',
  },
  {
    id: 'eu.anthropic.claude-3-5-haiku-20241022-v1:0',
    name: 'Claude Haiku 3.5 (EU) — Fast',
    provider: 'Anthropic',
  },
  {
    id: 'anthropic.claude-3-5-haiku-20241022-v1:0',
    name: 'Claude Haiku 3.5 — Fast',
    provider: 'Anthropic',
  },
] as const

export const AWS_REGIONS = [
  'us-east-1',
  'us-west-2',
  'eu-west-1',
  'eu-central-1',
  'ap-northeast-1',
  'ap-southeast-1',
  'ap-southeast-2',
] as const

// ─── Eval Framework ───────────────────────────────────────────────────────────

export const EVAL_DB_FILENAME = 'evals.db'
export const EVAL_DB_BAK_FILENAME = 'evals.db.bak'

export const EVAL_IPC = {
  // Invoke channels (renderer → main)
  EVAL_CREATE: 'eval:create',
  EVAL_UPDATE: 'eval:update',
  EVAL_ARCHIVE: 'eval:archive',
  EVAL_TEST: 'eval:test',
  EVAL_LIST: 'eval:list',
  EVAL_GET: 'eval:get',
  RESULTS_QUERY: 'eval:results:query',
  RESULTS_RUN: 'eval:results:run',
  RUNS_LIST: 'eval:runs:list',
  RUNS_SUMMARIES: 'eval:runs:summaries',
  RUNS_DELETE: 'eval:runs:delete',
  RESULTS_EXPORT: 'eval:results:export',
  RESULTS_HUMAN_REVIEW: 'eval:results:human-review',
  PROFILES_LIST: 'eval:profiles:list',
  PROFILES_CREATE: 'eval:profiles:create',
  PROFILES_UPDATE: 'eval:profiles:update',
  PROFILES_DELETE: 'eval:profiles:delete',
  SETTINGS_GET: 'eval:settings:get',
  SETTINGS_SAVE: 'eval:settings:save',
  CLEANUP_NOW: 'eval:cleanup:now',
  WORKERS_PAUSE: 'eval:workers:pause',
  WORKERS_RESUME: 'eval:workers:resume',
  WORKERS_STATUS: 'eval:workers:status',
  AB_COMPARE: 'eval:ab:compare',
  // Structured logging
  LOGGING_CLEANUP: 'logging:cleanup',
  LOGGING_CLEAR: 'logging:clear',
  // Push events (main → renderer)
  EVT_WORKER_STATUS: 'eval:worker:status',
  EVT_EVAL_COMPLETE: 'eval:complete',
  EVT_THROTTLE_STATUS: 'eval:throttle:status',
} as const

// ─── Model Context Window Registry ───────────────────────────────────────────
// Maps model ID patterns to their maximum context window size (in tokens) and
// the output token reserve that must be subtracted to determine available input
// budget. Safety margin (15%) is applied by the ContextBudgetGate at runtime.

export interface ModelContextSpec {
  /** Maximum total tokens (input + output) the model accepts */
  maxTokens: number
  /** Tokens reserved for generation output (subtracted from maxTokens for input budget) */
  outputReserve: number
}

export const MODEL_CONTEXT_REGISTRY: Record<string, ModelContextSpec> = {
  // ── Anthropic (via Bedrock or direct) ───────────────────────────────────
  // Claude 4.6 / 4.5 / 4 family (all 200K context)
  'claude-opus-4-6': { maxTokens: 200_000, outputReserve: 16_384 },
  'claude-opus-4-5': { maxTokens: 200_000, outputReserve: 16_384 },
  'claude-sonnet-4-6': { maxTokens: 200_000, outputReserve: 16_384 },
  'claude-sonnet-4-5': { maxTokens: 200_000, outputReserve: 16_384 },
  'claude-sonnet-4': { maxTokens: 200_000, outputReserve: 8_192 },
  'claude-haiku-4': { maxTokens: 200_000, outputReserve: 8_192 },
  'claude-3-5-sonnet': { maxTokens: 200_000, outputReserve: 8_192 },
  'claude-3-5-haiku': { maxTokens: 200_000, outputReserve: 8_192 },
  'claude-3-opus': { maxTokens: 200_000, outputReserve: 4_096 },

  // ── OpenAI ──────────────────────────────────────────────────────────────
  // GPT-5 family
  'gpt-5': { maxTokens: 256_000, outputReserve: 32_768 },
  'gpt-5-mini': { maxTokens: 128_000, outputReserve: 16_384 },
  // GPT-4.1 family (latest GPT-4 generation)
  'gpt-4.1': { maxTokens: 1_000_000, outputReserve: 32_768 },
  'gpt-4.1-mini': { maxTokens: 1_000_000, outputReserve: 32_768 },
  'gpt-4.1-nano': { maxTokens: 1_000_000, outputReserve: 32_768 },
  // GPT-4o family
  'gpt-4o': { maxTokens: 128_000, outputReserve: 16_384 },
  'gpt-4o-mini': { maxTokens: 128_000, outputReserve: 16_384 },
  // o-series reasoning models
  o3: { maxTokens: 200_000, outputReserve: 100_000 },
  'o3-mini': { maxTokens: 200_000, outputReserve: 65_536 },
  'o3-pro': { maxTokens: 200_000, outputReserve: 100_000 },
  'o4-mini': { maxTokens: 200_000, outputReserve: 65_536 },
  o1: { maxTokens: 200_000, outputReserve: 32_768 },
  'o1-pro': { maxTokens: 200_000, outputReserve: 32_768 },
  'o1-mini': { maxTokens: 128_000, outputReserve: 16_384 },

  // ── Ollama / Open-Weight (conservative defaults — overridden via /api/show) ─
  // Llama 4 family
  llama4: { maxTokens: 1_000_000, outputReserve: 8_192 },
  'llama4-maverick': { maxTokens: 1_000_000, outputReserve: 8_192 },
  'llama4-scout': { maxTokens: 1_000_000, outputReserve: 8_192 },
  // Llama 3 family
  'llama3.3': { maxTokens: 131_072, outputReserve: 4_096 },
  'llama3.2': { maxTokens: 131_072, outputReserve: 4_096 },
  'llama3.1': { maxTokens: 131_072, outputReserve: 4_096 },
  // Gemma 4 (Google)
  gemma4: { maxTokens: 128_000, outputReserve: 8_192 },
  gemma3: { maxTokens: 128_000, outputReserve: 8_192 },
  gemma2: { maxTokens: 8_192, outputReserve: 2_048 },
  // Mistral family
  'mistral-large': { maxTokens: 128_000, outputReserve: 8_192 },
  'mistral-small': { maxTokens: 128_000, outputReserve: 8_192 },
  mistral: { maxTokens: 32_768, outputReserve: 2_048 },
  // Qwen family
  qwen3: { maxTokens: 131_072, outputReserve: 8_192 },
  'qwen2.5': { maxTokens: 131_072, outputReserve: 4_096 },
  // DeepSeek
  'deepseek-r1': { maxTokens: 131_072, outputReserve: 8_192 },
  'deepseek-v3': { maxTokens: 131_072, outputReserve: 8_192 },
  // Phi (Microsoft)
  'phi-4': { maxTokens: 16_384, outputReserve: 4_096 },
  'phi-3': { maxTokens: 128_000, outputReserve: 4_096 },
  // Command R (Cohere)
  'command-r': { maxTokens: 128_000, outputReserve: 4_096 },

  // ── Fallback (used when model ID doesn't match any prefix) ─────────────
  _default: { maxTokens: 32_768, outputReserve: 4_096 },
}

/**
 * Look up the context spec for a model ID.
 * Uses prefix matching: 'eu.anthropic.claude-sonnet-4-20250514-v1:0' matches 'claude-sonnet-4'.
 */
export function getModelContextSpec(modelId: string): ModelContextSpec {
  if (!modelId) return MODEL_CONTEXT_REGISTRY['_default']

  const normalised = modelId.toLowerCase()
  // Try exact match first
  if (MODEL_CONTEXT_REGISTRY[normalised]) {
    return MODEL_CONTEXT_REGISTRY[normalised]
  }
  // Try prefix/substring match (handles bedrock ARN-style IDs)
  for (const [pattern, spec] of Object.entries(MODEL_CONTEXT_REGISTRY)) {
    if (pattern === '_default') continue
    if (normalised.includes(pattern)) return spec
  }
  return MODEL_CONTEXT_REGISTRY['_default']
}

// ─── Context Budget Constants ─────────────────────────────────────────────────
/** Safety margin applied on top of model limit (accounts for token estimation inaccuracy) */
export const CONTEXT_BUDGET_SAFETY_MARGIN = 0.85
/** When workflow accumulated output exceeds this fraction of available budget, compress prior steps */
export const WORKFLOW_COMPRESS_THRESHOLD = 0.3
/** Chunk size for BM25 context selection (characters) */
export const CONTEXT_SELECTOR_CHUNK_SIZE = 8_000
/** Overlap between adjacent chunks (characters) */
export const CONTEXT_SELECTOR_CHUNK_OVERLAP = 200
