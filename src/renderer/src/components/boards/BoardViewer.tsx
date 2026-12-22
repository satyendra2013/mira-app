import { useEffect, useState, useCallback, useRef } from 'react'
import { clsx } from 'clsx'
import {
  RefreshCw,
  Clock,
  MessageSquare,
  Plus,
  Edit3,
  Save,
  X,
  Database,
  AlertCircle,
  Lightbulb,
} from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'

import { useBoardStore } from '../../store/boardStore'
import { BoardGrid, LAYOUT_PRESETS, generatePresetLayout } from './BoardGrid'
import { BoardQAPanel } from './BoardQAPanel'
import { BoardFilters } from './BoardFilters'
import { BoardRefreshIndicator } from './BoardRefreshIndicator'
import { applyFiltersToSql } from './board-sql-utils'

interface BoardViewerProps {
  readonly boardId: string
  readonly onShowVersions?: () => void
}

export function BoardViewer({ boardId, onShowVersions }: BoardViewerProps): JSX.Element {
  const { boards, updateBoard, loadSources, loadSchedule, sources, schedules, triggerRefresh } =
    useBoardStore()

  const board = boards.find((b) => b.id === boardId)
  const boardSources = sources[boardId] ?? []
  const schedule = schedules[boardId]

  const [isEditing, setIsEditing] = useState(false)
  const [editName, setEditName] = useState('')
  const [editDesc, setEditDesc] = useState('')
  const [editTags, setEditTags] = useState('')
  const [showQA, setShowQA] = useState(false)
  const [isRefreshing, setIsRefreshing] = useState(false)

  // Fire a resize event after the Q&A panel animation completes (200ms) so that
  // chart libraries remeasure their containers when the grid width changes.
  useEffect(() => {
    const t = setTimeout(() => globalThis.dispatchEvent(new Event('resize')), 250)
    return () => clearTimeout(t)
  }, [showQA])
  const [activeFilters, setActiveFilters] = useState<Record<string, unknown>>({})
  const [activePreset, setActivePreset] = useState<string | null>(null)
  const [qaSessionId] = useState(() => `board-qa-${boardId}-${Date.now()}`)
  const [qaWidth, setQaWidth] = useState(360)
  const isDraggingRef = useRef(false)
  const dragStartXRef = useRef(0)
  const dragStartWidthRef = useRef(360)

  const handleDragStart = useCallback(
    (e: React.MouseEvent) => {
      isDraggingRef.current = true
      dragStartXRef.current = e.clientX
      dragStartWidthRef.current = qaWidth
      e.preventDefault()
      const onMove = (ev: MouseEvent): void => {
        if (!isDraggingRef.current) return
        const delta = dragStartXRef.current - ev.clientX
        const next = Math.min(700, Math.max(280, dragStartWidthRef.current + delta))
        setQaWidth(next)
      }
      const onUp = (): void => {
        isDraggingRef.current = false
        document.removeEventListener('mousemove', onMove)
        document.removeEventListener('mouseup', onUp)
      }
      document.addEventListener('mousemove', onMove)
      document.addEventListener('mouseup', onUp)
    },
    [qaWidth]
  )

  // Panel data cache — maps panelId to query results
  const [panelData, setPanelData] = useState<
    Record<string, { columns: string[]; rows: unknown[][] }>
  >({})

  // Auto-refresh once on mount if the cache is empty but sources + panels exist.
  // This covers reused/external sources (Snowflake, SQL, MCP) that have no cached data yet.
  const autoRefreshedRef = useRef(false)

  useEffect(() => {
    loadSources(boardId)
    loadSchedule(boardId)
  }, [boardId, loadSources, loadSchedule])

  useEffect(() => {
    if (board) {
      setEditName(board.name)
      setEditDesc(board.description)
      setEditTags(board.tags.join(', '))
    }
  }, [board])

  // Execute panel queries against cache, applying active global filters
  const refreshPanelData = useCallback(async () => {
    if (!board) return
    const { queryCache } = useBoardStore.getState()
    const newData: Record<string, { columns: string[]; rows: unknown[][] }> = {}

    for (const panel of board.spec.panels) {
      if (panel.query) {
        const sql = applyFiltersToSql(panel.query, activeFilters)
        const result = await queryCache(boardId, sql)
        if (result && result.rows.length > 0) {
          newData[panel.id] = { columns: result.columns, rows: result.rows }
        }
      }
    }
    // Merge: only update panels that returned data so a failed/empty re-query
    // doesn't wipe out panels that already have good data rendered.
    setPanelData((prev) => {
      if (Object.keys(newData).length === 0) return prev
      return { ...prev, ...newData }
    })
  }, [boardId, board, activeFilters])

  useEffect(() => {
    void refreshPanelData()
  }, [refreshPanelData])

  // Auto-trigger a refresh once if the cache comes back empty but sources + panels exist.
  // This covers reused/external sources (Snowflake, SQL, MCP) that have no cached data yet.
  useEffect(() => {
    if (autoRefreshedRef.current) return
    const hasPanels = (board?.spec.panels.length ?? 0) > 0
    const hasSources = boardSources.length > 0
    if (hasPanels && hasSources && Object.keys(panelData).length === 0) {
      autoRefreshedRef.current = true
      void triggerRefresh(boardId).then(() => refreshPanelData())
    }
  }, [panelData, board, boardSources, boardId, triggerRefresh, refreshPanelData])

  // Listen for refresh-complete events from the main process
  // and re-query the cache so panels update in real time
  useEffect(() => {
    const api = (globalThis as Record<string, unknown>).api as {
      on: (event: string, cb: unknown) => (() => void) | undefined
    }
    const unsub = api.on(
      'board:refresh-complete',
      (payload: { boardId: string; status: string }) => {
        if (payload.boardId === boardId && payload.status === 'success') {
          void refreshPanelData()
        }
      }
    )
    return () => unsub?.()
  }, [boardId, refreshPanelData])

  const handleRefresh = async (): Promise<void> => {
    setIsRefreshing(true)
    await triggerRefresh(boardId)
    await refreshPanelData()
    setIsRefreshing(false)
  }

  // Board-specific keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      // Do not fire shortcuts while the user is typing in an input or textarea
      const target = e.target as HTMLElement
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
        return
      const meta = e.metaKey || e.ctrlKey
      // Cmd/Ctrl+R → Refresh board data
      if (meta && e.key === 'r') {
        e.preventDefault()
        void handleRefresh()
      }
      // Cmd/Ctrl+Shift+Q → Toggle Q&A panel
      if (meta && e.shiftKey && e.key.toLowerCase() === 'q') {
        e.preventDefault()
        setShowQA((v) => !v)
      }
    }
    globalThis.addEventListener('keydown', onKey)
    return () => globalThis.removeEventListener('keydown', onKey)
  }, [boardId]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleSaveEdits = async (): Promise<void> => {
    if (!board) return
    await updateBoard(boardId, {
      name: editName,
      description: editDesc,
      tags: editTags
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
    })
    setIsEditing(false)
  }

  const handlePanelUpdate = useCallback(
    async (panelId: string, query: string, manuallyEdited: boolean) => {
      if (!board) return
      const updatedPanels = board.spec.panels.map((p) =>
        p.id === panelId ? { ...p, query, queryManuallyEdited: manuallyEdited } : p
      )
      await updateBoard(boardId, {
        spec: { ...board.spec, panels: updatedPanels },
      })
      // Re-fetch data for the updated panel, applying active filters + stripping unset placeholders
      const { queryCache } = useBoardStore.getState()
      const execSql = applyFiltersToSql(query, activeFilters)
      const result = await queryCache(boardId, execSql)
      if (result) {
        setPanelData((prev) => ({
          ...prev,
          [panelId]: { columns: result.columns, rows: result.rows },
        }))
      }
    },
    [board, boardId, updateBoard, activeFilters]
  )

  if (!board) {
    return (
      <div className="flex-1 flex items-center justify-center text-xs text-text-muted">
        Board not found
      </div>
    )
  }

  const panels = board.spec.panels
  const layout = board.layout

  let gridContent: JSX.Element
  if (panels.length === 0) {
    gridContent = (
      <div className="flex items-center justify-center h-full">
        <div className="text-center space-y-3 max-w-xs">
          <div className="w-12 h-12 rounded-xl bg-accent-blue/10 flex items-center justify-center mx-auto">
            <Plus size={24} className="text-accent-blue" />
          </div>
          <h3 className="text-sm font-medium text-text-primary">Empty board</h3>
          <p className="text-xs text-text-muted">
            This board has no panels yet. Add data sources and panels to get started.
          </p>
        </div>
      </div>
    )
  } else if (boardSources.length === 0) {
    gridContent = (
      <div className="flex items-center justify-center h-full">
        <div className="text-center space-y-3 max-w-xs">
          <div className="w-12 h-12 rounded-xl bg-accent-orange/10 flex items-center justify-center mx-auto">
            <Database size={24} className="text-accent-orange" />
          </div>
          <h3 className="text-sm font-medium text-text-primary">No data source</h3>
          <p className="text-xs text-text-muted">
            Connect a data source in the Edit tab to start loading data into panels.
          </p>
        </div>
      </div>
    )
  } else if (isRefreshing) {
    gridContent = (
      <div className="flex items-center justify-center h-full gap-2 text-xs text-text-muted">
        <RefreshCw size={14} className="animate-spin" />
        Loading data…
      </div>
    )
  } else if (Object.keys(panelData).length === 0) {
    gridContent = (
      <div className="flex items-center justify-center h-full">
        <div className="text-center space-y-3 max-w-xs">
          <div className="w-12 h-12 rounded-xl bg-surface-overlay flex items-center justify-center mx-auto">
            <AlertCircle size={24} className="text-text-muted" />
          </div>
          <h3 className="text-sm font-medium text-text-primary">No data loaded</h3>
          <p className="text-xs text-text-muted leading-relaxed">
            The cache is empty. Click Load Data to fetch from your connected source.
          </p>
          <button
            onClick={() => void handleRefresh()}
            className="flex items-center gap-2 mx-auto px-4 py-2 rounded-lg bg-accent-blue text-white text-xs font-medium hover:bg-accent-hover transition-colors"
          >
            <RefreshCw size={13} />
            Load Data
          </button>
        </div>
      </div>
    )
  } else {
    gridContent = (
      <BoardGrid
        panels={panels}
        layout={layout}
        panelData={panelData}
        boardId={boardId}
        sources={boardSources}
        activeFilters={activeFilters}
        isEditing={isEditing}
        onLayoutChange={(newLayout) => {
          if (board) {
            updateBoard(boardId, { layout: newLayout })
          }
        }}
        onPanelUpdate={handlePanelUpdate}
      />
    )
  }

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden">
      {/* Board Header */}
      <div className="px-4 py-3 border-b border-border-subtle bg-surface-raised shrink-0">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3 min-w-0">
            {isEditing ? (
              <div className="flex items-center gap-2">
                <input
                  autoFocus
                  value={editName}
                  onChange={(e) => setEditName(e.target.value)}
                  className="text-sm font-semibold bg-surface-overlay border border-border-subtle rounded px-2 py-1 text-text-primary focus:outline-none focus:border-accent-blue"
                />
                <button
                  onClick={handleSaveEdits}
                  className="p-1 rounded bg-accent-blue text-white hover:bg-accent-hover transition-colors"
                >
                  <Save size={14} />
                </button>
                <button
                  onClick={() => setIsEditing(false)}
                  className="p-1 rounded text-text-muted hover:text-text-primary transition-colors"
                >
                  <X size={14} />
                </button>
              </div>
            ) : (
              <>
                <h2 className="text-sm font-semibold text-text-primary truncate">{board.name}</h2>
                <button
                  onClick={() => setIsEditing(true)}
                  className="p-1 rounded text-text-muted hover:text-text-primary transition-colors"
                >
                  <Edit3 size={12} />
                </button>
              </>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <button
              title="Refresh data"
              onClick={handleRefresh}
              disabled={isRefreshing}
              className={clsx(
                'p-1.5 rounded text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors',
                isRefreshing && 'animate-spin'
              )}
            >
              <RefreshCw size={14} />
            </button>
            {onShowVersions && (
              <button
                title="Version history"
                onClick={onShowVersions}
                className="p-1.5 rounded text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors"
              >
                <Clock size={14} />
              </button>
            )}
            <button
              title="Ask about data"
              onClick={() => setShowQA(!showQA)}
              className={clsx(
                'p-1.5 rounded transition-colors',
                showQA
                  ? 'bg-accent-blue/15 text-accent-blue'
                  : 'text-text-muted hover:text-text-primary hover:bg-surface-overlay'
              )}
            >
              <MessageSquare size={14} />
            </button>
          </div>
        </div>

        {/* Description and tags in edit mode */}
        {isEditing && (
          <div className="mt-2 space-y-2">
            <input
              value={editDesc}
              onChange={(e) => setEditDesc(e.target.value)}
              placeholder="Description..."
              className="w-full text-xs bg-surface-overlay border border-border-subtle rounded px-2 py-1 text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue"
            />
            <input
              value={editTags}
              onChange={(e) => setEditTags(e.target.value)}
              onKeyDown={(e) => {
                // Prevent Enter from bubbling and accidentally submitting parent forms
                if (e.key === 'Enter') e.stopPropagation()
              }}
              placeholder="Tags (comma-separated, e.g. finance, q1, trading)..."
              className="w-full text-xs bg-surface-overlay border border-border-subtle rounded px-2 py-1 text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue"
            />
            {/* Tag preview pills */}
            {editTags.trim() && (
              <div className="flex flex-wrap gap-1">
                {editTags
                  .split(',')
                  .map((t) => t.trim())
                  .filter(Boolean)
                  .map((tag) => (
                    <span
                      key={tag}
                      className="px-2 py-0.5 rounded-full bg-accent-blue/15 text-accent-blue text-2xs"
                    >
                      {tag}
                    </span>
                  ))}
              </div>
            )}
            {/* Layout preset selector */}
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-2xs text-text-muted font-medium">Layout:</span>
              {LAYOUT_PRESETS.map((preset) => {
                const isActive = activePreset === preset.id
                return (
                  <button
                    key={preset.id}
                    title={preset.description}
                    onClick={() => {
                      if (board) {
                        const newLayout = generatePresetLayout(board.spec.panels, preset.id)
                        updateBoard(boardId, { layout: newLayout })
                        setActivePreset(preset.id)
                        // Fire resize so chart libraries remeasure their containers,
                        // especially when the Q&A panel is open and the grid is narrower.
                        setTimeout(() => globalThis.dispatchEvent(new Event('resize')), 50)
                      }
                    }}
                    className={clsx(
                      'px-2 py-0.5 rounded text-2xs font-medium transition-colors border',
                      isActive
                        ? 'bg-accent-blue text-white border-accent-blue shadow-sm'
                        : 'text-text-muted hover:text-text-primary hover:bg-surface-hover border-border-subtle'
                    )}
                  >
                    {preset.label}
                  </button>
                )
              })}
            </div>
            {/* Drag & resize guidance */}
            <div className="flex items-center gap-2 px-2.5 py-1.5 rounded-md bg-surface-raised border border-border-subtle">
              <Lightbulb size={12} className="shrink-0 text-text-muted" />
              <span className="text-2xs text-text-muted">
                Drag panels by their header to reorder • Resize from the bottom-right corner
              </span>
            </div>
          </div>
        )}

        {/* Board metadata */}
        {!isEditing && (
          <div className="flex items-center gap-3 mt-1.5 text-2xs text-text-muted">
            {board.description && <span className="truncate max-w-xs">{board.description}</span>}
            <span>
              {panels.length} panel{panels.length === 1 ? '' : 's'}
            </span>
            <span>
              {boardSources.length} source{boardSources.length === 1 ? '' : 's'}
            </span>
            {schedule && schedule.cadenceType !== 'manual' && (
              <span className="flex items-center gap-0.5">
                <Clock size={9} />
                {schedule.cadenceType === 'interval'
                  ? `Every ${Math.round(Number(schedule.cadenceExpr) / 60000)}min`
                  : schedule.cadenceExpr}
              </span>
            )}
          </div>
        )}
      </div>

      {/* Global Filters */}
      {board.spec.globalFilters && board.spec.globalFilters.length > 0 && (
        <BoardFilters
          boardId={boardId}
          filters={board.spec.globalFilters}
          sources={boardSources}
          activeFilters={activeFilters}
          onFilterChange={setActiveFilters}
        />
      )}

      {/* Main content area */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* Board grid — min-w-0 lets it shrink when Q&A panel is open */}
        <div className="flex-1 min-w-0 overflow-hidden">{gridContent}</div>

        {/* Q&A Panel (slide-in from right, user-resizable) */}
        <AnimatePresence>
          {showQA && (
            <motion.div
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: qaWidth, opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="shrink-0 overflow-hidden flex border-l border-border-subtle"
              style={{ width: qaWidth }}
            >
              {/* Drag-to-resize handle */}
              <button
                type="button"
                aria-label="Drag to resize Q&A panel"
                className="w-1 shrink-0 cursor-col-resize hover:bg-accent-blue/40 active:bg-accent-blue/60 transition-colors focus:outline-none focus:bg-accent-blue/40"
                onMouseDown={handleDragStart}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft') setQaWidth((w) => Math.max(280, w - 20))
                  if (e.key === 'ArrowRight') setQaWidth((w) => Math.min(700, w + 20))
                }}
                title="Drag to resize"
              />
              <div className="flex-1 min-w-0">
                <BoardQAPanel
                  boardId={boardId}
                  sessionId={qaSessionId}
                  onClose={() => setShowQA(false)}
                />
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Status bar */}
      <div className="px-4 py-1.5 border-t border-border-subtle bg-surface-base flex items-center gap-4 text-2xs text-text-muted shrink-0">
        <BoardRefreshIndicator boardId={boardId} sourceCount={boardSources.length} compact />
        <span>
          {boardSources.length} source{boardSources.length === 1 ? '' : 's'}
        </span>
        <span>
          {board.spec.panels.length} panel{board.spec.panels.length === 1 ? '' : 's'}
        </span>
      </div>
    </div>
  )
}
