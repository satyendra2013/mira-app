/**
 * BoardSQLEditor — per-panel SQL editor with syntax highlighting, preview, and save.
 */

import { useState, useCallback, useRef } from 'react'
import { Play, RotateCcw, Save, X, Copy, Check, GripVertical } from 'lucide-react'
import type { PanelSpec, ColumnSchema, BoardSource } from '../../../../shared/board-types'
import { useBoardStore } from '../../store/boardStore'
import { applyFiltersToSql } from './board-sql-utils'

interface BoardSQLEditorProps {
  boardId: string
  panel: PanelSpec
  sources: BoardSource[]
  activeFilters: Record<string, unknown>
  onSave: (query: string, manuallyEdited: boolean) => void
  onClose: () => void
}

export function BoardSQLEditor({
  boardId,
  panel,
  sources,
  activeFilters,
  onSave,
  onClose,
}: BoardSQLEditorProps): JSX.Element {
  const [query, setQuery] = useState(panel.query)
  const [previewResult, setPreviewResult] = useState<{
    columns: string[]
    rows: unknown[][]
    rowCount: number
    timeMs: number
  } | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [isRunning, setIsRunning] = useState(false)
  const [copied, setCopied] = useState(false)

  // Resizable right panel — default 420px, drag the left edge to resize
  const [rightWidth, setRightWidth] = useState(420)
  const isDraggingRef = useRef(false)
  const dragStartXRef = useRef(0)
  const dragStartWidthRef = useRef(420)

  const handleDragStart = useCallback(
    (e: React.MouseEvent) => {
      isDraggingRef.current = true
      dragStartXRef.current = e.clientX
      dragStartWidthRef.current = rightWidth
      e.preventDefault()
      const onMove = (ev: MouseEvent): void => {
        if (!isDraggingRef.current) return
        const delta = dragStartXRef.current - ev.clientX
        setRightWidth(Math.min(800, Math.max(280, dragStartWidthRef.current + delta)))
      }
      const onUp = (): void => {
        isDraggingRef.current = false
        document.removeEventListener('mousemove', onMove)
        document.removeEventListener('mouseup', onUp)
      }
      document.addEventListener('mousemove', onMove)
      document.addEventListener('mouseup', onUp)
    },
    [rightWidth]
  )

  const { queryCache, clearError } = useBoardStore()

  const handleRunPreview = useCallback(async () => {
    if (!query?.trim()) {
      setPreviewError('Query is empty — write a SQL query first.')
      return
    }
    setIsRunning(true)
    setPreviewError(null)
    setPreviewResult(null)
    clearError()

    const start = Date.now()
    try {
      // Apply active filter values so the user sees the same data the chart would show.
      // Unset {{filter:xxx}} placeholders become NULL (optional-filter patterns stay valid).
      const execSql = applyFiltersToSql(query, activeFilters)
      const result = await queryCache(boardId, execSql)
      const timeMs = Date.now() - start
      const latestError = useBoardStore.getState().error
      if (!result || (result.columns.length === 0 && result.rows.length === 0 && latestError)) {
        setPreviewError(latestError ?? 'Query returned no results or failed.')
        clearError()
      } else if (result) {
        setPreviewResult({
          columns: result.columns,
          rows: result.rows.slice(0, 50),
          rowCount: result.rowCount,
          timeMs,
        })
      } else {
        setPreviewError('Query failed — check the SQL syntax and table name.')
      }
    } catch (e) {
      setPreviewError(e instanceof Error ? e.message : String(e))
    } finally {
      setIsRunning(false)
    }
  }, [boardId, query, activeFilters, queryCache, clearError])

  const handleSave = (): void => {
    onSave(query, true)
  }

  const handleReset = (): void => {
    setQuery(panel.query)
    setPreviewResult(null)
    setPreviewError(null)
  }

  const handleCopy = (): void => {
    navigator.clipboard.writeText(query)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  // Gather all available schema info
  const availableTables = sources.map((source) => ({
    name: `src_${boardId.replaceAll(/\W/g, '_')}_${source.alias.replaceAll(/\W/g, '_')}`,
    alias: source.alias,
    columns: source.schemaHint || [],
  }))

  // Active filter values for display
  const activeFilterEntries = Object.entries(activeFilters).filter(([, v]) => v != null && v !== '')

  return (
    <div className="flex h-[88vh] max-h-[900px] w-[1100px] max-w-[92vw] flex-col rounded-2xl border border-border-subtle bg-surface-base shadow-2xl overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border-subtle px-6 py-4 shrink-0">
        <div>
          <h3 className="text-sm font-semibold text-text-primary">Edit SQL — {panel.title}</h3>
          <p className="text-xs text-text-muted">
            {panel.queryManuallyEdited
              ? "Manually edited — AI won't overwrite this query"
              : 'AI-generated query'}
            {activeFilterEntries.length > 0 && (
              <span className="ml-2 text-accent-orange">
                · {activeFilterEntries.length} filter{activeFilterEntries.length > 1 ? 's' : ''}{' '}
                active
              </span>
            )}
          </p>
        </div>
        <button
          className="rounded-lg p-2 text-text-muted transition-colors hover:bg-surface-raised hover:text-text-primary"
          onClick={onClose}
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {/* SQL Editor */}
        <div className="flex flex-1 flex-col border-r border-border-subtle overflow-hidden">
          <div className="flex items-center justify-between border-b border-border-subtle px-4 py-2 shrink-0">
            <span className="text-xs font-medium text-text-secondary">SQL Query</span>
            <div className="flex items-center gap-1">
              <button
                className="flex items-center gap-1 rounded px-2 py-1 text-xs text-text-muted transition-colors hover:bg-surface-raised hover:text-text-primary"
                onClick={handleCopy}
              >
                {copied ? (
                  <Check className="h-3 w-3 text-accent-green" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>
          <textarea
            className="flex-1 resize-none bg-surface-base p-4 font-mono text-sm text-text-primary placeholder:text-text-muted focus:outline-none"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
            placeholder="SELECT * FROM ..."
          />

          {/* Action bar */}
          <div className="flex items-center justify-between border-t border-border-subtle px-4 py-3 shrink-0">
            <div className="flex items-center gap-2">
              <button
                className="flex items-center gap-1.5 rounded-lg bg-accent-blue px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
                onClick={handleRunPreview}
                disabled={isRunning || !query.trim()}
              >
                <Play className="h-3 w-3" />
                {isRunning ? 'Running…' : 'Run Preview'}
              </button>
              <button
                className="flex items-center gap-1.5 rounded-lg border border-border-subtle px-3 py-1.5 text-xs text-text-secondary transition-colors hover:bg-surface-raised"
                onClick={handleReset}
              >
                <RotateCcw className="h-3 w-3" />
                Reset
              </button>
            </div>
            <button
              className="flex items-center gap-1.5 rounded-lg bg-accent-green px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-accent-green/90"
              onClick={handleSave}
            >
              <Save className="h-3 w-3" />
              Save & Close
            </button>
          </div>
        </div>

        {/* Drag handle — resize right panel */}
        <div
          className="w-1 cursor-col-resize shrink-0 bg-border-subtle hover:bg-accent-blue/50 transition-colors group flex items-center justify-center"
          onMouseDown={handleDragStart}
          title="Drag to resize"
        >
          <GripVertical size={12} className="text-border-subtle group-hover:text-accent-blue" />
        </div>

        {/* Right panel: schema + preview */}
        <div className="flex flex-col overflow-hidden shrink-0" style={{ width: rightWidth }}>
          {/* Available tables */}
          <div className="border-b border-border-subtle shrink-0">
            <div className="px-4 pt-3 pb-1">
              <p className="text-2xs font-bold uppercase tracking-widest text-text-muted mb-2">
                Available Tables
              </p>
              <div className="max-h-48 space-y-3 overflow-y-auto pr-1">
                {availableTables.map((tbl) => (
                  <div key={tbl.name}>
                    <div className="flex items-center gap-1.5 mb-0.5">
                      <span className="inline-block w-1.5 h-1.5 rounded-full bg-accent-blue shrink-0" />
                      <code className="text-xs font-mono font-semibold text-accent-blue break-all">
                        {tbl.name}
                      </code>
                    </div>
                    {tbl.columns.length > 0 ? (
                      <div className="ml-3 flex flex-wrap gap-1">
                        {tbl.columns.map((c: ColumnSchema) => (
                          <span
                            key={c.name}
                            className="inline-flex items-center gap-0.5 rounded bg-surface-raised px-1.5 py-0.5 text-2xs font-mono text-text-secondary border border-border-subtle"
                          >
                            {c.name}
                            {c.type && (
                              <span className="text-text-muted opacity-70">:{c.type}</span>
                            )}
                          </span>
                        ))}
                      </div>
                    ) : (
                      <p className="ml-3 text-2xs text-text-muted italic">
                        no schema discovered
                      </p>
                    )}
                  </div>
                ))}
                {availableTables.length === 0 && (
                  <p className="text-xs text-text-muted">No data sources configured</p>
                )}
              </div>
            </div>

            {/* Active filters hint */}
            {activeFilterEntries.length > 0 && (
              <div className="px-4 pb-3 mt-2">
                <p className="text-2xs font-bold uppercase tracking-widest text-accent-orange/80 mb-1.5">
                  Active Filters (applied in preview)
                </p>
                <div className="flex flex-wrap gap-1">
                  {activeFilterEntries.map(([col, val]) => (
                    <span
                      key={col}
                      className="inline-flex items-center gap-1 rounded bg-accent-orange/10 border border-accent-orange/20 px-2 py-0.5 text-2xs font-mono text-accent-orange"
                    >
                      <span className="text-accent-orange">{col}</span>
                      <span className="text-accent-orange/60">=</span>
                      <span>{String(Array.isArray(val) ? val.join(' – ') : val)}</span>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Preview result — fills all remaining height */}
          <div className="flex flex-1 flex-col overflow-hidden p-4">
            <div className="mb-2 flex items-center justify-between shrink-0">
              <p className="text-2xs font-bold uppercase tracking-widest text-text-muted">
                Preview Result
              </p>
              {previewResult && (
                <span className="text-2xs text-accent-green font-medium">
                  {previewResult.rowCount} rows · {previewResult.timeMs}ms
                </span>
              )}
            </div>

            {isRunning && (
              <div className="flex items-center gap-2 text-xs text-text-muted">
                <div className="h-3 w-3 animate-spin rounded-full border-2 border-accent-blue border-t-transparent" />
                Running query…
              </div>
            )}

            {previewError && (
              <div className="rounded-lg bg-accent-red/10 p-3 text-xs text-accent-red leading-relaxed">
                {previewError}
              </div>
            )}

            {previewResult && (
              <div className="flex flex-1 flex-col overflow-hidden rounded border border-border-subtle">
                <div className="overflow-auto flex-1">
                  <table className="w-full text-xs">
                    <thead className="sticky top-0 z-10 bg-surface-raised">
                      <tr className="border-b border-border-strong">
                        {previewResult.columns.map((col) => (
                          <th
                            key={col}
                            className="whitespace-nowrap px-3 py-2 text-left font-semibold text-text-secondary border-r border-border-subtle last:border-r-0"
                          >
                            {col}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {previewResult.rows.map((row, i) => (
                        <tr
                          key={i}
                          className={
                            i % 2 === 0
                              ? 'border-b border-border-subtle/50'
                              : 'border-b border-border-subtle/50 bg-surface-raised/40'
                          }
                        >
                          {row.map((cell, j) => (
                            <td
                              key={j}
                              className="whitespace-nowrap px-3 py-1.5 text-text-primary border-r border-border-subtle/30 last:border-r-0"
                            >
                              {cell === null ? (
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
                {previewResult.rowCount > 50 && (
                  <div className="shrink-0 border-t border-border-subtle px-3 py-1.5 text-2xs text-text-muted">
                    Showing first 50 of {previewResult.rowCount} rows
                  </div>
                )}
              </div>
            )}

            {!isRunning && !previewError && !previewResult && (
              <p className="text-xs text-text-muted mt-1">
                Click <span className="text-text-secondary font-medium">Run Preview</span>
                {activeFilterEntries.length > 0
                  ? ' to run with active filters applied'
                  : ' to see results here'}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
