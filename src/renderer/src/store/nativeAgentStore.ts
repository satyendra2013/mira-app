/**
 * Zustand store for Native Agent Engine (NAE) state.
 *
 * Mirrors rlmStore.ts — additive only, zero RLM coupling.
 */

import { create } from 'zustand'
import type {
  NativeAgentStatusInfo,
  TokenBudgetInfo,
  NaeChunkPayload,
  NaeFinalPayload,
  NaeErrorPayload,
  NaeToolCallPayload,
  NaeSubAgentPayload,
  NaePlotPayload,
  NaeFileReadyPayload,
  NaeAgentPlanPayload,
  NaeAgentStatePayload,
} from '@shared/types'

// ─── Streaming state per active query ─────────────────────────────────────────

/** A nested tool event owned by a sub-agent step */
export interface NaeSubToolEvent {
  type: 'tool_call' | 'tool_result'
  toolName: string
  input?: string // JSON string
  output?: string // result text
  ts: number
}

/** A single activity step shown in the NAE reasoning panel */
export interface NaeStep {
  type: 'thinking' | 'tool_call' | 'tool_result' | 'compacting' | 'summarising' | 'sub_agent'
  label: string
  detail?: string
  /** Full structured input (tool args as JSON string, sub-agent task description) */
  input?: string
  /** Full output / result content */
  output?: string
  ts: number
  /** Which sub-agent owns this step (for routing nested tool events) */
  agentIndex?: number
  /** Tool calls nested inside a sub_agent step */
  subToolEvents?: NaeSubToolEvent[]
}

export interface NaeQueryState {
  queryId: string
  sessionId: string
  /** Accumulated streamed text for this query */
  streamingText: string
  /** Most recent tool being called */
  currentToolName?: string
  /** Sub-agent progress */
  subAgentIndex?: number
  subAgentTotal?: number
  /** Final response — set when NAE emits 'final' */
  finalResponse?: NaeFinalPayload
  /** Error — set when NAE emits 'error' */
  error?: NaeErrorPayload
  /** Tool call log for this query */
  toolCalls: NaeToolCallPayload[]
  /** Ordered activity steps for the reasoning panel */
  steps: NaeStep[]
  /** Plots captured during execute_python calls (base64 PNG or Plotly JSON) */
  plots: Array<{ format: string; data: string }>
  /** Generated document files attached to this query (PDF/XLSX/DOCX/PPTX) */
  files: NaeFileReadyPayload[]
  /** Current task plan, if any */
  plan?: NaeAgentPlanPayload
  /** Latest agent state transition */
  currentState?: NaeAgentStatePayload
  /** Latest context truncation notice */
  truncation?: { dropped: string; budget: TokenBudgetInfo }
  /** Number of memory facts/preferences loaded for this query */
  memoryFacts?: number
  /** Welcome-back / resume notice */
  resumeNotice?: string
}

// ─── Store state ──────────────────────────────────────────────────────────────

interface NativeAgentStoreState {
  statusInfo: NativeAgentStatusInfo
  /** Most recently received token budget snapshot */
  tokenBudget: TokenBudgetInfo | null
  /** Per-query streaming state (keyed by queryId) */
  activeQueries: Map<string, NaeQueryState>
  /** True if NAE is enabled in settings */
  isEnabled: boolean

  // Setters
  setStatusInfo: (info: NativeAgentStatusInfo) => void
  setTokenBudget: (budget: TokenBudgetInfo | null) => void
  setEnabled: (enabled: boolean) => void

  // Query lifecycle
  initQuery: (sessionId: string, queryId: string) => void
  appendChunk: (payload: NaeChunkPayload) => void
  addNaeStep: (queryId: string, step: NaeStep) => void
  recordToolCall: (payload: NaeToolCallPayload) => void
  updateSubAgent: (payload: NaeSubAgentPayload) => void
  addPlot: (payload: NaePlotPayload) => void
  addFile: (payload: NaeFileReadyPayload) => void
  setPlan: (payload: NaeAgentPlanPayload) => void
  setAgentState: (payload: NaeAgentStatePayload) => void
  setTruncation: (queryId: string, info: { dropped: string; budget: TokenBudgetInfo }) => void
  setMemoryFacts: (queryId: string, count: number) => void
  setResumeNotice: (queryId: string, notice: string) => void
  setFinal: (payload: NaeFinalPayload) => void
  setError: (payload: NaeErrorPayload) => void
  clearQuery: (queryId: string) => void

  /** Returns the streaming state for the given queryId, or undefined */
  getQueryState: (queryId: string) => NaeQueryState | undefined
}

const MAX_TOOL_CALLS_PER_QUERY = 50

