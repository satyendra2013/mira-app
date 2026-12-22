/**
 * End-to-end typed IPC contract.
 * All channel names and payload types between main and renderer.
 */

import type {
  Session,
  Message,
  Document,
  RLMStatusInfo,
  ConsoleLogEntry,
  AwsCredentials,
  AwsCredentialStatus,
  AwsTestResult,
  ApiToken,
  AppSettings,
  IpcResult,
  IterationUpdate,
  DocumentParseStatus,
  NativeAgentStatusInfo,
  NaeFinalPayload,
  NaeErrorPayload,
  NaeChunkPayload,
  NaeToolCallPayload,
  NaeToolResultPayload,
  NaeSubAgentPayload,
  NaeFileReadyPayload,
  NaePlotPayload,
  NaePptxSlide,
  TokenBudgetInfo,
  NaeAgentPlanPayload,
  NaeAgentStatePayload,
} from './types'
import type {
  McpServerConfig,
  McpStatusInfo,
  McpToolInfo,
  McpSecretEntry,
  McpSecretEntryWithValue,
  SessionMcpLink,
} from './mcp-types'
import type {
  Skill,
  SkillVersion,
  SkillModelOverrides,
  SkillCategory,
  SkillScope,
  Workflow,
  WorkflowStep,
  WorkflowVersion,
  SessionWorkflow,
  WorkflowTrigger,
  OutputFormat,
  OnSuccess,
  OnFailure,
} from './skill-types'
import type {
  Board,
  BoardVersion,
  BoardSpec,
  BoardSource,
  BoardSourceType,
  BoardSchedule,
  BoardQA,
  BoardSettings,
  LayoutItem,
  ColumnSchema,
  CadenceType,
  CacheMode,
} from './board-types'
import type {
  EvalDefinition,
  EvalRun,
  EvalResult,
  AggregatedScore,
  EvalProfile,
  RunSummary,
  WorkerStatus,
  EvalCompletePayload,
  EvalThrottleStatus,
  EvalResultsFilter,
  EvalExportOptions,
} from './eval-types'

// ─── Usage tracking types ─────────────────────────────────────────────────────

export interface UsageSummaryResult {
  totalCost: number
  totalQueries: number
  totalTokens: number
  avgCostPerQuery: number
  changeVsPrev: number
}

export interface UsageDailyTrendPoint {
  date: string
  cost: number
  queries: number
  tokens: number
}

export interface UsageDimensionEntry {
  key: string
  cost: number
  queries: number
  tokens: number
  pct: number
}

export interface UsageSessionCostEntry {
  sessionId: string
  sessionName: string
  date: number
  messages: number
  tokens: number
  cost: number
}

export interface UsageMessageCostEntry {
  timestamp: number
  modelId: string
  inputTokens: number
  outputTokens: number
  cost: number
  latencyMs: number
  messageSnippet?: string
}

export interface UsageRecentEvent {
  id: string
  timestamp: number
  feature: string
  provider: string
  modelId: string
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cost: number
  latencyMs: number
  sessionId: string
}

// ─── Invoke channels (renderer → main) ────────────────────────────────────────

export interface IpcInvokeMap {
  // Native dialogs
  'dialog:confirm': [{ message: string; detail?: string }, boolean]

  // Sessions
  'sessions:list': [void, Session[]]
  'sessions:get': [{ id: string }, Session]
  'sessions:create': [{ title?: string }, Session]
  'sessions:update': [{ id: string; title?: string; pinned?: boolean }, Session]
  'sessions:delete': [{ id: string }, void]

  // Messages
  'messages:list': [{ sessionId: string }, Message[]]
  'messages:add': [{ sessionId: string; message: Omit<Message, 'id'> }, Message]
  'messages:delete': [{ id: string }, void]
  'messages:update-metadata': [{ id: string; metadata: Record<string, unknown> }, void]

