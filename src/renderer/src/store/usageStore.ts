/**
 * Usage Store — Zustand store for the Usage Dashboard view.
 * Fetches data from main process via IPC and manages UI state.
 */

import { create } from 'zustand'
import type {
  UsageSummaryResult,
  UsageDailyTrendPoint,
  UsageDimensionEntry,
  UsageSessionCostEntry,
  UsageMessageCostEntry,
  UsageRecentEvent,
} from '@shared/ipc-types'

// ─── Types ────────────────────────────────────────────────────────────────────

export type UsagePeriod = 'today' | 'week' | 'month'
export type UsageView = 'summary' | 'feature-detail' | 'model-detail' | 'session-detail' | 'pricing'

interface UsageState {
  // UI state
  period: UsagePeriod
  currentView: UsageView
  selectedFeature: string | null
  selectedModel: string | null
  selectedSessionId: string | null
  loading: boolean

  // Data
  summary: UsageSummaryResult | null
  dailyTrend: UsageDailyTrendPoint[]
  byFeature: UsageDimensionEntry[]
  byModel: UsageDimensionEntry[]
  tokenSplit: { date: string; inputTokens: number; outputTokens: number }[]
  sessionCosts: UsageSessionCostEntry[]
  sessionDetail: UsageMessageCostEntry[]
  recentEvents: UsageRecentEvent[]

  // Actions
  setPeriod: (period: UsagePeriod) => void
  navigateTo: (
    view: UsageView,
    params?: { feature?: string; model?: string; sessionId?: string }
  ) => void
  goBack: () => void
  fetchSummaryData: () => Promise<void>
  fetchFeatureDetail: (feature: string) => Promise<void>
  fetchSessionDetail: (sessionId: string) => Promise<void>
  fetchRecentEvents: () => Promise<void>
  exportCsv: () => Promise<string>
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function invoke<T>(channel: string, args?: Record<string, unknown>): Promise<T | null> {
  try {
    const result = await (window as any).api.invoke(channel, args ?? {})
    if (result?.ok) return result.data as T
    return null
  } catch {
    return null
  }
}

// ─── Store ────────────────────────────────────────────────────────────────────

export const useUsageStore = create<UsageState>((set, get) => ({
  // Initial state
  period: 'month',
  currentView: 'summary',
  selectedFeature: null,
  selectedModel: null,
  selectedSessionId: null,
  loading: false,

  summary: null,
  dailyTrend: [],
  byFeature: [],
  byModel: [],
  tokenSplit: [],
  sessionCosts: [],
  sessionDetail: [],
  recentEvents: [],

  // Actions
  setPeriod: (period) => {
    set({ period })
    // Re-fetch data for new period
    get().fetchSummaryData()
  },

  navigateTo: (view, params) => {
    set({
      currentView: view,
      selectedFeature: params?.feature ?? null,
      selectedModel: params?.model ?? null,
      selectedSessionId: params?.sessionId ?? null,
    })
    // Fetch detail data based on view
    if (view === 'feature-detail' && params?.feature) {
      get().fetchFeatureDetail(params.feature)
    } else if (view === 'session-detail' && params?.sessionId) {
      get().fetchSessionDetail(params.sessionId)
    }
  },

  goBack: () => {
    const { currentView } = get()
    if (currentView === 'session-detail') {
      const feature = get().selectedFeature
      if (feature) {
        set({ currentView: 'feature-detail', selectedSessionId: null })
      } else {
        set({ currentView: 'summary', selectedSessionId: null })
      }
    } else {
      set({ currentView: 'summary', selectedFeature: null, selectedModel: null })
    }
  },

  fetchSummaryData: async () => {
    const { period } = get()
    set({ loading: true })

    const [summary, dailyTrend, byFeature, byModel, tokenSplit, recentEvents] = await Promise.all([
      invoke<UsageSummaryResult>('usage:get-summary', { period }),
      invoke<UsageDailyTrendPoint[]>('usage:get-daily-trend', { period }),
      invoke<UsageDimensionEntry[]>('usage:get-by-feature', { period }),
      invoke<UsageDimensionEntry[]>('usage:get-by-model', { period }),
      invoke<{ date: string; inputTokens: number; outputTokens: number }[]>(
        'usage:get-token-split',
        { period }
      ),
      invoke<UsageRecentEvent[]>('usage:get-recent-events', { limit: 20 }),
    ])

    set({
      summary,
      dailyTrend: dailyTrend ?? [],
      byFeature: byFeature ?? [],
      byModel: byModel ?? [],
      tokenSplit: tokenSplit ?? [],
      recentEvents: recentEvents ?? [],
      loading: false,
    })
  },

  fetchFeatureDetail: async (feature) => {
    const { period } = get()
    const sessionCosts = await invoke<UsageSessionCostEntry[]>('usage:get-session-costs', {
      period,
      feature,
    })
    set({ sessionCosts: sessionCosts ?? [] })
  },

  fetchSessionDetail: async (sessionId) => {
    const sessionDetail = await invoke<UsageMessageCostEntry[]>('usage:get-session-detail', {
      sessionId,
    })
    set({ sessionDetail: sessionDetail ?? [] })
  },

  fetchRecentEvents: async () => {
    const recentEvents = await invoke<UsageRecentEvent[]>('usage:get-recent-events', { limit: 20 })
    set({ recentEvents: recentEvents ?? [] })
  },

  exportCsv: async () => {
    const { period } = get()
    const csv = await invoke<string>('usage:export-csv', { period })
    return csv ?? ''
  },
}))
