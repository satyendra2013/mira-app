import { create } from 'zustand'
import type {
  Workflow,
  WorkflowStep,
  WorkflowVersion,
  SessionWorkflow,
} from '../../../shared/skill-types'

// Helper to invoke IPC and unwrap IpcResult
async function inv<T>(channel: string, args?: unknown): Promise<T | undefined> {
  const res = await (window as any).api.invoke(channel, args)
  if (res && res.ok) return res.data as T
  return undefined
}

// Like inv() but throws on IPC error so callers can surface the message to users
async function invOrThrow<T>(channel: string, args?: unknown): Promise<T | undefined> {
  const res = await (window as any).api.invoke(channel, args)
  if (res && !res.ok) throw new Error(res.error ?? 'Import failed')
  if (res && res.ok) return res.data as T
  return undefined
}

/** 3.4: Keep only the <maxSize> most-recently written keys (insertion order). */
function evictOldest<T>(record: Record<string, T>, maxSize = 50): Record<string, T> {
  const keys = Object.keys(record)
  if (keys.length <= maxSize) return record
  const keep = keys.slice(keys.length - maxSize)
  return Object.fromEntries(keep.map((k) => [k, record[k]]))
}

interface WorkflowStore {
  workflows: Workflow[]
  selectedWorkflowId: string | null
  sessionWorkflows: Record<string, SessionWorkflow | null> // sessionId → SessionWorkflow
  versions: Record<string, WorkflowVersion[]> // workflowId → versions
  isLoading: boolean
  error: string | null

  // Actions
  loadWorkflows: () => Promise<void>
  createWorkflow: (data: {
    name: string
    description?: string
    skillId?: string | null
  }) => Promise<Workflow | null>
  updateWorkflow: (
    id: string,
    updates: Partial<Omit<Workflow, 'id' | 'steps'>>,
    options?: { forceVersion?: boolean }
  ) => Promise<Workflow | null>
  deleteWorkflow: (id: string) => Promise<void>
  selectWorkflow: (id: string | null) => void

  // Steps
  addStep: (workflowId: string, data: Partial<WorkflowStep>) => Promise<WorkflowStep | null>
  updateStep: (
    workflowId: string,
    stepId: string,
    updates: Partial<WorkflowStep>
  ) => Promise<WorkflowStep | null>
  deleteStep: (workflowId: string, stepId: string) => Promise<void>
  reorderSteps: (workflowId: string, orderedIds: string[]) => Promise<void>

  // Versions
  loadVersions: (workflowId: string) => Promise<void>
  restoreVersion: (workflowId: string, version: number) => Promise<void>
  pruneVersions: (workflowId: string, keepCount?: number) => Promise<void>

  // Export / Import
  exportWorkflow: (id: string) => Promise<string | null>
  importWorkflow: (json: string) => Promise<Workflow | null>
  duplicateWorkflow: (id: string) => Promise<Workflow | null>

  // Session binding
  loadSessionWorkflow: (sessionId: string) => Promise<void>
  applyWorkflowToSession: (sessionId: string, workflowId: string) => Promise<void>
  detachWorkflowFromSession: (sessionId: string) => Promise<void>
  advanceWorkflowStep: (sessionId: string) => Promise<void>

  // Local state updates (called from event listeners)
  setSessionWorkflowStatus: (sessionId: string, status: SessionWorkflow['status']) => void
  advanceLocalStep: (sessionId: string) => void
  /** Snap currentStep to a specific value and force status to 'running'.
   *  Used when a human_review gate releases and the next AI step fires — the
   *  local store is still 'paused' / at the human_review stepOrder so we must
   *  correct it before handleNaeFinal reads it for workflow metadata. */
  syncLocalStep: (sessionId: string, stepOrder: number) => void
  /** Reset a completed workflow back to idle so the pipeline can run again */
  resetSessionWorkflow: (sessionId: string) => Promise<void>
  /** Resume a paused workflow by advancing to the next step and setting status to running */
  resumeSessionWorkflow: (sessionId: string) => Promise<void>
  /** Reset local store only (no IPC) — for immediate UI feedback before rlm:query fires */
  resetLocalWorkflow: (sessionId: string) => void
  clearError: () => void
}