  // RLM
  'rlm:query': [
    { queryId: string; sessionId: string; prompt: string; restartWorkflow?: boolean },
    void,
  ]
  'rlm:cancel': [{ queryId: string }, void]
  'rlm:status': [void, RLMStatusInfo]
  'rlm:restart': [void, void]

  // Documents
  'documents:list': [void, Document[]]
  'documents:list-session': [{ sessionId: string }, { documentId: string; active: boolean }[]]
  'documents:upload': [
    {
      filePath?: string
      filename: string
      mimeType: string
      size: number
    },
    Document,
  ]
  'documents:remove': [{ id: string }, void]
  'documents:get-chunk': [
    { filename: string; chunkIndex: number },
    { content: string; charStart: number; charEnd: number } | null,
  ]
  'documents:toggle-session': [
    {
      documentId: string
      sessionId: string
      active: boolean
    },
    void,
  ]

  // Credentials – AWS
  'credentials:aws-status': [void, AwsCredentialStatus]
  'credentials:save-aws': [AwsCredentials, void]
  'credentials:clear-aws': [void, void]
  'credentials:test-aws': [void, AwsTestResult]

  // Credentials – Tokens
  'credentials:list-tokens': [void, ApiToken[]]
  'credentials:save-token': [
    { label: string; envVar: string; value: string; description?: string },
    ApiToken,
  ]
  'credentials:delete-token': [{ id: string }, void]
  'credentials:encryption-available': [void, boolean]

  // MCP Servers
  'mcp:list': [void, McpServerConfig[]]
  'mcp:add': [
    {
      name: string
      transport: 'stdio' | 'sse'
      command?: string
      args?: string[]
      url?: string
      isGlobal: boolean
      isEnabled?: boolean
    },
    McpServerConfig,
  ]
  'mcp:update': [
    {
      id: string
      name?: string
      transport?: 'stdio' | 'sse'
      command?: string
      args?: string[]
      url?: string
      isGlobal?: boolean
      isEnabled?: boolean
    },
    McpServerConfig,
  ]
  'mcp:remove': [{ id: string }, void]
  'mcp:toggle': [{ id: string; enabled: boolean }, void]
  'mcp:test': [{ config: McpServerConfig }, { tools: McpToolInfo[]; error?: string }]
  'mcp:list-session': [{ sessionId: string }, SessionMcpLink[]]
  'mcp:toggle-session': [{ serverId: string; sessionId: string; active: boolean }, void]
  'mcp:list-tools': [{ serverIds: string[] }, McpToolInfo[]]
  'mcp:save-secrets': [{ serverId: string; secrets: McpSecretEntryWithValue[] }, void]
  'mcp:delete-secrets': [{ serverId: string }, void]
  'mcp:list-secret-keys': [{ serverId: string }, McpSecretEntry[]]

  // Skills
  'skills:prune-versions': [{ skillId: string; keepCount?: number }, void]
  'workflows:prune-versions': [{ workflowId: string; keepCount?: number }, void]
  'eval:cleanup:now': [Record<string, never>, { deleted: number; newSizeBytes: number }]
  'eval:runs:delete': [{ runId: string }, void]
  'skills:list': [void, Skill[]]
  'skills:get': [{ id: string }, Skill]
  'skills:create': [
    {
      name: string
      description?: string
      category?: SkillCategory
      icon?: string
      color?: string
      instructions?: string
      modelOverrides?: Partial<SkillModelOverrides>
      mcpAllowlist?: string[]
      documentTemplates?: string[]
      scope?: SkillScope
    },
    Skill,
  ]
  'skills:update': [
    {
      id: string
      name?: string
      description?: string
      category?: SkillCategory
      icon?: string
      color?: string
      instructions?: string
      modelOverrides?: Partial<SkillModelOverrides>
      mcpAllowlist?: string[]
      documentTemplates?: string[]
      scope?: SkillScope
      isEnabled?: boolean
    },
    Skill,
  ]
  'skills:delete': [{ id: string }, void]
  'skills:list-versions': [{ skillId: string }, SkillVersion[]]
  'skills:restore-version': [{ skillId: string; version: number }, Skill]
  'skills:export': [{ id: string }, string]
  'skills:import': [{ json: string }, Skill]
  'skills:duplicate': [{ id: string }, Skill]
  'skills:get-session': [{ sessionId: string }, Skill | null]
  'skills:apply-session': [{ sessionId: string; skillId: string }, void]
  'skills:detach-session': [{ sessionId: string }, void]

