import { create } from 'zustand'
import type { Skill, SkillVersion } from '../../../shared/skill-types'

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

interface SkillStore {
  skills: Skill[]
  selectedSkillId: string | null
  sessionSkills: Record<string, Skill | null> // sessionId → Skill
  versions: Record<string, SkillVersion[]> // skillId → versions
  isLoading: boolean
  error: string | null

  // Actions
  loadSkills: () => Promise<void>
  createSkill: (data: Partial<Skill>) => Promise<Skill | null>
  updateSkill: (
    id: string,
    updates: Partial<Skill>,
    options?: { forceVersion?: boolean }
  ) => Promise<Skill | null>
  deleteSkill: (id: string) => Promise<void>
  duplicateSkill: (id: string) => Promise<Skill | null>
  selectSkill: (id: string | null) => void
  loadVersions: (skillId: string) => Promise<void>
  restoreVersion: (skillId: string, version: number) => Promise<void>
  pruneVersions: (skillId: string, keepCount?: number) => Promise<void>
  exportSkill: (id: string) => Promise<string | null>
  importSkill: (json: string) => Promise<Skill | null>

  // Session binding
  loadSessionSkill: (sessionId: string) => Promise<void>
  applySkillToSession: (sessionId: string, skillId: string) => Promise<void>
  detachSkillFromSession: (sessionId: string) => Promise<void>
  clearError: () => void
}

export const useSkillStore = create<SkillStore>((set, get) => ({
  skills: [],
  selectedSkillId: null,
  sessionSkills: {},
  versions: {},
  isLoading: false,
  error: null,

  clearError: () => set({ error: null }),

  loadSkills: async () => {
    set({ isLoading: true, error: null })
    try {
      const skills = await inv<Skill[]>('skills:list')
      set({ skills: skills ?? [], isLoading: false })
    } catch (e) {
      set({ error: String(e), isLoading: false })
    }
  },

  createSkill: async (data) => {
    try {
      const skill = await inv<Skill>('skills:create', data)
      if (skill) set((s) => ({ skills: [...s.skills, skill] }))
      return skill ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  updateSkill: async (id, updates, options) => {
    try {
      const skill = await inv<Skill>('skills:update', {
        id,
        ...updates,
        forceVersion: options?.forceVersion ?? false,
      })
      if (skill) {
        set((s) => ({ skills: s.skills.map((sk) => (sk.id === id ? skill : sk)) }))
      }
      return skill ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  deleteSkill: async (id) => {
    try {
      await inv('skills:delete', { id })
      set((s) => ({
        skills: s.skills.filter((sk) => sk.id !== id),
        selectedSkillId: s.selectedSkillId === id ? null : s.selectedSkillId,
      }))
    } catch (e) {
      set({ error: String(e) })
    }
  },

  selectSkill: (id) => set({ selectedSkillId: id }),

  duplicateSkill: async (id) => {
    try {
      const skill = await inv<Skill>('skills:duplicate', { id })
      if (skill) {
        set((s) => ({ skills: [...s.skills, skill], selectedSkillId: skill.id }))
      }
      return skill ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  loadVersions: async (skillId) => {
    try {
      const versions = await inv<SkillVersion[]>('skills:list-versions', { skillId })
      set((s) => ({ versions: { ...s.versions, [skillId]: versions ?? [] } }))
    } catch (e) {
      set({ error: String(e) })
    }
  },

  restoreVersion: async (skillId, version) => {
    try {
      const skill = await inv<Skill>('skills:restore-version', { skillId, version })
      if (skill) {
        set((s) => ({ skills: s.skills.map((sk) => (sk.id === skillId ? skill : sk)) }))
      }
    } catch (e) {
      set({ error: String(e) })
    }
  },

  exportSkill: async (id) => {
    try {
      return (await inv<string>('skills:export', { id })) ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  importSkill: async (json) => {
    try {
      const skill = await invOrThrow<Skill>('skills:import', { json })
      if (skill) set((s) => ({ skills: [...s.skills, skill] }))
      return skill ?? null
    } catch (e) {
      set({ error: String(e) })
      throw e // propagate to UI so it can show the error message
    }
  },

  loadSessionSkill: async (sessionId) => {
    try {
      const skill = await inv<Skill>('skills:get-session', { sessionId })
      set((s) => ({
        sessionSkills: evictOldest({ ...s.sessionSkills, [sessionId]: skill ?? null }),
      }))
    } catch (e) {
      set({ error: String(e) })
    }
  },

  applySkillToSession: async (sessionId, skillId) => {
    try {
      await inv('skills:apply-session', { sessionId, skillId })
      const skill = get().skills.find((s) => s.id === skillId) ?? null
      set((s) => ({
        sessionSkills: evictOldest({ ...s.sessionSkills, [sessionId]: skill }),
      }))
      // Stamp the session so sidebar shows the skill icon/colour
      const { useChatStore } = await import('./chatStore')
      useChatStore.getState().updateSession(sessionId, {
        sessionType: 'skill',
        skillName: skill?.name ?? undefined,
        workflowName: undefined,
      })
    } catch (e) {
      set({ error: String(e) })
    }
  },

  detachSkillFromSession: async (sessionId) => {
    try {
      await inv('skills:detach-session', { sessionId })
      set((s) => ({
        sessionSkills: evictOldest({ ...s.sessionSkills, [sessionId]: null }),
      }))
      // Revert session type to chat if no workflow is active
      const { useChatStore } = await import('./chatStore')
      const session = useChatStore.getState().sessions.find((s) => s.id === sessionId)
      if (session?.sessionType !== 'workflow') {
        useChatStore
          .getState()
          .updateSession(sessionId, { sessionType: 'chat', skillName: undefined })
      }
    } catch (e) {
      set({ error: String(e) })
    }
  },

  // 3.5: Prune old skill versions, keeping only the N most-recent
  pruneVersions: async (skillId, keepCount = 5) => {
    try {
      await inv('skills:prune-versions', { skillId, keepCount })
      // Refresh the version list from DB
      const versions = await inv<SkillVersion[]>('skills:list-versions', { skillId })
      set((s) => ({ versions: { ...s.versions, [skillId]: versions ?? [] } }))
    } catch (e) {
      set({ error: String(e) })
    }
  },
}))
