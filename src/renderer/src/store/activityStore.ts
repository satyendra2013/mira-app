import { create } from 'zustand'

export type ActivityStatus = 'running' | 'completed' | 'error' | 'cancelled'

export interface ActivityEntry {
  /** Equals queryId — used as the unique key */
  id: string
  queryId: string
  sessionId: string
  sessionTitle: string
  /** The user's query text — truncated to 120 chars for display */
  queryText?: string
  startedAt: string // ISO 8601
  completedAt?: string
  elapsedMs?: number
  status: ActivityStatus
  error?: string
  inputTokens?: number
  outputTokens?: number
}

const MAX_HISTORY = 100

interface ActivityState {
  entries: ActivityEntry[]
  addEntry: (entry: ActivityEntry) => void
  updateEntry: (queryId: string, updates: Partial<Omit<ActivityEntry, 'id' | 'queryId'>>) => void
  clearCompleted: () => void
  clearAll: () => void
}

export const useActivityStore = create<ActivityState>((set) => ({
  entries: [],

  addEntry: (entry) =>
    set((state) => ({
      entries: [entry, ...state.entries].slice(0, MAX_HISTORY),
    })),

  updateEntry: (queryId, updates) =>
    set((state) => ({
      entries: state.entries.map((e) => (e.queryId === queryId ? { ...e, ...updates } : e)),
    })),

  /** Remove completed + cancelled entries (keep running + error for awareness) */
  clearCompleted: () =>
    set((state) => ({
      entries: state.entries.filter((e) => e.status === 'running' || e.status === 'error'),
    })),

  clearAll: () =>
    set((state) => ({
      entries: state.entries.filter((e) => e.status === 'running'),
    })),
}))