  // Workflows
  'workflows:list': [void, Workflow[]]
  'workflows:get': [{ id: string }, Workflow]
  'workflows:create': [
    {
      name: string
      description?: string
      skillId?: string | null
      trigger?: WorkflowTrigger
    },
    Workflow,
  ]
  'workflows:update': [
    {
      id: string
      name?: string
      description?: string
      skillId?: string | null
      trigger?: WorkflowTrigger
      isEnabled?: boolean
      tags?: string[]
    },
    Workflow,
  ]
  'workflows:delete': [{ id: string }, void]
  'workflows:add-step': [
    {
      workflowId: string
      name: string
      description?: string
      promptTemplate?: string
      outputFormat?: OutputFormat
      onSuccess?: OnSuccess
      onFailure?: OnFailure
    },
    WorkflowStep,
  ]
  'workflows:update-step': [
    {
      stepId: string
      name?: string
      description?: string
      promptTemplate?: string
      outputFormat?: OutputFormat
      onSuccess?: OnSuccess
      onFailure?: OnFailure
    },
    WorkflowStep,
  ]
  'workflows:delete-step': [{ stepId: string }, void]
  'workflows:reorder-steps': [{ workflowId: string; orderedIds: string[] }, void]
  'workflows:list-versions': [{ workflowId: string }, WorkflowVersion[]]
  'workflows:restore-version': [{ workflowId: string; version: number }, Workflow]
  'workflows:export': [{ id: string }, string]
  'workflows:import': [{ json: string }, Workflow]
  'workflows:duplicate': [{ id: string }, Workflow]
  'workflows:get-session': [{ sessionId: string }, SessionWorkflow | null]
  'workflows:apply-session': [{ sessionId: string; workflowId: string }, void]
  'workflows:detach-session': [{ sessionId: string }, void]
  'workflows:advance-step': [{ sessionId: string }, SessionWorkflow]
  'workflows:reset-session': [{ sessionId: string }, SessionWorkflow | null]
  'workflows:update-session-status': [{ sessionId: string; status: string }, void]
  'skills:open-file-dialog': [void, string | null]
  'workflows:open-file-dialog': [void, string | null]

  // Evals — definitions
  'eval:create': [Omit<EvalDefinition, 'id' | 'createdAt' | 'updatedAt'>, EvalDefinition]
  'eval:update': [{ id: string } & Partial<EvalDefinition>, EvalDefinition]
  'eval:archive': [{ id: string }, void]
  'eval:list': [{ profileId?: string; activeOnly?: boolean } | void, EvalDefinition[]]
  'eval:get': [{ id: string }, EvalDefinition | null]
  'eval:test': [
    { defId: string; sample: { input: string; expectedOutput?: string } },
    {
      passed: boolean
      score: number
      reasoning?: string
      detail?: string
      errorMessage?: string
      durationMs: number
    },
  ]
  // Evals — results
  'eval:results:query': [EvalResultsFilter, EvalResult[]]
  'eval:results:run': [{ runId: string }, EvalRun | null]
  'eval:results:export': [EvalExportOptions, string]
  'eval:results:human-review': [
    { resultId: string; humanScore: number; humanComment?: string; profileId?: string },
    void,
  ]
  // Evals — profiles
  'eval:profiles:list': [void, EvalProfile[]]
  'eval:profiles:create': [Omit<EvalProfile, 'id' | 'createdAt'>, EvalProfile]
  'eval:profiles:update': [{ id: string } & Partial<EvalProfile>, EvalProfile]
  'eval:profiles:delete': [{ id: string }, void]
  // Evals — settings
  'eval:settings:get': [void, Record<string, unknown>]
  'eval:settings:save': [Record<string, unknown>, void]
  // Structured run logging
  'logging:cleanup': [void, { deleted: number; freedBytes: number }]
  'logging:clear': [void, { deletedBytes: number }]
  // Evals — workers
  'eval:workers:pause': [void, { ok: boolean; data: null }]
  'eval:workers:resume': [void, { ok: boolean; data: null }]
  'eval:workers:status': [void, WorkerStatus]
  // Evals — aggregated scores
  'eval:scores:run': [{ runId: string }, AggregatedScore | null]
  // Evals — run lists
  'eval:runs:list': [{ limit?: number }, EvalRun[]]
  'eval:runs:summaries': [{ limit?: number }, RunSummary[]]
  // Evals — A/B comparison
  'eval:ab:compare': [import('./eval-types').ABConfig, import('./eval-types').ABResult]

