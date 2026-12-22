import { create } from 'zustand'
import type { Session, Message, IterationUpdate } from '@shared/types'

/**
 * QueryIDs where a "Query cancelled" message was already added optimistically
 * by the UI (ChatWindow stop button). Used in App.tsx handleRlmError to skip
 * the addMessage call when the Python CANCELLED confirmation arrives later,
 * preventing a duplicate "⏹ Query cancelled" bubble.
 */
export const optimisticallyCancelledQueryIds = new Set<string>()

/**
 * Mutable side-channel buffer for incoming iterations.
 * Accumulated here WITHOUT triggering a Zustand state update, then flushed
 * into streamingBySession in a single batched set() at most once per
 * animation frame. This prevents O(n²) React re-renders during long responses.
 */
export const pendingIterationBuffer: Record<string, IterationUpdate[]> = {}

export interface StreamingState {
  queryId: string
  iterations: IterationUpdate[]
  isStreaming: boolean
  thinkingCollapsed: boolean
  /** NAE streaming text — accumulated from nae:chunk events */
  streamText?: string
}

export interface QueuedQuery {
  queryId: string
  text: string
}

interface ChatState {
  sessions: Session[]
  currentSessionId: string | null
  messages: Message[]
  /** Per-session streaming state — keyed by sessionId. Enables true concurrent
   *  chat: each session has its own isolated streaming slot. */
  streamingBySession: Record<string, StreamingState>
  /** Per-session query queue — holds queries waiting while a session is busy. */
  queryQueue: Record<string, QueuedQuery[]>
  /** Per-session dequeued queries ready to auto-send.
   *  App.tsx fires background sessions; ChatWindow fires the active session. */
  pendingAutoSends: Array<{ sessionId: string; text: string }>
  /** Session IDs interrupted by a bridge crash or unexpected shutdown. */
  interruptedSessionIds: Set<string>
  /** Skill/workflow pre-selected via "Test in Chat" — applied when first message creates a session. */
  pendingSkillId: string | null
  pendingWorkflowId: string | null
  /** Per-session selected inference engine ('rlm' or 'nae'). Defaults to 'rlm'. */
  engineBySession: Record<string, 'rlm' | 'nae'>

  // Actions
  setSessions: (sessions: Session[]) => void
  setCurrentSession: (sessionId: string | null) => void
  setPendingSkillId: (id: string | null) => void
  setPendingWorkflowId: (id: string | null) => void
  /** Set the inference engine for a specific session. */
  setEngine: (sessionId: string, engine: 'rlm' | 'nae') => void
  setMessages: (messages: Message[]) => void
  addMessage: (message: Message) => void
  updateMessage: (messageId: string, updates: Partial<Message>) => void
  /** Start streaming for a specific session. */
  startStreaming: (sessionId: string, queryId: string) => void
  /**
   * Buffer an iteration into the side-channel WITHOUT a state update.
   * Call flushIterations() after batching to commit to React state.
   */
  addIteration: (sessionId: string, iteration: IterationUpdate) => void
  /**
   * Flush all buffered pending iterations into streamingBySession in one
   * batched Zustand set(). Should be called from a throttled RAF/timeout.
   */
  flushIterations: () => void
  /** Append a text chunk to the NAE streaming slot for a session. */
  appendStreamText: (sessionId: string, text: string) => void
  /** Stop streaming for a session. Also dequeues the next pending query if any. */
  stopStreaming: (sessionId: string, queryId?: string) => void
  updateSession: (sessionId: string, updates: Partial<Session>) => void
  removeSession: (sessionId: string) => void
  addSession: (session: Session) => void
  toggleThinkingCollapsed: (sessionId: string) => void
  /** Add a query to this session's queue (used when session is already busy). */
  enqueueQuery: (sessionId: string, entry: QueuedQuery) => void
  /** Remove and return the queued auto-send text for sessionId (if any). */
  consumeAutoSend: (sessionId: string) => string | null
  /** Mark a session as interrupted (e.g. bridge crashed mid-query). */
  markSessionInterrupted: (sessionId: string) => void
  /** Clear the interrupted flag for a session. */
  clearInterrupted: (sessionId: string) => void
  /** Stop ALL in-flight streaming (called when the bridge crashes/restarts). */
  stopAllStreaming: () => void
}

