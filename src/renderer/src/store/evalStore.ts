/**
 * evalStore.ts — Zustand store for the evaluation framework.
 * Manages eval definitions, run results, profiles, settings, and worker status.
 */

import { create } from 'zustand'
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
  ABConfig,
  ABResult,
} from '../../../shared/eval-types'

export type { WorkerStatus }

// Helper to invoke IPC and unwrap IpcResult
async function inv<T>(channel: string, args?: unknown): Promise<T | undefined> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const res = await (globalThis as any).api.invoke(channel, args)
  return (res?.ok ? res.data : undefined) as T | undefined
}

// ─── State ───────────────────────────────────────────────────────────────────

interface EvalStore {
  // Eval definitions
  defs: EvalDefinition[]
  selectedDefId: string | null
  isLoadingDefs: boolean

  // Run results
  results: EvalResult[]
  recentRuns: EvalRun[]
  runSummaries: RunSummary[]
  deletedRunIds: string[] // blocklist — keeps deleted runs out even after DB re-fetch
  selectedRunId: string | null
  selectedRun: EvalRun | null
  selectedScore: AggregatedScore | null
  isLoadingResults: boolean

  // Profiles
  profiles: EvalProfile[]
  activeProfileIds: string[]

  // Worker
  workerStatus: WorkerStatus | null
  lastComplete: EvalCompletePayload | null
  throttleStatus: EvalThrottleStatus | null

  // Settings
  settings: Record<string, unknown>

  // UI state
  error: string | null
  testResult: {
    passed: boolean
    score: number
    reasoning?: string
    detail?: string
    errorMessage?: string
    durationMs: number
  } | null
  testResultDefId: string | null // which eval the current testResult belongs to
  isTestRunning: boolean

  // Actions — definitions
  loadDefs: (activeOnly?: boolean) => Promise<void>
  createDef: (
    data: Omit<EvalDefinition, 'id' | 'createdAt' | 'updatedAt'>
  ) => Promise<EvalDefinition | null>
  updateDef: (id: string, updates: Partial<EvalDefinition>) => Promise<EvalDefinition | null>
  archiveDef: (id: string) => Promise<void>
  selectDef: (id: string | null) => void
  testDef: (defId: string, sample: { input: string; expectedOutput?: string }) => Promise<void>

  // Actions — results
  loadResults: (filter?: EvalResultsFilter) => Promise<void>
  loadRecentRuns: (limit?: number) => Promise<void>
  loadRunSummaries: (limit?: number) => Promise<void>
  loadRunDetail: (runId: string) => Promise<void>
  deleteRun: (runId: string) => Promise<void>
  submitHumanReview: (
    resultId: string,
    humanScore: number,
    humanComment?: string,
    profileId?: string
  ) => Promise<void>
  exportResults: (opts: {
    runId?: string
    evalId?: string
    dateFrom?: string
    dateTo?: string
    format: 'csv' | 'json'
  }) => Promise<string | null>

  // Actions — profiles
  loadProfiles: () => Promise<void>
  createProfile: (data: Omit<EvalProfile, 'id' | 'createdAt'>) => Promise<void>
  updateProfile: (id: string, updates: Partial<EvalProfile>) => Promise<void>
  deleteProfile: (id: string) => Promise<void>
  /** Toggle a profile in/out of the active set. Pass null to deactivate all. */
  toggleActiveProfile: (id: string | null) => void

  // Actions — settings
  loadSettings: () => Promise<void>
  saveSettings: (kv: Record<string, unknown>) => Promise<void>

  // Reset
  clearRunData: () => void

  // Actions — workers
  loadWorkerStatus: () => Promise<void>
  pauseWorker: () => Promise<void>
  resumeWorker: () => Promise<void>

  // Push event handlers (called from App.tsx IPC listeners)
  handleWorkerStatus: (status: WorkerStatus) => void
  handleEvalComplete: (payload: EvalCompletePayload) => void
  handleThrottleStatus: (status: EvalThrottleStatus) => void

  clearError: () => void
  clearTestResult: () => void