  // Settings
  'settings:get': [void, AppSettings]
  'settings:save': [AppSettings, AppSettings]

  // ── Native Agent Engine (NAE) ─────────────────────────────────────────────
  'nae:query': [
    {
      queryId: string
      sessionId: string
      query: string
      context?: string
      skillInstructions?: string
      forceMode?: string
      documentPaths?: string[]
      restartWorkflow?: boolean
      implicitSignals?: Array<Record<string, unknown>>
    },
    void,
  ]
  'nae:send-signal': [{ sessionId: string; signals: Array<Record<string, unknown>> }, void]
  'nae:cancel': [{ queryId: string }, void]
  'nae:status': [void, NativeAgentStatusInfo]
  'nae:restart': [void, void]
  'nae:set-mode': [{ mode: 'single' | 'multi' | 'auto' }, void]
  'nae:reset-session': [{ sessionId: string }, void]

  // ── NAE Document Generation ─────────────────────────────────────────────
  /** Read a generated file by opaque fileId — returns base64-encoded content */
  'nae:read-file': [{ fileId: string }, { data: string }]
  /** Open a generated file in the OS default app (shell.openPath) */
  'nae:open-file': [{ fileId: string }, void]
  /** Convert a PPTX to SVG slides — returns one SVG per slide.
   *  Accepts either fileId (live session) or data (base64 bytes, for persistence after restart) */
  'nae:pptx-slides': [{ fileId: string }, { slides: NaePptxSlide[] }]
  /** Convert an XLSX to HTML tables (one per sheet) via Python/openpyxl */
  'nae:xlsx-html': [{ fileId: string }, { sheets: { name: string; html: string }[] }]

  // ── Boards ────────────────────────────────────────────────────────────────
  'boards:list': [void, Board[]]
  'boards:get': [{ id: string }, Board]
  'boards:create': [
    {
      name: string
      description?: string
      spec: BoardSpec
      layout?: LayoutItem[]
      tags?: string[]
    },
    Board,
  ]
  'boards:update': [
    {
      id: string
      name?: string
      description?: string
      spec?: BoardSpec
      layout?: LayoutItem[]
      tags?: string[]
      forceVersion?: boolean
    },
    Board,
  ]
  'boards:delete': [{ id: string }, void]
  'boards:export': [{ id: string }, string]
  'boards:import': [{ json: string }, Board]
  'boards:duplicate': [{ id: string }, Board]
  'boards:list-versions': [{ boardId: string }, BoardVersion[]]
  'boards:restore-version': [{ boardId: string; version: number }, Board]
  'boards:prune-versions': [{ boardId: string; keepCount?: number }, void]