export const useChatStore = create<ChatState>((set) => ({
  sessions: [],
  currentSessionId: null,
  messages: [],
  streamingBySession: {},
  queryQueue: {},
  pendingAutoSends: [],
  interruptedSessionIds: new Set(),
  pendingSkillId: null,
  pendingWorkflowId: null,
  engineBySession: {},

  setSessions: (sessions) => set({ sessions }),
  setEngine: (sessionId, engine) =>
    set((state) => ({
      engineBySession: { ...state.engineBySession, [sessionId]: engine },
    })),
  setCurrentSession: (sessionId) => set({ currentSessionId: sessionId }),
  setPendingSkillId: (id) => set({ pendingSkillId: id }),
  setPendingWorkflowId: (id) => set({ pendingWorkflowId: id }),
  setMessages: (messages) => set({ messages }),

  addMessage: (message) =>
    set((state) => ({
      // Only add to the view buffer when this message belongs to the currently
      // viewed session. Background session messages are persisted to DB; they
      // load when the user navigates to that session.
      messages:
        message.sessionId === state.currentSessionId
          ? [...state.messages, message]
          : state.messages,
      sessions: state.sessions.map((s) => {
        if (s.id !== message.sessionId) return s
        // While a session is actively streaming, only update the lastMessage preview
        // but NOT updatedAt. This prevents the sidebar from reshuffling on every token.
        // updatedAt is flushed exactly once in stopStreaming when the response finishes.
        const isStreaming = !!state.streamingBySession[message.sessionId]?.isStreaming
        return isStreaming
          ? { ...s, lastMessage: message.content.slice(0, 80) }
          : { ...s, updatedAt: new Date().toISOString(), lastMessage: message.content.slice(0, 80) }
      }),
    })),

  updateMessage: (messageId, updates) =>
    set((state) => ({
      messages: state.messages.map((m) => (m.id === messageId ? { ...m, ...updates } : m)),
    })),

  appendStreamText: (sessionId, text) =>
    set((state) => {
      const existing = state.streamingBySession[sessionId]
      if (!existing) return state
      return {
        streamingBySession: {
          ...state.streamingBySession,
          [sessionId]: { ...existing, streamText: (existing.streamText ?? '') + text },
        },
      }
    }),

  startStreaming: (sessionId, queryId) =>
    set((state) => ({
      streamingBySession: {
        ...state.streamingBySession,
        [sessionId]: {
          queryId,
          iterations: [],
          isStreaming: true,
          thinkingCollapsed: false,
          streamText: undefined,
        },
      },
    })),

  // Buffer iteration into side-channel — NO state update, NO React re-render.
  // The caller (App.tsx handleIteration) is responsible for scheduling a
  // flushIterations() call via requestAnimationFrame so renders are batched.
  addIteration: (sessionId, iteration) => {
    if (!pendingIterationBuffer[sessionId]) {
      pendingIterationBuffer[sessionId] = []
    }
    pendingIterationBuffer[sessionId].push(iteration)
  },

  // Flush all buffered iterations into streamingBySession in a single set().
  // Called from the RAF-throttled scheduler in App.tsx.
  flushIterations: () =>
    set((state) => {
      const sessions = Object.keys(pendingIterationBuffer)
      if (sessions.length === 0) return state

      let changed = false
      const newStreamingBySession = { ...state.streamingBySession }

      for (const sessionId of sessions) {
        const buffered = pendingIterationBuffer[sessionId]
        if (!buffered || buffered.length === 0) continue
        const existing = newStreamingBySession[sessionId]
        if (!existing) {
          // Session slot was cleared (e.g. cancelled) — discard buffered items
          delete pendingIterationBuffer[sessionId]
          continue
        }
        newStreamingBySession[sessionId] = {
          ...existing,
          iterations: [...existing.iterations, ...buffered],
        }
        delete pendingIterationBuffer[sessionId]
        changed = true
      }

      return changed ? { streamingBySession: newStreamingBySession } : state
    }),

  stopStreaming: (sessionId, queryId) =>
    set((state) => {
      const existing = state.streamingBySession[sessionId]
      if (!existing) return state
      if (queryId && existing.queryId !== queryId) return state

      // Auto-dequeue next waiting query for this session
      const queue = state.queryQueue[sessionId] ?? []
      const next = queue[0]
      const newQueue = queue.slice(1)

      const newStreamingBySession = { ...state.streamingBySession }
      delete newStreamingBySession[sessionId]

      // Flush deferred updatedAt — session bubbles to top of its date group exactly
      // once when the response completes, never on individual streamed tokens.
      const now = new Date().toISOString()

      return {
        streamingBySession: newStreamingBySession,
        queryQueue: { ...state.queryQueue, [sessionId]: newQueue },
        pendingAutoSends: next
          ? [...state.pendingAutoSends, { sessionId, text: next.text }]
          : state.pendingAutoSends,
        sessions: state.sessions.map((s) => (s.id === sessionId ? { ...s, updatedAt: now } : s)),
      }
    }),

  updateSession: (sessionId, updates) =>
    set((state) => ({
      sessions: state.sessions.map((s) =>
        s.id === sessionId
          ? {
              ...s,
              ...updates,
              skillName: 'skillName' in updates ? updates.skillName : s.skillName,
              workflowName: 'workflowName' in updates ? updates.workflowName : s.workflowName,
            }
          : s
      ),
    })),

  removeSession: (sessionId) =>
    set((state) => {
      const newSessions = state.sessions.filter((s) => s.id !== sessionId)
      const newStreamingBySession = { ...state.streamingBySession }
      delete newStreamingBySession[sessionId]
      const newQueryQueue = { ...state.queryQueue }
      delete newQueryQueue[sessionId]
      const newEngineBySession = { ...state.engineBySession }
      delete newEngineBySession[sessionId]
      return {
        sessions: newSessions,
        currentSessionId:
          state.currentSessionId === sessionId
            ? (newSessions[0]?.id ?? null)
            : state.currentSessionId,
        messages: state.currentSessionId === sessionId ? [] : state.messages,
        streamingBySession: newStreamingBySession,
        queryQueue: newQueryQueue,
        pendingAutoSends: state.pendingAutoSends.filter((p) => p.sessionId !== sessionId),
        engineBySession: newEngineBySession,
      }
    }),

  addSession: (session) =>
    set((state) => ({
      sessions: [session, ...state.sessions],
    })),

  toggleThinkingCollapsed: (sessionId) =>
    set((state) => {
      const existing = state.streamingBySession[sessionId]
      if (!existing) return state
      return {
        streamingBySession: {
          ...state.streamingBySession,
          [sessionId]: {
            ...existing,
            thinkingCollapsed: !existing.thinkingCollapsed,
          },
        },
      }
    }),

  enqueueQuery: (sessionId, entry) =>
    set((state) => ({
      queryQueue: {
        ...state.queryQueue,
        [sessionId]: [...(state.queryQueue[sessionId] ?? []), entry],
      },
    })),

  consumeAutoSend: (sessionId) => {
    let result: string | null = null
    set((state) => {
      const idx = state.pendingAutoSends.findIndex((p) => p.sessionId === sessionId)
      if (idx === -1) return state
      result = state.pendingAutoSends[idx].text
      return { pendingAutoSends: state.pendingAutoSends.filter((_, i) => i !== idx) }
    })
    return result
  },

  markSessionInterrupted: (sessionId) =>
    set((state) => {
      const next = new Set(state.interruptedSessionIds)
      next.add(sessionId)
      return { interruptedSessionIds: next }
    }),

  clearInterrupted: (sessionId) =>
    set((state) => {
      const next = new Set(state.interruptedSessionIds)
      next.delete(sessionId)
      return { interruptedSessionIds: next }
    }),

  stopAllStreaming: () =>
    set((state) => {
      const interrupted = new Set(state.interruptedSessionIds)
      for (const sid of Object.keys(state.streamingBySession)) {
        interrupted.add(sid)
      }
      return {
        streamingBySession: {},
        queryQueue: {},
        pendingAutoSends: [],
        interruptedSessionIds: interrupted,
      }
    }),
}))