  // A/B Comparison
  abResult: ABResult | null
  abLoading: boolean
  runABComparison: (config: ABConfig) => Promise<void>
  clearABResult: () => void

  // Structured logging
  lastCleanupResult: { deleted: number; freedBytes: number } | null
  cleanupLogs: () => Promise<void>
  clearLogs: () => Promise<void>
}

// ─── Store ───────────────────────────────────────────────────────────────────

export const useEvalStore = create<EvalStore>((set, get) => ({
  defs: [],
  selectedDefId: null,
  isLoadingDefs: false,
  results: [],
  recentRuns: [],
  runSummaries: [],
  deletedRunIds: [],
  selectedRunId: null,
  selectedRun: null,
  selectedScore: null,
  isLoadingResults: false,
  profiles: [],
  activeProfileIds: [],
  workerStatus: null,
  lastComplete: null,
  throttleStatus: null,
  settings: {},
  error: null,
  testResult: null,
  testResultDefId: null,
  isTestRunning: false,
  abResult: null,
  abLoading: false,
  lastCleanupResult: null,

  clearError: () => set({ error: null }),
  clearTestResult: () => set({ testResult: null, testResultDefId: null }),
  clearABResult: () => set({ abResult: null }),

  runABComparison: async (config) => {
    set({ abLoading: true, abResult: null })
    try {
      const result = await inv<ABResult>('eval:ab:compare', config)
      set({ abResult: result ?? null, abLoading: false })
    } catch (e) {
      set({ error: String(e), abLoading: false })
    }
  },

  cleanupLogs: async () => {
    try {
      const result = await inv<{ deleted: number; freedBytes: number }>('logging:cleanup')
      if (result) set({ lastCleanupResult: result })
      await get().loadSettings() // refreshes logging.dirSizeBytes
    } catch (e) {
      set({ error: String(e) })
    }
  },

  clearLogs: async () => {
    try {
      await inv('logging:clear')
      set({ lastCleanupResult: null })
      await get().loadSettings() // refreshes logging.dirSizeBytes to 0
    } catch (e) {
      set({ error: String(e) })
    }
  },

  // ─── Definitions ──────────────────────────────────────────────────────────

  loadDefs: async (activeOnly = false) => {
    set({ isLoadingDefs: true })
    try {
      const defs = await inv<EvalDefinition[]>('eval:list', { activeOnly })
      set({ defs: defs ?? [], isLoadingDefs: false })
    } catch (e) {
      set({ error: String(e), isLoadingDefs: false })
    }
  },

  createDef: async (data) => {
    try {
      const def = await inv<EvalDefinition>('eval:create', data)
      if (def) set((s) => ({ defs: [def, ...s.defs] }))
      return def ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  updateDef: async (id, updates) => {
    try {
      const def = await inv<EvalDefinition>('eval:update', { id, ...updates })
      if (def) {
        set((s) => ({
          defs: s.defs.map((d) => (d.id === id ? def : d)),
          // If append-only versioning assigned a new ID, keep selectedDefId in sync
          selectedDefId: s.selectedDefId === id ? def.id : s.selectedDefId,
        }))
      }
      return def ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  archiveDef: async (id) => {
    try {
      await inv('eval:archive', { id })
      set((s) => ({ defs: s.defs.filter((d) => d.id !== id) }))
    } catch (e) {
      set({ error: String(e) })
    }
  },

  selectDef: (id) => set({ selectedDefId: id }),

  testDef: async (defId, sample) => {
    set({ isTestRunning: true, testResult: null, testResultDefId: null })
    try {
      const result = await inv<EvalStore['testResult']>('eval:test', { defId, sample })
      set({ testResult: result ?? null, testResultDefId: defId, isTestRunning: false })
    } catch (e) {
      set({ error: String(e), isTestRunning: false })
    }
  },

  // ─── Results ──────────────────────────────────────────────────────────────

  loadResults: async (filter = {}) => {
    set({ isLoadingResults: true })
    try {
      const results = await inv<EvalResult[]>('eval:results:query', filter)
      set({ results: results ?? [], isLoadingResults: false })
    } catch (e) {
      set({ error: String(e), isLoadingResults: false })
    }
  },

  loadRecentRuns: async (limit = 50) => {
    try {
      const runs = await inv<EvalRun[]>('eval:runs:list', { limit })
      set({ recentRuns: runs ?? [] })
    } catch (e) {
      set({ error: String(e) })
    }
  },

  loadRunSummaries: async (limit = 20) => {
    try {
      const summaries = await inv<RunSummary[]>('eval:runs:summaries', { limit })
      // Filter out any run that was deleted in this session — guards against
      // race conditions where the DB hasn't committed yet or a push event
      // (handleEvalComplete) re-fetches before the IPC delete finishes.
      const blocked = new Set(get().deletedRunIds)
      const filtered = (summaries ?? []).filter((s) => !blocked.has(s.runId))
      set({ runSummaries: filtered })
    } catch (e) {
      set({ error: String(e) })
    }
  },

  loadRunDetail: async (runId) => {
    set({ selectedRunId: runId })
    try {
      const [run, score] = await Promise.all([
        inv<EvalRun>('eval:results:run', { runId }),
        inv<AggregatedScore>('eval:scores:run', { runId }),
      ])
      set({ selectedRun: run ?? null, selectedScore: score ?? null })
    } catch (e) {
      set({ error: String(e) })
    }
  },

  deleteRun: async (runId) => {
    // Optimistic removal + permanent blocklist entry so any subsequent
    // loadRunSummaries (tab re-mount, handleEvalComplete, etc.) can't
    // resurface this run from the DB before the delete IPC completes.
    const prev = get().runSummaries
    set((s) => ({
      runSummaries: s.runSummaries.filter((r) => r.runId !== runId),
      deletedRunIds: [...s.deletedRunIds, runId],
    }))
    try {
      await inv('eval:runs:delete', { runId })
      // Clear selection if the deleted run was open
      const { selectedRunId } = get()
      if (selectedRunId === runId) {
        set({ selectedRunId: null, selectedRun: null, selectedScore: null })
      }
      // Once DB confirms deletion, drop from blocklist — it's gone for real
      set((s) => ({ deletedRunIds: s.deletedRunIds.filter((id) => id !== runId) }))
    } catch (e) {
      // DB delete failed — roll back optimistic removal AND remove from blocklist
      set((s) => ({
        runSummaries: prev,
        deletedRunIds: s.deletedRunIds.filter((id) => id !== runId),
        error: String(e),
      }))
    }
  },

  submitHumanReview: async (resultId, humanScore, humanComment, profileId) => {
    try {
      await inv('eval:results:human-review', { resultId, humanScore, humanComment, profileId })
      // 1. Patch the in-memory results so the override badge appears immediately
      set((state) => ({
        results: state.results.map((r) => {
          if (r.id !== resultId) return r
          const override = {
            score: humanScore,
            reviewerNote: humanComment ?? '',
            reviewedAt: new Date().toISOString(),
          }
          if (profileId) {
            // Profile-scoped: write into profileOverrides[profileId]
            return {
              ...r,
              profileOverrides: {
                ...r.profileOverrides,
                [profileId]: override,
              },
            }
          }
          // Legacy global override
          return { ...r, humanOverride: override }
        }),
      }))
      // 2. Re-fetch the aggregated score for the current run so the composite
      //    score pill in the RunDetailView header reflects the human judgment
      const { selectedRun } = get()
      if (selectedRun) {
        const score = await inv<AggregatedScore>('eval:scores:run', { runId: selectedRun.id })
        set({ selectedScore: score ?? null })
      }
    } catch (e) {
      set({ error: String(e) })
    }
  },

  exportResults: async (opts) => {
    try {
      let scope: 'run' | 'eval' | 'all' = 'all'
      if (opts.runId) scope = 'run'
      else if (opts.evalId) scope = 'eval'
      const csv = await inv<string>('eval:results:export', { ...opts, scope })
      return csv ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  // ─── Profiles ─────────────────────────────────────────────────────────────

  loadProfiles: async () => {
    try {
      const profiles = await inv<EvalProfile[]>('eval:profiles:list')
      set({ profiles: profiles ?? [] })
    } catch (e) {
      set({ error: String(e) })
    }
  },

  createProfile: async (data) => {
    try {
      const profile = await inv<EvalProfile>('eval:profiles:create', data)
      if (profile) set((s) => ({ profiles: [...s.profiles, profile] }))
    } catch (e) {
      set({ error: String(e) })
    }
  },

  updateProfile: async (id, updates) => {
    try {
      await inv('eval:profiles:update', { id, ...updates })
      const profiles = await inv<EvalProfile[]>('eval:profiles:list')
      set({ profiles: profiles ?? [] })
    } catch (e) {
      set({ error: String(e) })
    }
  },

  deleteProfile: async (id) => {
    try {
      await inv('eval:profiles:delete', { id })
      set((s) => ({ profiles: s.profiles.filter((p) => p.id !== id) }))
    } catch (e) {
      set({ error: String(e) })
    }
  },

  toggleActiveProfile: (id) => {
    if (id === null) {
      // Deactivate all profiles
      set((s) => ({
        activeProfileIds: [],
        settings: { ...s.settings, 'eval.activeProfileIds': [] },
      }))
      void inv('eval:settings:save', { 'eval.activeProfileIds': [] })
      return
    }
    const current = get().activeProfileIds
    const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id]
    set((s) => ({
      activeProfileIds: next,
      settings: { ...s.settings, 'eval.activeProfileIds': next },
    }))
    void inv('eval:settings:save', { 'eval.activeProfileIds': next })
  },

  // ─── Settings ─────────────────────────────────────────────────────────────

  loadSettings: async () => {
    try {
      const settings = await inv<Record<string, unknown>>('eval:settings:get')
      if (settings) {
        // Support new array key, falling back to legacy single-id key for migration
        const savedIds = settings['eval.activeProfileIds'] as string[] | null
        const legacyId = settings['eval.activeProfileId'] as string | null
        let activeProfileIds: string[]
        if (Array.isArray(savedIds)) {
          activeProfileIds = savedIds
        } else if (legacyId) {
          activeProfileIds = [legacyId]
        } else {
          activeProfileIds = []
        }
        set({ settings, activeProfileIds })
      }
    } catch (e) {
      set({ error: String(e) })
    }
  },

  saveSettings: async (kv) => {
    try {
      await inv('eval:settings:save', kv)
      set((s) => ({ settings: { ...s.settings, ...kv } }))
    } catch (e) {
      set({ error: String(e) })
    }
  },
  clearRunData: () => {
    set({
      results: [],
      runSummaries: [],
      deletedRunIds: [],
      selectedRun: null,
      selectedScore: null,
      selectedRunId: null,
      lastComplete: null,
    })
  },
  // ─── Workers ──────────────────────────────────────────────────────────────

  loadWorkerStatus: async () => {
    try {
      const status = await inv<WorkerStatus>('eval:workers:status')
      if (status) set({ workerStatus: status })
    } catch (e) {
      set({ error: String(e) })
    }
  },

  pauseWorker: async () => {
    try {
      await inv('eval:workers:pause')
    } catch (e) {
      set({ error: String(e) })
    }
  },

  resumeWorker: async () => {
    try {
      await inv('eval:workers:resume')
    } catch (e) {
      set({ error: String(e) })
    }
  },

  // ─── Push event handlers ─────────────────────────────────────────────────

  handleWorkerStatus: (status) => set({ workerStatus: status }),
  handleEvalComplete: (payload) => {
    set({ lastComplete: payload })
    // Refresh run summaries (dashboard) and run detail if currently viewed
    void get().loadRunSummaries(20)
    const { selectedRunId } = get()
    if (selectedRunId === payload.runId) {
      void get().loadRunDetail(payload.runId)
    }
  },
  handleThrottleStatus: (status) => set({ throttleStatus: status }),
}))