  // Board sources
  'board-sources:list': [{ boardId: string }, BoardSource[]]
  'board-sources:add': [
    {
      boardId: string
      sourceType: BoardSourceType
      config?: Record<string, unknown>
      copySecretsFrom?: string
      query?: string
      alias: string
      schemaHint?: ColumnSchema[]
      cacheMode?: CacheMode
    },
    BoardSource,
  ]
  'board-sources:remove': [{ sourceId: string }, void]
  'board-sources:update': [
    {
      sourceId: string
      updates: Partial<{
        config: Record<string, unknown>
        query: string
        alias: string
        cacheMode: CacheMode
      }>
    },
    void,
  ]
  'board-sources:test': [
    { sourceId: string },
    { ok: boolean; rowCount?: number; schema?: ColumnSchema[]; error?: string },
  ]
  'board-sources:discover-schema': [{ sourceId: string }, ColumnSchema[]]

  // Board schedule
  'board-schedule:get': [{ boardId: string }, BoardSchedule | null]
  'board-schedule:set': [
    { boardId: string; cadenceType: CadenceType; cadenceExpr: string; isEnabled?: boolean },
    BoardSchedule,
  ]
  'board-refresh:trigger': [{ boardId: string }, void]
  'board-refresh:status': [
    { boardId: string },
    { status: string; lastRefresh?: string; nextRefresh?: string },
  ]

  // Board cache
  'board-cache:query': [
    { boardId: string; sql: string },
    { columns: string[]; rows: unknown[][]; rowCount: number },
  ]
  'board-cache:schema': [{ boardId: string; alias: string }, ColumnSchema[]]

  // Board Q&A
  'board-qa:history': [{ boardId: string; limit?: number }, BoardQA[]]
  'board-qa:ask': [{ boardId: string; sessionId: string; question: string }, void]
  // Board NL builder
  'board:generate-spec': [{ prompt: string; boardId?: string; sessionId: string }, void]

  // Board session binding
  'board:apply-session': [{ sessionId: string; boardId: string }, void]
  'board:detach-session': [{ sessionId: string }, void]
  'board:get-session': [{ sessionId: string }, Board | null]

  // Board settings
  'board:settings:get': [void, BoardSettings]
  'board:settings:save': [BoardSettings, void]

  // Usage tracking
  'usage:get-summary': [{ period?: string }, UsageSummaryResult]
  'usage:get-daily-trend': [{ period?: string }, UsageDailyTrendPoint[]]
  'usage:get-by-feature': [{ period?: string }, UsageDimensionEntry[]]
  'usage:get-by-model': [{ period?: string }, UsageDimensionEntry[]]
  'usage:get-token-split': [
    { period?: string },
    { date: string; inputTokens: number; outputTokens: number }[],
  ]
  'usage:get-session-costs': [{ period?: string; feature?: string }, UsageSessionCostEntry[]]
  'usage:get-session-detail': [{ sessionId: string }, UsageMessageCostEntry[]]
  'usage:get-recent-events': [{ limit?: number }, UsageRecentEvent[]]
  'usage:get-session-cost': [{ sessionId: string }, number]
  'usage:export-csv': [{ period?: string }, string]
  'usage:list-model-pricing': [
    Record<string, never>,
    { provider: string; modelId: string; inputPer1m: number; outputPer1m: number }[],
  ]
  'usage:upsert-model-pricing': [
    { provider: string; modelId: string; inputPer1m: number; outputPer1m: number },
    void,
  ]
  'usage:delete-model-pricing': [{ provider: string; modelId: string }, void]
  'usage:list-used-models': [Record<string, never>, { provider: string; modelId: string }[]]

  // App
  'app:open-logs': [void, void]
  'app:get-version': [void, string]
  'app:check-update': [void, { hasUpdate: boolean; version?: string }]
  'app:reset-data': [void, void]
}

// ─── Event channels (main → renderer) ─────────────────────────────────────────