export const useNativeAgentStore = create<NativeAgentStoreState>((set, get) => ({
  statusInfo: { status: 'not-started' },
  tokenBudget: null,
  activeQueries: new Map(),
  isEnabled: true,

  setStatusInfo: (statusInfo) => set({ statusInfo }),
  setTokenBudget: (tokenBudget) => set({ tokenBudget }),
  setEnabled: (isEnabled) => set({ isEnabled }),

  initQuery: (sessionId, queryId) =>
    set((state) => {
      const next = new Map(state.activeQueries)
      next.set(queryId, {
        queryId,
        sessionId,
        streamingText: '',
        toolCalls: [],
        steps: [],
        plots: [],
        files: [],
      })
      return { activeQueries: next }
    }),

  appendChunk: ({ queryId, text }) =>
    set((state) => {
      const query = state.activeQueries.get(queryId)
      if (!query) return {}
      const next = new Map(state.activeQueries)
      next.set(queryId, { ...query, streamingText: query.streamingText + text })
      return { activeQueries: next }
    }),

  addNaeStep: (queryId, step) =>
    set((state) => {
      const query = state.activeQueries.get(queryId)
      if (!query) return {}
      const next = new Map(state.activeQueries)

      // Sub-agent tool events: nest inside the matching sub_agent step
      if ((step.type === 'tool_call' || step.type === 'tool_result') && step.agentIndex != null) {
        const subEvent: NaeSubToolEvent = {
          type: step.type,
          toolName: step.label.replace(/.*Tool: |.*Result: /, ''),
          input: step.input,
          output: step.output,
          ts: step.ts,
        }
        const steps = query.steps.map((s) =>
          s.type === 'sub_agent' && s.agentIndex === step.agentIndex
            ? { ...s, subToolEvents: [...(s.subToolEvents ?? []), subEvent] }
            : s
        )
        next.set(queryId, { ...query, steps })
        return { activeQueries: next }
      }

      let steps: NaeStep[]
      // For sub_agent progress rows: update in-place rather than appending duplicates
      if (step.type === 'sub_agent' && step.agentIndex != null) {
        const existingIdx = query.steps.findIndex(
          (s) => s.type === 'sub_agent' && s.agentIndex === step.agentIndex
        )
        if (existingIdx !== -1) {
          steps = [...query.steps]
          // Preserve accumulated subToolEvents when updating status
          steps[existingIdx] = { ...step, subToolEvents: query.steps[existingIdx].subToolEvents }
        } else {
          steps =
            query.steps.length >= 50 ? [...query.steps.slice(1), step] : [...query.steps, step]
        }
      } else {
        // Keep at most 50 steps per query to avoid unbounded growth
        steps = query.steps.length >= 50 ? [...query.steps.slice(1), step] : [...query.steps, step]
      }

      next.set(queryId, { ...query, steps })
      return { activeQueries: next }
    }),

  recordToolCall: (payload) =>
    set((state) => {
      const query = state.activeQueries.get(payload.queryId)
      if (!query) return {}
      const next = new Map(state.activeQueries)
      const updatedCalls =
        query.toolCalls.length >= MAX_TOOL_CALLS_PER_QUERY
          ? [...query.toolCalls.slice(1), payload]
          : [...query.toolCalls, payload]
      next.set(payload.queryId, {
        ...query,
        currentToolName: payload.toolName,
        toolCalls: updatedCalls,
      })
      return { activeQueries: next }
    }),

  updateSubAgent: ({ queryId, agentIndex, agentTotal }) =>
    set((state) => {
      const query = state.activeQueries.get(queryId)
      if (!query) return {}
      const next = new Map(state.activeQueries)
      next.set(queryId, { ...query, subAgentIndex: agentIndex, subAgentTotal: agentTotal })
      return { activeQueries: next }
    }),

  addPlot: ({ queryId, format, data }) =>
    set((state) => {
      const query = state.activeQueries.get(queryId)
      if (!query) return {}
      const next = new Map(state.activeQueries)
      next.set(queryId, { ...query, plots: [...(query.plots ?? []), { format, data }] })
      return { activeQueries: next }
    }),

  addFile: (payload) =>
    set((state) => {
      const query = state.activeQueries.get(payload.queryId)
      if (!query) return {}
      const next = new Map(state.activeQueries)
      next.set(payload.queryId, { ...query, files: [...(query.files ?? []), payload] })
      return { activeQueries: next }
    }),

  setPlan: (payload) =>
    set((state) => {
      const query = state.activeQueries.get(payload.queryId)
      if (!query) return {}
      const next = new Map(state.activeQueries)
      next.set(payload.queryId, { ...query, plan: payload })
      return { activeQueries: next }
    }),

  setAgentState: (payload) =>
    set((state) => {
      const query = state.activeQueries.get(payload.queryId)
      if (!query) return {}
      const next = new Map(state.activeQueries)
      next.set(payload.queryId, { ...query, currentState: payload })
      return { activeQueries: next }
    }),

  setTruncation: (queryId, info) =>
    set((state) => {
      const query = state.activeQueries.get(queryId)
      if (!query) return {}
      const next = new Map(state.activeQueries)
      next.set(queryId, { ...query, truncation: info })
      return { activeQueries: next }
    }),

  setMemoryFacts: (queryId, count) =>
    set((state) => {
      const query = state.activeQueries.get(queryId)
      if (!query) return {}
      const next = new Map(state.activeQueries)
      next.set(queryId, { ...query, memoryFacts: count })
      return { activeQueries: next }
    }),

  setResumeNotice: (queryId, notice) =>
    set((state) => {
      const query = state.activeQueries.get(queryId)
      if (!query) return {}
      const next = new Map(state.activeQueries)
      next.set(queryId, { ...query, resumeNotice: notice })
      return { activeQueries: next }
    }),

  setFinal: (payload) =>
    set((state) => {
      const query = state.activeQueries.get(payload.queryId)
      if (!query) return {}
      const next = new Map(state.activeQueries)
      next.set(payload.queryId, { ...query, finalResponse: payload, currentToolName: undefined })
      return { activeQueries: next }
    }),

  setError: (payload) =>
    set((state) => {
      const query = state.activeQueries.get(payload.queryId)
      if (!query) return {}
      const next = new Map(state.activeQueries)
      next.set(payload.queryId, { ...query, error: payload })
      return { activeQueries: next }
    }),

  clearQuery: (queryId) =>
    set((state) => {
      const next = new Map(state.activeQueries)
      next.delete(queryId)
      return { activeQueries: next }
    }),

  getQueryState: (queryId) => get().activeQueries.get(queryId),
}))