export const useWorkflowStore = create<WorkflowStore>((set, get) => ({
  workflows: [],
  selectedWorkflowId: null,
  sessionWorkflows: {},
  versions: {},
  isLoading: false,
  error: null,

  clearError: () => set({ error: null }),

  loadWorkflows: async () => {
    set({ isLoading: true, error: null })
    try {
      const workflows = await inv<Workflow[]>('workflows:list')
      set({ workflows: workflows ?? [], isLoading: false })
    } catch (e) {
      set({ error: String(e), isLoading: false })
    }
  },

  createWorkflow: async (data) => {
    try {
      const wf = await inv<Workflow>('workflows:create', data)
      if (wf) set((s) => ({ workflows: [...s.workflows, wf] }))
      return wf ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  updateWorkflow: async (id, updates, options) => {
    try {
      const wf = await inv<Workflow>('workflows:update', {
        id,
        ...updates,
        forceVersion: options?.forceVersion ?? false,
      })
      if (wf) {
        set((s) => ({ workflows: s.workflows.map((w) => (w.id === id ? wf : w)) }))
      }
      return wf ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  deleteWorkflow: async (id) => {
    try {
      await inv('workflows:delete', { id })
      set((s) => ({
        workflows: s.workflows.filter((w) => w.id !== id),
        selectedWorkflowId: s.selectedWorkflowId === id ? null : s.selectedWorkflowId,
      }))
    } catch (e) {
      set({ error: String(e) })
    }
  },

  selectWorkflow: (id) => set({ selectedWorkflowId: id }),

  addStep: async (workflowId, data) => {
    try {
      const step = await inv<WorkflowStep>('workflows:add-step', { workflowId, ...data })
      if (step) {
        set((s) => ({
          workflows: s.workflows.map((w) =>
            w.id === workflowId ? { ...w, steps: [...w.steps, step] } : w
          ),
        }))
      }
      return step ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  updateStep: async (workflowId, stepId, updates) => {
    try {
      const step = await inv<WorkflowStep>('workflows:update-step', { stepId, ...updates })
      if (step) {
        set((s) => ({
          workflows: s.workflows.map((w) =>
            w.id === workflowId
              ? { ...w, steps: w.steps.map((st) => (st.id === stepId ? step : st)) }
              : w
          ),
        }))
      }
      return step ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  deleteStep: async (workflowId, stepId) => {
    try {
      await inv('workflows:delete-step', { stepId })
      set((s) => ({
        workflows: s.workflows.map((w) =>
          w.id === workflowId ? { ...w, steps: w.steps.filter((st) => st.id !== stepId) } : w
        ),
      }))
    } catch (e) {
      set({ error: String(e) })
    }
  },

  reorderSteps: async (workflowId, orderedIds) => {
    try {
      await inv('workflows:reorder-steps', { workflowId, orderedIds })
      set((s) => ({
        workflows: s.workflows.map((w) => {
          if (w.id !== workflowId) return w
          const sorted = [...w.steps].sort(
            (a, b) => orderedIds.indexOf(a.id) - orderedIds.indexOf(b.id)
          )
          return { ...w, steps: sorted.map((st, i) => ({ ...st, stepOrder: i })) }
        }),
      }))
    } catch (e) {
      set({ error: String(e) })
    }
  },

  loadVersions: async (workflowId) => {
    try {
      const versions = await inv<WorkflowVersion[]>('workflows:list-versions', { workflowId })
      set((s) => ({ versions: { ...s.versions, [workflowId]: versions ?? [] } }))
    } catch (e) {
      set({ error: String(e) })
    }
  },

  restoreVersion: async (workflowId, version) => {
    try {
      const wf = await inv<Workflow>('workflows:restore-version', { workflowId, version })
      if (wf) {
        set((s) => ({ workflows: s.workflows.map((w) => (w.id === workflowId ? wf : w)) }))
      }
    } catch (e) {
      set({ error: String(e) })
    }
  },

  exportWorkflow: async (id) => {
    try {
      return (await inv<string>('workflows:export', { id })) ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  importWorkflow: async (json) => {
    try {
      const wf = await invOrThrow<Workflow>('workflows:import', { json })
      if (wf) set((s) => ({ workflows: [...s.workflows, wf] }))
      return wf ?? null
    } catch (e) {
      set({ error: String(e) })
      throw e // propagate to UI so it can show the error message
    }
  },
  duplicateWorkflow: async (id) => {
    try {
      const wf = await inv<Workflow>('workflows:duplicate', { id })
      if (wf) {
        set((s) => ({ workflows: [...s.workflows, wf], selectedWorkflowId: wf.id }))
      }
      return wf ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },
  loadSessionWorkflow: async (sessionId) => {
    try {
      const sw = await inv<SessionWorkflow>('workflows:get-session', { sessionId })
      set((s) => ({
        sessionWorkflows: evictOldest({ ...s.sessionWorkflows, [sessionId]: sw ?? null }),
      }))
    } catch (e) {
      set({ error: String(e) })
    }
  },

  applyWorkflowToSession: async (sessionId, workflowId) => {
    try {
      await inv('workflows:apply-session', { sessionId, workflowId })
      await get().loadSessionWorkflow(sessionId)
      // Stamp the session so the sidebar shows the workflow icon/colour
      const wf = get().workflows.find((w) => w.id === workflowId)
      const { useChatStore } = await import('./chatStore')
      useChatStore.getState().updateSession(sessionId, {
        sessionType: 'workflow',
        workflowName: wf?.name ?? undefined,
        skillName: undefined,
      })
    } catch (e) {
      set({ error: String(e) })
    }
  },

  detachWorkflowFromSession: async (sessionId) => {
    try {
      await inv('workflows:detach-session', { sessionId })
      set((s) => ({
        sessionWorkflows: evictOldest({ ...s.sessionWorkflows, [sessionId]: null }),
      }))
      // Revert session type to chat if no skill is active
      const { useChatStore } = await import('./chatStore')
      const session = useChatStore.getState().sessions.find((s) => s.id === sessionId)
      if (session?.sessionType !== 'skill') {
        useChatStore
          .getState()
          .updateSession(sessionId, { sessionType: 'chat', workflowName: undefined })
      }
    } catch (e) {
      set({ error: String(e) })
    }
  },

  advanceWorkflowStep: async (sessionId) => {
    try {
      const sw = await inv<SessionWorkflow>('workflows:advance-step', { sessionId })
      if (sw) {
        set((s) => ({ sessionWorkflows: { ...s.sessionWorkflows, [sessionId]: sw } }))
      }
    } catch (e) {
      set({ error: String(e) })
    }
  },

  setSessionWorkflowStatus: (sessionId, status) => {
    set((s) => {
      const sw = s.sessionWorkflows[sessionId]
      if (!sw) return {}
      return { sessionWorkflows: { ...s.sessionWorkflows, [sessionId]: { ...sw, status } } }
    })
  },

  resetLocalWorkflow: (sessionId) => {
    set((s) => {
      const sw = s.sessionWorkflows[sessionId]
      if (!sw) return {}
      return {
        sessionWorkflows: {
          ...s.sessionWorkflows,
          [sessionId]: { ...sw, currentStep: 0, status: 'idle' },
        },
      }
    })
  },

  resetSessionWorkflow: async (sessionId) => {
    try {
      await inv('workflows:reset-session', { sessionId })
      set((s) => {
        const sw = s.sessionWorkflows[sessionId]
        if (!sw) return {}
        return {
          sessionWorkflows: {
            ...s.sessionWorkflows,
            [sessionId]: { ...sw, currentStep: 0, status: 'idle' },
          },
        }
      })
    } catch (e) {
      set({ error: String(e) })
    }
  },

  resumeSessionWorkflow: async (sessionId) => {
    try {
      // Resume: set status back to 'running' so rlm:query can fire the next step
      await inv('workflows:update-session-status', { sessionId, status: 'running' })
      set((s) => {
        const sw = s.sessionWorkflows[sessionId]
        if (!sw) return {}
        return {
          sessionWorkflows: {
            ...s.sessionWorkflows,
            [sessionId]: { ...sw, status: 'running' },
          },
        }
      })
    } catch (e) {
      set({ error: String(e) })
    }
  },

  advanceLocalStep: (sessionId) => {
    set((s) => {
      const sw = s.sessionWorkflows[sessionId]
      if (!sw) return {}
      const wf = s.workflows.find((w) => w.id === sw.workflowId)
      const nextStep = sw.currentStep + 1
      const isComplete = wf ? nextStep >= wf.steps.length : true
      return {
        sessionWorkflows: {
          ...s.sessionWorkflows,
          [sessionId]: {
            ...sw,
            currentStep: isComplete ? sw.currentStep : nextStep,
            status: isComplete ? 'completed' : 'running',
          },
        },
      }
    })
  },

  syncLocalStep: (sessionId, stepOrder) => {
    set((s) => {
      const sw = s.sessionWorkflows[sessionId]
      if (!sw) return {}
      return {
        sessionWorkflows: {
          ...s.sessionWorkflows,
          [sessionId]: { ...sw, currentStep: stepOrder, status: 'running' },
        },
      }
    })
  },

  // 3.5: Prune old workflow versions, keeping only the N most-recent
  pruneVersions: async (workflowId, keepCount = 5) => {
    try {
      await inv('workflows:prune-versions', { workflowId, keepCount })
      const versions = await inv<WorkflowVersion[]>('workflows:list-versions', { workflowId })
      set((s) => ({ versions: { ...s.versions, [workflowId]: versions ?? [] } }))
    } catch (e) {
      set({ error: String(e) })
    }
  },
}))
