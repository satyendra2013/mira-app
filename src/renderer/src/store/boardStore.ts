import { create } from 'zustand'
import type {
  Board,
  BoardVersion,
  BoardSpec,
  BoardSource,
  BoardSourceType,
  BoardSchedule,
  BoardQA,
  LayoutItem,
  ColumnSchema,
  CadenceType,
  CacheMode,
} from '../../../shared/board-types'

// Helper to invoke IPC and unwrap IpcResult
async function inv<T>(channel: string, args?: unknown): Promise<T | undefined> {
  const res = await (globalThis as any).api.invoke(channel, args)
  if (res?.ok) return res.data as T
  return undefined
}

async function invOrThrow<T>(channel: string, args?: unknown): Promise<T | undefined> {
  const res = await (globalThis as any).api.invoke(channel, args)
  if (res && !res.ok) throw new Error(res.error ?? 'Operation failed')
  if (res?.ok) return res.data as T
  return undefined
}

interface BoardStore {
  boards: Board[]
  selectedBoardId: string | null
  versions: Record<string, BoardVersion[]>
  sources: Record<string, BoardSource[]>
  schedules: Record<string, BoardSchedule | null>
  qaHistory: Record<string, BoardQA[]>
  isLoading: boolean
  error: string | null

  // Board CRUD
  loadBoards: () => Promise<void>
  createBoard: (data: {
    name: string
    description?: string
    spec: BoardSpec
    layout?: LayoutItem[]
    tags?: string[]
  }) => Promise<Board | null>
  updateBoard: (
    id: string,
    updates: Partial<Board>,
    options?: { forceVersion?: boolean }
  ) => Promise<Board | null>
  deleteBoard: (id: string) => Promise<void>
  duplicateBoard: (id: string) => Promise<Board | null>
  selectBoard: (id: string | null) => void
  exportBoard: (id: string) => Promise<string | null>
  importBoard: (json: string) => Promise<Board | null>

  // Versions
  loadVersions: (boardId: string) => Promise<void>
  restoreVersion: (boardId: string, version: number) => Promise<void>
  pruneVersions: (boardId: string, keepCount?: number) => Promise<void>

  // Sources
  loadSources: (boardId: string) => Promise<void>
  addSource: (data: {
    boardId: string
    sourceType: BoardSourceType
    config?: Record<string, unknown>
    /** Reuse the stored secrets of an existing source */
    copySecretsFrom?: string
    query?: string
    alias: string
    schemaHint?: ColumnSchema[]
    cacheMode?: CacheMode
  }) => Promise<BoardSource | null>
  removeSource: (sourceId: string, boardId: string) => Promise<void>
  updateSource: (
    sourceId: string,
    boardId: string,
    updates: {
      config?: Record<string, unknown>
      query?: string
      alias?: string
      cacheMode?: string
    }
  ) => Promise<void>

  // Schedule
  loadSchedule: (boardId: string) => Promise<void>
  setSchedule: (data: {
    boardId: string
    cadenceType: CadenceType
    cadenceExpr: string
    isEnabled?: boolean
  }) => Promise<void>
  triggerRefresh: (boardId: string) => Promise<void>

  // Source actions
  testSource: (
    sourceId: string,
    boardId: string
  ) => Promise<{ ok: boolean; rowCount?: number; schema?: ColumnSchema[]; error?: string } | null>
  discoverSchema: (sourceId: string, boardId: string) => Promise<ColumnSchema[]>

  // Q&A
  loadQAHistory: (boardId: string, limit?: number) => Promise<void>
  askQuestion: (boardId: string, sessionId: string, question: string) => Promise<void>

  // NL → Spec generation
  generateSpec: (prompt: string, sessionId: string, boardId?: string) => Promise<void>

  // Cache query
  queryCache: (
    boardId: string,
    sql: string
  ) => Promise<{ columns: string[]; rows: unknown[][]; rowCount: number } | null>

  // Session binding
  applySession: (sessionId: string, boardId: string) => Promise<void>
  detachSession: (sessionId: string) => Promise<void>
  getSessionBoard: (sessionId: string) => Promise<string | null>

  clearError: () => void
}