export interface IpcEventMap {
  'rlm:iteration': IterationUpdate
  'rlm:final': {
    queryId: string
    sessionId: string
    content: string
    usage?: { inputTokens: number; outputTokens: number }
  }
  'rlm:error': { queryId: string; sessionId: string; error: string; code?: string }
  'rlm:warning': { queryId: string; message: string }
  'rlm:status-change': RLMStatusInfo
  /** List of currently in-flight queries — emitted on every start/stop. */
  'rlm:active-queries': Array<{ queryId: string; sessionId: string }>
  'console:log': ConsoleLogEntry
  'document:parse-progress': {
    documentId: string
    status: DocumentParseStatus
    chunkCount?: number
    error?: string
  }
  'app:update-available': { version: string }
  'app:deep-link': { action: string; payload?: unknown }
  'mcp:status-change': McpStatusInfo
  'workflow:step-start': {
    sessionId: string
    queryId: string
    stepOrder: number
  }
  'workflow:step-complete': {
    sessionId: string
    queryId: string
    stepId: string
    stepOrder: number
    output: string
    outputFormat?: string
  }
  'workflow:complete': { sessionId: string; workflowId: string }
  'workflow:failed': { sessionId: string; stepIndex: number; reason: string }
  'workflow:human-review': {
    sessionId: string
    stepId: string
    stepOrder: number
    stepName: string
    renderedPrompt: string
  }
  // Evals — push events
  'eval:worker:status': WorkerStatus
  'eval:complete': EvalCompletePayload
  'eval:throttle:status': EvalThrottleStatus

  // ── Native Agent Engine (NAE) — push events ─────────────────────────────
  'nae:chunk': NaeChunkPayload
  'nae:final': NaeFinalPayload
  'nae:error': NaeErrorPayload
  'nae:plot': NaePlotPayload
  'nae:warning': { sessionId: string; queryId: string; message: string }
  'nae:citation-verification': {
    sessionId: string
    queryId: string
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
  'nae:status-change': NativeAgentStatusInfo
  'nae:active-queries': Array<{ queryId: string; sessionId: string }>
  'nae:status-update': {
    sessionId: string
    queryId: string
    status: string
    tokenBudget?: TokenBudgetInfo | null
  }
  'nae:tool-call': NaeToolCallPayload
  'nae:tool-result': NaeToolResultPayload
  'nae:sub-agent': NaeSubAgentPayload
  'nae:agent-plan': NaeAgentPlanPayload
  'nae:agent-state': NaeAgentStatePayload
  'nae:token-budget': { sessionId: string; queryId: string; budget: TokenBudgetInfo }
  /** Emitted when NAE has finished generating a document file */
  'nae:file-ready': NaeFileReadyPayload

  // ── Boards — push events ────────────────────────────────────────────────
  'board:refresh-complete': {
    boardId: string
    timestamp: number
    status: 'success' | 'error'
    error?: string
  }
  'board:refresh-progress': {
    boardId: string
    sourceAlias: string
    status: 'fetching' | 'ingesting' | 'done'
  }
  'board:spec-generated': {
    boardId: string
    spec: BoardSpec
    layout: LayoutItem[]
  }
  'board-qa:chunk': {
    boardId: string
    sessionId: string
    delta: string
  }
  'board-qa:final': BoardQA
}

// ─── Helper types ─────────────────────────────────────────────────────────────

export type IpcInvokeChannel = keyof IpcInvokeMap
export type IpcEventChannel = keyof IpcEventMap

export type IpcInvokeArgs<C extends IpcInvokeChannel> = IpcInvokeMap[C][0]
export type IpcInvokeResult<C extends IpcInvokeChannel> = IpcInvokeMap[C][1]
export type IpcEventPayload<C extends IpcEventChannel> = IpcEventMap[C]

// ─── Window API (exposed via contextBridge) ────────────────────────────────────

export interface WindowApi {
  /** Returns the full filesystem path for a File object (Electron 32+ replacement for File.path). */
  getPathForFile(file: File): string

  invoke<C extends IpcInvokeChannel>(
    channel: C,
    args?: IpcInvokeArgs<C>
  ): Promise<IpcResult<IpcInvokeResult<C>>>

  on<C extends IpcEventChannel>(
    channel: C,
    handler: (payload: IpcEventPayload<C>) => void
  ): () => void // returns unsubscribe

  off<C extends IpcEventChannel>(channel: C, handler: (payload: IpcEventPayload<C>) => void): void
}
