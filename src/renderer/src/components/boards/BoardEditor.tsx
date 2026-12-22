import { useState, useRef, useEffect } from 'react'
import { clsx } from 'clsx'
import {
  Trash2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Code2,
  Pencil,
  Play,
  Send,
  Loader2,
  AlertCircle,
  Eye,
} from 'lucide-react'
import { PanelTypeIcon } from '../../lib/panel-icons'
import { motion, AnimatePresence } from 'framer-motion'

import { useBoardStore } from '../../store/boardStore'
import { BoardSourceManager } from './BoardSourceManager'
import { BoardPanel } from './BoardPanel'
import type { PanelSpec, BoardSpec, LayoutItem } from '../../../../shared/board-types'
import { v4 as uuidv4 } from 'uuid'

interface BoardEditorProps {
  boardId: string
}

// ─── Helpers for parsing NAE final content into a board spec ──────────────────

function extractJson(content: string): string | null {
  const fenced = /```(?:json)?\s*\n?([\s\S]*?)\n?```/.exec(content)
  if (fenced) return fenced[1]
  const bare = /\{[\s\S]*\}/.exec(content)
  return bare ? bare[0] : null
}

function panelGridW(type: string): number {
  if (type === 'kpi') return 3
  if (type === 'table') return 12
  return 6
}

function panelGridH(type: string): number {
  if (type === 'kpi') return 2
  if (type === 'table') return 4
  return 4
}

function layoutFromPanels(panels: PanelSpec[]): LayoutItem[] {
  const layout: LayoutItem[] = []
  let x = 0
  let y = 0
  for (const p of panels) {
    const w = panelGridW(p.type)
    if (x + w > 12) {
      x = 0
      y += 2
    }
    layout.push({ panelId: p.id, x, y, w, h: panelGridH(p.type) })
    x += w
  }
  return layout
}

function parseSpecFromNaeContent(
  content: string
): { spec: BoardSpec; layout: LayoutItem[] } | null {
  try {
    const json = extractJson(content)
    if (!json) return null
    const parsed = JSON.parse(json)
    const panels: PanelSpec[] = parsed.panels ?? []
    if (panels.length === 0) return null
    // Normalize panels
    for (const panel of panels) {
      panel.id ||= `panel_${Math.random().toString(36).slice(2, 8)}`
      panel.sourceAliases ||= []
      panel.plotlyTrace ||= {}
      panel.queryManuallyEdited ??= false
      panel.explanation ||= ''
    }
    const panelMap = new Map(panels.map((p) => [p.id, p]))
    let layout: LayoutItem[] = parsed.layout?.length ? parsed.layout : layoutFromPanels(panels)
    layout = layout.map((li) => {
      const panel = panelMap.get(li.panelId)
      const minH = panelGridH(panel?.type ?? '')
      return { ...li, h: Math.max(li.h, minH) }
    })
    return {
      spec: { panels, globalFilters: parsed.globalFilters ?? [], theme: parsed.theme ?? 'auto' },
      layout,
    }
  } catch {
    return null
  }
}

// ─── Constants ──────────────────────────────────────────────────────────────

const PANEL_TYPE_LABELS: Record<string, string> = {
  kpi: 'KPI',
  line: 'Line Chart',
  bar: 'Bar Chart',
  pie: 'Pie Chart',
  donut: 'Donut',
  scatter: 'Scatter',
  table: 'Table',
  area: 'Area Chart',
  heatmap: 'Heatmap',
  markdown: 'Text',
  funnel: 'Funnel',
  histogram: 'Histogram',
  box: 'Box Plot',
  waterfall: 'Waterfall',
}