export const useBoardStore = create<BoardStore>((set, _get) => ({
  boards: [],
  selectedBoardId: null,
  versions: {},
  sources: {},
  schedules: {},
  qaHistory: {},
  isLoading: false,
  error: null,

  // ─── Board CRUD ───────────────────────────────────────────────────────

  loadBoards: async () => {
    set({ isLoading: true, error: null })
    try {
      const boards = await inv<Board[]>('boards:list')
      set({ boards: boards ?? [] })
    } catch (e) {
      set({ error: String(e) })
    } finally {
      set({ isLoading: false })
    }
  },

  createBoard: async (data) => {
    try {
      const board = await invOrThrow<Board>('boards:create', data)
      if (board) set((s) => ({ boards: [...s.boards, board] }))
      return board ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  updateBoard: async (id, updates, options) => {
    try {
      const board = await invOrThrow<Board>('boards:update', {
        id,
        ...updates,
        forceVersion: options?.forceVersion ?? false,
      })
      if (board) {
        set((s) => ({ boards: s.boards.map((b) => (b.id === id ? board : b)) }))
      }
      return board ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  deleteBoard: async (id) => {
    try {
      await invOrThrow('boards:delete', { id })
      set((s) => ({
        boards: s.boards.filter((b) => b.id !== id),
        selectedBoardId: s.selectedBoardId === id ? null : s.selectedBoardId,
      }))
    } catch (e) {
      set({ error: String(e) })
    }
  },

  duplicateBoard: async (id) => {
    try {
      const board = await invOrThrow<Board>('boards:duplicate', { id })
      if (board) set((s) => ({ boards: [...s.boards, board] }))
      return board ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  selectBoard: (id) => set({ selectedBoardId: id }),

  exportBoard: async (id) => {
    try {
      return (await invOrThrow<string>('boards:export', { id })) ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  importBoard: async (json) => {
    try {
      const board = await invOrThrow<Board>('boards:import', { json })
      if (board) set((s) => ({ boards: [...s.boards, board] }))
      return board ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  // ─── Versions ─────────────────────────────────────────────────────────

  loadVersions: async (boardId) => {
    const versions = await inv<BoardVersion[]>('boards:list-versions', { boardId })
    if (versions) {
      set((s) => ({ versions: { ...s.versions, [boardId]: versions } }))
    }
  },

  restoreVersion: async (boardId, version) => {
    try {
      const board = await invOrThrow<Board>('boards:restore-version', { boardId, version })
      if (board) {
        set((s) => ({
          boards: s.boards.map((b) => (b.id === boardId ? board : b)),
        }))
      }
    } catch (e) {
      set({ error: String(e) })
    }
  },

  pruneVersions: async (boardId, keepCount) => {
    await inv('boards:prune-versions', { boardId, keepCount })
  },

  // ─── Sources ──────────────────────────────────────────────────────────

  loadSources: async (boardId) => {
    const sources = await inv<BoardSource[]>('board-sources:list', { boardId })
    if (sources) {
      set((s) => ({ sources: { ...s.sources, [boardId]: sources } }))
    }
  },

  addSource: async (data) => {
    try {
      const source = await invOrThrow<BoardSource>('board-sources:add', data)
      if (source) {
        set((s) => ({
          sources: {
            ...s.sources,
            [data.boardId]: [...(s.sources[data.boardId] ?? []), source],
          },
        }))
      }
      return source ?? null
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  removeSource: async (sourceId, boardId) => {
    try {
      await invOrThrow('board-sources:remove', { sourceId })
      set((s) => ({
        sources: {
          ...s.sources,
          [boardId]: (s.sources[boardId] ?? []).filter((src) => src.id !== sourceId),
        },
      }))
    } catch (e) {
      set({ error: String(e) })
    }
  },

  updateSource: async (sourceId, boardId, updates) => {
    try {
      await invOrThrow('board-sources:update', { sourceId, updates })
      // Reload sources to get fresh data
      const sources = await inv<BoardSource[]>('board-sources:list', { boardId })
      set((s) => ({ sources: { ...s.sources, [boardId]: sources ?? [] } }))
    } catch (e) {
      set({ error: String(e) })
    }
  },

  // ─── Schedule ─────────────────────────────────────────────────────────

  loadSchedule: async (boardId) => {
    const schedule = await inv<BoardSchedule | null>('board-schedule:get', { boardId })
    set((s) => ({ schedules: { ...s.schedules, [boardId]: schedule ?? null } }))
  },

  setSchedule: async (data) => {
    try {
      const schedule = await invOrThrow<BoardSchedule>('board-schedule:set', data)
      if (schedule) {
        set((s) => ({ schedules: { ...s.schedules, [data.boardId]: schedule } }))
      }
    } catch (e) {
      set({ error: String(e) })
    }
  },

  triggerRefresh: async (boardId) => {
    await inv('board-refresh:trigger', { boardId })
  },

  // ─── Source Actions ───────────────────────────────────────────────────

  testSource: async (sourceId, boardId) => {
    try {
      return (
        (await invOrThrow<{
          ok: boolean
          rowCount?: number
          schema?: ColumnSchema[]
          error?: string
        }>('board-sources:test', { sourceId, boardId })) ?? null
      )
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  discoverSchema: async (sourceId, boardId) => {
    try {
      const schema = await invOrThrow<ColumnSchema[]>('board-sources:discover-schema', {
        sourceId,
        boardId,
      })
      return schema ?? []
    } catch (e) {
      set({ error: String(e) })
      return []
    }
  },

  // ─── Q&A ──────────────────────────────────────────────────────────────

  loadQAHistory: async (boardId, limit) => {
    const history = await inv<BoardQA[]>('board-qa:history', { boardId, limit })
    if (history) {
      set((s) => ({ qaHistory: { ...s.qaHistory, [boardId]: history } }))
    }
  },

  askQuestion: async (boardId, sessionId, question) => {
    try {
      await invOrThrow('board-qa:ask', { boardId, sessionId, question })
    } catch (e) {
      set({ error: String(e) })
    }
  },

  // ─── NL → Spec ────────────────────────────────────────────────────────

  generateSpec: async (prompt, sessionId, boardId) => {
    try {
      await invOrThrow('board:generate-spec', { prompt, sessionId, boardId })
    } catch (e) {
      set({ error: String(e) })
    }
  },

  // ─── Cache ────────────────────────────────────────────────────────────

  queryCache: async (boardId, sql) => {
    try {
      return (
        (await invOrThrow<{ columns: string[]; rows: unknown[][]; rowCount: number }>(
          'board-cache:query',
          { boardId, sql }
        )) ?? null
      )
    } catch (e) {
      set({ error: String(e) })
      return null
    }
  },

  clearError: () => set({ error: null }),

  // Session binding
  applySession: async (sessionId, boardId) => {
    await inv('board:apply-session', { sessionId, boardId })
  },

  detachSession: async (sessionId) => {
    await inv('board:detach-session', { sessionId })
  },

  getSessionBoard: async (sessionId) => {
    const result = await inv<{ boardId: string | null }>('board:get-session', { sessionId })
    return result?.boardId ?? null
  },
}))