export function BoardEditor({ boardId }: Readonly<BoardEditorProps>): JSX.Element {
  const { boards, updateBoard, generateSpec, queryCache, sources } = useBoardStore()
  const board = boards.find((b) => b.id === boardId)
  const boardSources = sources[boardId] ?? []

  const [activeSection, setActiveSection] = useState<'panels' | 'sources' | 'schedule'>('panels')
  // Per-panel SQL editing state
  const [expandedQueries, setExpandedQueries] = useState<Record<string, boolean>>({})
  const [editingQueries, setEditingQueries] = useState<Record<string, boolean>>({})
  const [queryEdits, setQueryEdits] = useState<Record<string, string>>({})
  const [sqlResults, setSqlResults] = useState<
    Record<string, { columns: string[]; rows: unknown[][] } | null>
  >({})
  const [sqlRunning, setSqlRunning] = useState<Record<string, boolean>>({})
  const [sqlErrors, setSqlErrors] = useState<Record<string, string | null>>({})
  // Refine with AI
  const [refinePrompt, setRefinePrompt] = useState('')
  const [isRefining, setIsRefining] = useState(false)
  const [refineError, setRefineError] = useState<string | null>(null)
  const [pendingRefineText, setPendingRefineText] = useState<string | null>(null)
  const [showPreview, setShowPreview] = useState(false)
  const [previewData, setPreviewData] = useState<
    Record<string, { columns: string[]; rows: unknown[][] } | null>
  >({})
  const [previewLoading, setPreviewLoading] = useState(false)
  const sessionIdRef = useRef(uuidv4())
  const isRefiningRef = useRef(false)

  // Keep ref in sync with state
  isRefiningRef.current = isRefining

  // Listen for nae:final event to catch board spec generation responses
  useEffect(() => {
    const handleNaeFinal = (payload: { queryId: string; content: string }): void => {
      if (!payload.queryId.startsWith('board-spec-')) return
      if (!isRefiningRef.current) return
      const spec = parseSpecFromNaeContent(payload.content)
      if (spec) {
        void updateBoard(boardId, { spec: spec.spec, layout: spec.layout })
        setIsRefining(false)
        setPendingRefineText(null)
        setRefineError(null)
      } else {
        setRefineError('Could not parse the AI response. Try again with a clearer request.')
        setIsRefining(false)
      }
    }

    const handleSpecGenerated = (payload: {
      boardId: string
      spec: BoardSpec
      layout: LayoutItem[]
    }): void => {
      if (payload.boardId !== boardId) return
      void updateBoard(boardId, { spec: payload.spec, layout: payload.layout })
      setIsRefining(false)
      setPendingRefineText(null)
      setRefineError(null)
    }

    const api = (globalThis as Record<string, unknown>).api as {
      on: (event: string, cb: unknown) => (() => void) | undefined
    }
    const unsub1 = api.on('nae:final', handleNaeFinal)
    const unsub2 = api.on('board:spec-generated', handleSpecGenerated)
    return () => {
      unsub1?.()
      unsub2?.()
    }
  }, [boardId, updateBoard])

  if (!board) {
    return (
      <div className="flex-1 flex items-center justify-center text-xs text-text-muted">
        Board not found
      </div>
    )
  }

  const handleRemovePanel = async (panelId: string): Promise<void> => {
    const updatedSpec = {
      ...board.spec,
      panels: board.spec.panels.filter((p) => p.id !== panelId),
    }
    const updatedLayout = board.layout.filter((l) => l.panelId !== panelId)
    await updateBoard(boardId, { spec: updatedSpec, layout: updatedLayout })
  }

  const handleRunSQL = async (panelId: string, sql: string): Promise<void> => {
    if (!sql.trim()) return
    setSqlRunning((r) => ({ ...r, [panelId]: true }))
    setSqlErrors((e) => ({ ...e, [panelId]: null }))
    try {
      const result = await queryCache(boardId, sql)
      setSqlResults((r) => ({ ...r, [panelId]: result }))
    } catch (err) {
      setSqlErrors((e) => ({ ...e, [panelId]: err instanceof Error ? err.message : String(err) }))
      setSqlResults((r) => ({ ...r, [panelId]: null }))
    }
    setSqlRunning((r) => ({ ...r, [panelId]: false }))
  }

  const handleSaveQuery = async (panel: PanelSpec): Promise<void> => {
    const editedQuery = queryEdits[panel.id]
    if (editedQuery == null) return
    const updatedPanels = board.spec.panels.map((p) =>
      p.id === panel.id ? { ...p, query: editedQuery, queryManuallyEdited: true } : p
    )
    await updateBoard(boardId, { spec: { ...board.spec, panels: updatedPanels } })
    setEditingQueries((e) => ({ ...e, [panel.id]: false }))
  }

  const handleRefine = async (): Promise<void> => {
    if (!refinePrompt.trim()) return
    const submittedText = refinePrompt.trim()
    setIsRefining(true)
    setRefineError(null)
    setPendingRefineText(submittedText)
    setRefinePrompt('') // clear immediately so user can type next refinement
    try {
      await generateSpec(submittedText, sessionIdRef.current, boardId)
      // Don't reset isRefining here — the event listener handles it when the spec arrives
    } catch {
      setRefineError('Failed to refine — check that the AI engine is running.')
      setIsRefining(false)
    }
  }

  const handlePreview = async (): Promise<void> => {
    setPreviewLoading(true)
    setShowPreview(true)
    const results: Record<string, { columns: string[]; rows: unknown[][] } | null> = {}
    for (const panel of board.spec.panels) {
      const sql = panel.query
      if (sql?.trim()) {
        try {
          const res = await queryCache(boardId, sql)
          results[panel.id] = res
        } catch {
          results[panel.id] = null
        }
      } else {
        results[panel.id] = null
      }
    }
    setPreviewData(results)
    setPreviewLoading(false)
  }

  return (
    <div className="flex-1 overflow-auto p-4 bg-surface-base">
      <div className="max-w-4xl mx-auto space-y-4">
        {/* Section: Panels */}
        <Section
          title="Panels"
          count={board.spec.panels.length}
          isOpen={activeSection === 'panels'}
          onToggle={() => setActiveSection(activeSection === 'panels' ? 'sources' : 'panels')}
        >
          {/* Refining progress overlay */}
          {isRefining && (
            <div className="rounded-xl border border-accent-blue/20 bg-accent-blue/5 p-6 mb-3">
              <div className="text-center space-y-1">
                <Loader2 className="mx-auto h-7 w-7 animate-spin text-accent-blue" />
                <p className="text-sm font-medium text-text-primary">Refining your board…</p>
                <p className="text-xs text-text-muted">Updating panels based on your request</p>
              </div>
            </div>
          )}
          <div className="space-y-3">
            {board.spec.panels.map((panel, idx) => {
              const isExpanded = expandedQueries[panel.id] ?? false
              const isEditing = editingQueries[panel.id] ?? false
              const currentQuery = queryEdits[panel.id] ?? panel.query

              return (
                <div
                  key={panel.id}
                  className="rounded-xl border border-border-subtle bg-surface-base overflow-hidden"
                >
                  {/* Panel header */}
                  <div className="flex items-center gap-3 px-4 py-3">
                    <span className="flex items-center justify-center w-8 h-8 rounded-lg bg-surface-overlay text-text-secondary shrink-0">
                      <PanelTypeIcon type={panel.type} />
                    </span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-text-primary truncate">
                          {idx + 1}. {panel.title}
                        </span>
                        <span className="px-2 py-0.5 rounded-full text-2xs font-medium bg-surface-overlay text-text-muted shrink-0">
                          {PANEL_TYPE_LABELS[panel.type] ?? panel.type}
                        </span>
                        {panel.queryManuallyEdited && (
                          <span className="px-1.5 py-0.5 rounded-full text-2xs font-medium bg-accent-orange/10 text-accent-orange border border-accent-orange/20 shrink-0">
                            edited
                          </span>
                        )}
                      </div>
                      {panel.explanation && (
                        <p className="text-xs text-text-muted mt-1 leading-relaxed line-clamp-2">
                          {panel.explanation}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {!isEditing && (
                        <button
                          title="Edit SQL query"
                          onClick={() => {
                            setQueryEdits((o) => ({ ...o, [panel.id]: panel.query ?? '' }))
                            setEditingQueries((e) => ({ ...e, [panel.id]: true }))
                            setExpandedQueries((e) => ({ ...e, [panel.id]: true }))
                          }}
                          className="p-1.5 rounded text-text-muted hover:text-accent-blue hover:bg-accent-blue/5 transition-colors"
                        >
                          <Pencil size={14} />
                        </button>
                      )}
                      <button
                        title={isExpanded ? 'Collapse' : 'Show SQL'}
                        onClick={() =>
                          setExpandedQueries((e) => ({ ...e, [panel.id]: !isExpanded }))
                        }
                        className="p-1.5 rounded text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors"
                      >
                        {isExpanded ? <ChevronUp size={14} /> : <Code2 size={14} />}
                      </button>
                      <button
                        title="Remove panel"
                        onClick={() => handleRemovePanel(panel.id)}
                        className="p-1.5 rounded text-text-muted hover:text-accent-red hover:bg-accent-red/10 transition-colors"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>

                  {/* SQL section */}
                  <AnimatePresence>
                    {isExpanded && (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.15 }}
                        className="overflow-hidden border-t border-border-subtle"
                      >
                        <div className="px-4 pt-3 pb-4 space-y-3 bg-surface-raised">
                          <div className="flex items-center justify-between">
                            <span className="text-2xs font-semibold text-text-muted uppercase tracking-wider flex items-center gap-1">
                              <Code2 size={10} /> SQL Query
                            </span>
                          </div>
                          {isEditing ? (
                            <>
                              <textarea
                                value={currentQuery}
                                onChange={(e) =>
                                  setQueryEdits((o) => ({ ...o, [panel.id]: e.target.value }))
                                }
                                rows={6}
                                spellCheck={false}
                                className="w-full text-xs font-mono bg-surface-overlay border border-border-subtle rounded-lg px-4 py-3 text-text-primary focus:border-accent-blue focus:outline-none resize-y"
                              />
                              <div className="flex items-center gap-2">
                                <button
                                  onClick={() => void handleSaveQuery(panel)}
                                  className="px-3 py-1.5 rounded-lg bg-accent-blue text-white text-2xs font-medium hover:bg-accent-hover transition-colors"
                                >
                                  Save
                                </button>
                                <button
                                  onClick={() => void handleRunSQL(panel.id, currentQuery)}
                                  disabled={sqlRunning[panel.id] || !currentQuery?.trim()}
                                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-accent-green/10 border border-accent-green/20 text-accent-green text-2xs font-medium hover:bg-accent-green/20 disabled:opacity-50 transition-colors"
                                >
                                  {sqlRunning[panel.id] ? (
                                    <Loader2 size={11} className="animate-spin" />
                                  ) : (
                                    <Play size={11} />
                                  )}
                                  Run
                                </button>
                                <button
                                  onClick={() =>
                                    setEditingQueries((e) => ({ ...e, [panel.id]: false }))
                                  }
                                  className="px-3 py-1.5 rounded-lg text-2xs text-text-muted hover:text-text-primary transition-colors"
                                >
                                  Cancel
                                </button>
                              </div>
                            </>
                          ) : (
                            <>
                              <pre className="text-xs font-mono text-text-secondary bg-surface-overlay rounded-lg px-4 py-3 overflow-x-auto whitespace-pre-wrap leading-relaxed">
                                {panel.query || (
                                  <span className="text-text-muted italic">No SQL query</span>
                                )}
                              </pre>
                              {panel.query && (
                                <button
                                  onClick={() => void handleRunSQL(panel.id, panel.query ?? '')}
                                  disabled={sqlRunning[panel.id]}
                                  className="flex items-center gap-1 px-3 py-1.5 rounded-lg bg-accent-green/10 border border-accent-green/20 text-accent-green text-2xs font-medium hover:bg-accent-green/20 disabled:opacity-50 transition-colors w-fit"
                                >
                                  {sqlRunning[panel.id] ? (
                                    <Loader2 size={11} className="animate-spin" />
                                  ) : (
                                    <Play size={11} />
                                  )}
                                  Run Query
                                </button>
                              )}
                            </>
                          )}

                          {/* SQL errors */}
                          {sqlErrors[panel.id] && (
                            <div className="flex items-center gap-2 rounded-lg border border-accent-red/30 bg-accent-red/5 px-3 py-2">
                              <AlertCircle size={12} className="text-accent-red shrink-0" />
                              <p className="text-2xs text-accent-red">{sqlErrors[panel.id]}</p>
                            </div>
                          )}

                          {/* SQL results */}
                          {sqlResults[panel.id] && (
                            <div className="rounded-lg border border-border-subtle bg-surface-overlay overflow-hidden">
                              <div className="px-4 py-2 border-b border-border-subtle bg-surface-base">
                                <span className="text-2xs font-semibold text-text-muted uppercase tracking-wider">
                                  Results ({sqlResults[panel.id]!.rows.length} rows)
                                </span>
                              </div>
                              <div className="overflow-auto max-h-52">
                                <table className="w-full text-xs">
                                  <thead>
                                    <tr className="bg-surface-base">
                                      {sqlResults[panel.id]!.columns.map((col) => (
                                        <th
                                          key={col}
                                          className="px-3 py-2 text-left font-medium text-text-muted border-b border-border-subtle whitespace-nowrap"
                                        >
                                          {col}
                                        </th>
                                      ))}
                                    </tr>
                                  </thead>
                                  <tbody>
                                    {sqlResults[panel.id]!.rows.slice(0, 25).map((row, ri) => (
                                      <tr
                                        key={ri}
                                        className="border-b border-border-subtle last:border-b-0 hover:bg-surface-base/50"
                                      >
                                        {row.map((cell, ci) => (
                                          <td
                                            key={ci}
                                            className="px-3 py-1.5 text-text-secondary whitespace-nowrap"
                                          >
                                            {cell == null ? (
                                              <span className="text-text-muted italic">null</span>
                                            ) : (
                                              String(cell)
                                            )}
                                          </td>
                                        ))}
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                              {sqlResults[panel.id]!.rows.length > 25 && (
                                <div className="px-4 py-1.5 border-t border-border-subtle bg-surface-base text-2xs text-text-muted">
                                  Showing 25 of {sqlResults[panel.id]!.rows.length} rows
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              )
            })}

            {/* Refine with AI */}
            <div className="pt-3 space-y-2 border-t border-border-subtle">
              <p className="text-2xs text-text-muted uppercase tracking-wider font-medium">
                Refine with AI
              </p>

              {/* Pending refinement chat bubble */}
              {pendingRefineText && (
                <div className="flex flex-col items-end gap-2 py-1">
                  {/* User message — right-aligned blue bubble */}
                  <div className="max-w-[90%] rounded-2xl bg-accent-blue px-4 py-2.5 shadow-sm">
                    <p className="text-xs font-medium text-white leading-relaxed">
                      {pendingRefineText}
                    </p>
                  </div>
                  {/* AI processing — left-aligned */}
                  {isRefining && (
                    <div className="w-full flex items-center gap-2.5 rounded-2xl bg-surface-overlay border border-border-subtle px-4 py-2.5">
                      <Loader2 size={13} className="animate-spin text-accent-blue shrink-0" />
                      <span className="text-xs text-text-secondary">
                        MIRA is updating your board…
                      </span>
                    </div>
                  )}
                  {refineError && (
                    <button
                      className="text-2xs text-accent-blue hover:underline"
                      onClick={() => {
                        setRefinePrompt(pendingRefineText)
                        setPendingRefineText(null)
                        setRefineError(null)
                      }}
                    >
                      ↩ Restore and retry
                    </button>
                  )}
                </div>
              )}

              {refineError && (
                <div className="flex items-center gap-2 rounded-lg border border-accent-red/30 bg-accent-red/5 px-3 py-2">
                  <AlertCircle size={12} className="text-accent-red shrink-0" />
                  <p className="text-xs text-accent-red">{refineError}</p>
                </div>
              )}

              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder='"Add a new KPI for total revenue", "Remove the pie chart", "Add a trend line"'
                  value={refinePrompt}
                  onChange={(e) => setRefinePrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleRefine()
                  }}
                  disabled={isRefining}
                  className="flex-1 rounded-lg border border-border-subtle bg-surface-raised px-3 py-2.5 text-xs text-text-primary placeholder:text-text-muted focus:border-accent-blue focus:outline-none"
                />
                <button
                  onClick={() => void handleRefine()}
                  disabled={!refinePrompt.trim() || isRefining}
                  className="flex items-center gap-1.5 rounded-lg bg-surface-overlay border border-border-subtle px-3 py-2.5 text-xs text-text-secondary hover:bg-surface-raised disabled:opacity-50 transition-colors"
                >
                  {isRefining ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
                  Refine
                </button>
              </div>
            </div>
          </div>
        </Section>

        {/* Preview */}
        <div className="rounded-xl border border-border-subtle bg-surface-raised overflow-hidden">
          <div className="flex items-center justify-between px-4 py-3 border-b border-border-subtle bg-surface-base">
            <span className="text-sm font-semibold text-text-primary flex items-center gap-2">
              <Eye size={14} className="text-accent-blue" />
              Board Preview
            </span>
            <div className="flex items-center gap-2">
              <button
                onClick={() => void handlePreview()}
                disabled={previewLoading || board.spec.panels.length === 0}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border-subtle bg-surface-overlay text-xs text-text-secondary hover:bg-surface-raised disabled:opacity-50 transition-colors"
              >
                {previewLoading ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Play size={12} />
                )}
                {showPreview ? 'Refresh' : 'Load Preview'}
              </button>
              {showPreview && (
                <button
                  onClick={() => setShowPreview(false)}
                  className="px-3 py-1.5 rounded-lg text-xs text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors"
                >
                  Hide
                </button>
              )}
            </div>
          </div>
          {showPreview &&
            (previewLoading ? (
              <div className="flex items-center justify-center gap-2 py-16">
                <Loader2 size={18} className="animate-spin text-accent-blue" />
                <span className="text-sm text-text-muted">Loading panel data…</span>
              </div>
            ) : (
              <div className="p-4 grid grid-cols-2 gap-4 max-h-[500px] overflow-y-auto">
                {board.spec.panels.map((panel) => {
                  const panelData = previewData[panel.id] ?? undefined
                  return (
                    <div
                      key={panel.id}
                      className={clsx(
                        'rounded-lg overflow-hidden border border-border-subtle',
                        panel.type === 'kpi' ? 'h-[120px]' : 'h-[240px]',
                        panel.type === 'table' && 'col-span-2 h-[200px]'
                      )}
                    >
                      <BoardPanel
                        panel={panel}
                        data={panelData ?? undefined}
                        boardId={boardId}
                        sources={boardSources}
                      />
                    </div>
                  )
                })}
              </div>
            ))}
          {!showPreview && (
            <div className="flex items-center justify-center py-10 text-xs text-text-muted">
              Click Load Preview to render all panels with live data
            </div>
          )}
        </div>

        {/* Section: Data Sources */}
        <Section
          title="Data Sources"
          count={boardSources.length}
          isOpen={activeSection === 'sources'}
          onToggle={() => setActiveSection(activeSection === 'sources' ? 'panels' : 'sources')}
        >
          <BoardSourceManager boardId={boardId} />
        </Section>

        {/* Section: Schedule */}
        <Section
          title="Refresh Schedule"
          count={0}
          isOpen={activeSection === 'schedule'}
          onToggle={() => setActiveSection(activeSection === 'schedule' ? 'panels' : 'schedule')}
        >
          <BoardScheduleEditor boardId={boardId} />
        </Section>
      </div>
    </div>
  )
}

// ─── Section Wrapper ────────────────────────────────────────────────────────

function Section({
  title,
  count,
  isOpen,
  onToggle,
  children,
}: Readonly<{
  title: string
  count: number
  isOpen: boolean
  onToggle: () => void
  children: React.ReactNode
}>): JSX.Element {
  return (
    <div className="bg-surface-raised rounded-lg border border-border-subtle overflow-hidden">
      <button
        onClick={onToggle}
        className="w-full flex items-center justify-between px-3 py-2.5 hover:bg-surface-overlay transition-colors"
      >
        <div className="flex items-center gap-2">
          {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <span className="text-xs font-semibold text-text-primary">{title}</span>
        </div>
        {count > 0 && (
          <span className="px-1.5 py-0.5 text-2xs rounded-full bg-surface-overlay text-text-muted">
            {count}
          </span>
        )}
      </button>
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="overflow-hidden"
          >
            <div className="px-3 pb-3">{children}</div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

// ─── Schedule Editor ────────────────────────────────────────────────────────

function BoardScheduleEditor({ boardId }: Readonly<{ boardId: string }>): JSX.Element {
  const { schedules, setSchedule, loadSchedule } = useBoardStore()
  const schedule = schedules[boardId]

  const [cadenceType, setCadenceType] = useState(schedule?.cadenceType ?? 'manual')
  const [cadenceExpr, setCadenceExpr] = useState(schedule?.cadenceExpr ?? '')
  const [isSaving, setIsSaving] = useState(false)

  const handleSave = async (): Promise<void> => {
    setIsSaving(true)
    await setSchedule({ boardId, cadenceType, cadenceExpr })
    await loadSchedule(boardId)
    setIsSaving(false)
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1.5">
        {(['manual', 'interval', 'cron', 'event'] as const).map((type) => (
          <button
            key={type}
            onClick={() => setCadenceType(type)}
            className={clsx(
              'px-2 py-1 rounded text-2xs font-medium transition-colors',
              cadenceType === type
                ? 'bg-accent-blue/15 text-accent-blue border border-accent-blue/30'
                : 'bg-surface-overlay text-text-muted border border-transparent hover:text-text-primary'
            )}
          >
            {type.charAt(0).toUpperCase() + type.slice(1)}
          </button>
        ))}
      </div>

      {cadenceType === 'interval' && (
        <div className="flex items-center gap-2 text-xs">
          <span className="text-text-muted">Every</span>
          <input
            type="number"
            value={cadenceExpr ? Math.round(Number(cadenceExpr) / 60000) : 30}
            onChange={(e) => setCadenceExpr(String(Number(e.target.value) * 60000))}
            min={1}
            className="w-16 bg-surface-overlay border border-border-subtle rounded px-2 py-1 text-text-primary focus:outline-none focus:border-accent-blue"
          />
          <span className="text-text-muted">minutes</span>
        </div>
      )}

      {cadenceType === 'cron' && (
        <input
          type="text"
          placeholder="Cron expression (e.g., 0 9 * * 1-5)"
          value={cadenceExpr}
          onChange={(e) => setCadenceExpr(e.target.value)}
          className="w-full text-xs bg-surface-overlay border border-border-subtle rounded px-2 py-1.5 text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue font-mono"
        />
      )}

      <button
        onClick={handleSave}
        disabled={isSaving}
        className="text-2xs font-medium px-3 py-1.5 rounded bg-accent-blue text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
      >
        {isSaving ? 'Saving...' : 'Save Schedule'}
      </button>

      {schedule?.lastRunAt && (
        <div className="text-2xs text-text-muted">
          Last run: {new Date(schedule.lastRunAt).toLocaleString()} — {schedule.lastStatus}
        </div>
      )}
    </div>
  )
}
