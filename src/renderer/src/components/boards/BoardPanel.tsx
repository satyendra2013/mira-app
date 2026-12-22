import { getPlotTheme } from '../../lib/plot-theme'
import { useRef, useEffect, useState, useCallback } from 'react'
import { createPortal } from 'react-dom'
import { clsx } from 'clsx'
import { Info, Pencil, Maximize2, X, Loader2, FileText, RefreshCw, Copy, Check } from 'lucide-react'
import { motion } from 'framer-motion'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { PanelSpec, BoardSource } from '../../../../shared/board-types'
import { useBoardStore } from '../../store/boardStore'
import { BoardSQLEditor } from './BoardSQLEditor'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
declare const Plotly: Record<string, (...args: unknown[]) => void> | undefined

// ─── Reusable copy button ────────────────────────────────────────────────────

function CopyButton({
  text,
  className,
}: Readonly<{ text: string; className?: string }>): JSX.Element {
  const [copied, setCopied] = useState(false)
  const copy = useCallback(() => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    })
  }, [text])
  return (
    <button
      onClick={copy}
      title={copied ? 'Copied!' : 'Copy to clipboard'}
      className={clsx(
        'flex items-center gap-1 px-2 py-1 rounded text-2xs font-medium transition-colors',
        copied
          ? 'text-accent-green bg-accent-green/10'
          : 'text-text-muted hover:text-text-primary hover:bg-surface-overlay',
        className
      )}
    >
      {copied ? <Check size={11} /> : <Copy size={11} />}
      {copied ? 'Copied' : 'Copy'}
    </button>
  )
}

interface BoardPanelProps {
  panel: PanelSpec
  data?: { columns: string[]; rows: unknown[][] }
  boardId?: string
  sources?: BoardSource[]
  activeFilters?: Record<string, unknown>
  onPanelUpdate?: (panelId: string, query: string, manuallyEdited: boolean) => void
}

export function BoardPanel({
  panel,
  data,
  boardId,
  sources,
  activeFilters,
  onPanelUpdate,
}: Readonly<BoardPanelProps>): JSX.Element {
  if (panel.type === 'kpi') {
    return <KPIPanel panel={panel} data={data} />
  }
  if (panel.type === 'markdown') {
    return <MarkdownPanel panel={panel} boardId={boardId} />
  }
  if (panel.type === 'table') {
    return <TablePanel panel={panel} data={data} />
  }
  // funnel uses ChartPanel with Plotly funnel trace type
  return (
    <ChartPanel
      panel={panel}
      data={data}
      boardId={boardId}
      sources={sources}
      activeFilters={activeFilters}
      onPanelUpdate={onPanelUpdate}
    />
  )
}

// ─── KPI Panel ──────────────────────────────────────────────────────────────

function formatKpiValue(rawVal: unknown, format?: string): string {
  if (typeof rawVal === 'number') {
    if (format === 'currency') return `€${rawVal.toLocaleString()}`
    if (format === 'percent') return `${rawVal.toFixed(1)}%`
    return rawVal.toLocaleString()
  }
  if (rawVal != null) return `${rawVal as string | boolean}`
  return '—'
}

function extractComparison(
  data: { columns: string[]; rows: unknown[][] },
  metric?: string
): string | undefined {
  if (!metric) return undefined
  const idx = data.columns.indexOf(metric)
  if (idx < 0) return undefined
  const raw = data.rows[0]?.[idx]
  if (typeof raw !== 'number') return undefined
  const prefix = raw >= 0 ? '+' : ''
  return `${prefix}${raw.toFixed(1)}%`
}

function KPIPanel({
  panel,
  data,
}: Readonly<{
  panel: PanelSpec
  data?: { columns: string[]; rows: unknown[][] }
}>): JSX.Element {
  const kpi = panel.kpiConfig
  let mainValue = '—'
  let compValue: string | undefined

  if (data && data.rows.length > 0) {
    const metricIdx = kpi?.metric ? data.columns.indexOf(kpi.metric) : 0
    const rawVal = data.rows[0]?.[Math.max(metricIdx, 0)]
    mainValue = formatKpiValue(rawVal, kpi?.format)
    compValue = extractComparison(data, kpi?.comparisonMetric)
  }

  return (
    <div className="h-full flex flex-col bg-surface-raised rounded-lg border border-border-subtle overflow-hidden">
      <div className="board-panel-drag-handle px-3 pt-2.5 pb-0 cursor-grab active:cursor-grabbing shrink-0">
        <p className="text-2xs font-medium text-text-muted uppercase tracking-wide truncate">
          {panel.title}
        </p>
      </div>
      <div className="flex-1 flex flex-col items-center justify-center px-4 pb-3 gap-1">
        <div className="text-3xl font-bold text-text-primary tabular-nums leading-none">
          {mainValue}
        </div>
        {compValue && (
          <div
            className={clsx(
              'text-2xs font-medium',
              compValue.startsWith('+') ? 'text-accent-green' : 'text-accent-red'
            )}
          >
            {compValue} {panel.kpiConfig?.comparisonLabel ?? 'vs prev'}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── Explainability popover ──────────────────────────────────────────────────

function ExplainPanel({
  panel,
  boardId,
  onClose,
  cachedAnswer,
  onAnswerReady,
}: Readonly<{
  panel: PanelSpec
  boardId?: string
  onClose: () => void
  cachedAnswer: string | null
  onAnswerReady: (answer: string) => void
}>): JSX.Element {
  const { askQuestion } = useBoardStore()
  const [answer, setAnswer] = useState<string | null>(cachedAnswer)
  const [loading, setLoading] = useState(false)
  const sessionId = useRef(`explain-${panel.id}`)

  // Register nae:final listener once — filter by sessionId to avoid cross-panel contamination
  useEffect(() => {
    const api = (globalThis as Record<string, unknown>).api as {
      on: (event: string, cb: unknown) => (() => void) | undefined
    }
    const unsub = api.on(
      'nae:final',
      (payload: { sessionId: string; queryId: string; content: string }) => {
        if (payload.sessionId !== sessionId.current) return
        setAnswer(payload.content)
        onAnswerReady(payload.content)
        setLoading(false)
      }
    )
    return () => unsub?.()
  }, [onAnswerReady])

  const ask = useCallback(async () => {
    if (!boardId) return
    setLoading(true)
    setAnswer(null)
    const question = `Explain the "${panel.title}" panel. What does it show, why was it chosen, and what insights can a user draw from it? Keep it concise (3-4 sentences).`
    await askQuestion(boardId, sessionId.current, question)
  }, [boardId, panel.title, askQuestion])

  // Only call the LLM if we don't already have a cached answer
  useEffect(() => {
    if (!cachedAnswer) void ask()
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  return createPortal(
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'rgba(0,0,0,0.7)',
        backdropFilter: 'blur(4px)',
      }}
      onClick={onClose}
    >
      <motion.div
        initial={{ scale: 0.95, y: 8 }}
        animate={{ scale: 1, y: 0 }}
        exit={{ scale: 0.95, y: 8 }}
        className="w-[680px] max-h-[80vh] flex flex-col bg-surface-raised border border-border-subtle rounded-xl shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border-subtle shrink-0">
          <h3 className="text-base font-semibold text-text-primary">{panel.title}</h3>
          <button
            onClick={onClose}
            className="p-1.5 rounded text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        {/* Scrollable body */}
        <div className="flex-1 overflow-auto px-6 py-5 space-y-5">
          {loading ? (
            <div className="flex items-center gap-2 text-sm text-text-muted py-8 justify-center">
              <Loader2 size={16} className="animate-spin" />
              Analysing panel…
            </div>
          ) : null}
          {!loading && answer ? (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                  Explanation
                </p>
                <CopyButton text={answer} />
              </div>
              <div className="prose prose-sm dark:prose-invert max-w-none [&_p]:text-sm [&_p]:text-text-primary [&_p]:leading-relaxed [&_ul]:space-y-1.5 [&_li]:text-sm [&_li]:text-text-primary [&_strong]:text-text-primary [&_em]:text-text-secondary">
                <ReactMarkdown remarkPlugins={[remarkGfm]}>{answer}</ReactMarkdown>
              </div>
            </div>
          ) : null}
          {panel.explanation && !loading && !answer ? (
            <div className="prose prose-sm dark:prose-invert max-w-none [&_p]:text-sm [&_p]:text-text-muted [&_p]:leading-relaxed [&_strong]:text-text-secondary">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{panel.explanation}</ReactMarkdown>
            </div>
          ) : null}
          {panel.query && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                  SQL Query
                </p>
                <CopyButton text={panel.query} />
              </div>
              <pre className="text-xs font-mono text-text-secondary bg-surface-base rounded-lg p-4 overflow-auto max-h-64 border border-border-subtle leading-relaxed whitespace-pre-wrap">
                {panel.query}
              </pre>
            </div>
          )}
        </div>
      </motion.div>
    </motion.div>,
    document.body
  )
}

// ─── Chart Panel (Plotly) ───────────────────────────────────────────────────

type SerializedVal = string | number | null

/** Serialize a value for use as a Plotly axis array element. */
function serializeValue(v: unknown): SerializedVal {
  if (v == null) return null
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  if (typeof v === 'number') return v
  if (typeof v === 'string') {
    // Truncate ISO timestamps to date-only for cleaner Plotly x-axis labels
    if (/^\d{4}-\d{2}-\d{2}T/.test(v)) return v.slice(0, 10)
    return v
  }
  // Non-primitive (e.g. leftover DuckDB object) — try toString
  if (typeof v === 'object') {
    const vObj = v as { toString?: () => string }
    const str = typeof vObj.toString === 'function' ? vObj.toString() : ''
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10)
  }
  return null
}

function buildColumnMap(data: {
  columns: string[]
  rows: unknown[][]
}): Record<string, SerializedVal[]> {
  const colMap: Record<string, SerializedVal[]> = {}
  for (let ci = 0; ci < data.columns.length; ci++) {
    colMap[data.columns[ci]] = data.rows.map((r) => serializeValue(r[ci]))
  }
  return colMap
}

/** Resolve a trace field: if it's a string column name, return the column array. */
function resolveField(
  val: unknown,
  colMap: Record<string, SerializedVal[]>
): SerializedVal[] | undefined {
  if (typeof val === 'string' && colMap[val]) return colMap[val]
  if (Array.isArray(val)) return val as SerializedVal[]
  return undefined
}

function injectTraceData(
  trace: Record<string, unknown>,
  panelType: string,
  data: { columns: string[]; rows: unknown[][] }
): void {
  const colMap = buildColumnMap(data)

  // Resolve x — preferring explicit string column name, then first column
  const xResolved = resolveField(trace.x, colMap) ?? colMap[data.columns[0]]
  if (xResolved) trace.x = xResolved

  // Resolve y — preferring explicit string column name, then second column
  const yResolved =
    resolveField(trace.y, colMap) ??
    (data.columns.length >= 2 ? colMap[data.columns[1]] : undefined)
  if (yResolved) trace.y = yResolved

  // Pie / donut: resolve labels + values from string field names
  if (panelType === 'pie' || panelType === 'donut') {
    const labelsResolved = resolveField(trace.labels, colMap) ?? colMap[data.columns[0]]
    const valuesResolved =
      resolveField(trace.values, colMap) ??
      (data.columns.length > 1 ? colMap[data.columns[1]] : colMap[data.columns[0]])
    if (labelsResolved) trace.labels = labelsResolved
    if (valuesResolved) trace.values = valuesResolved
    // Remove x/y for pie charts — Plotly ignores them but they can cause warnings
    delete trace.x
    delete trace.y
  }

  // Funnel chart type
  if (panelType === 'funnel' && !trace.type) {
    trace.type = 'funnel'
  }

  // Heatmap: pivot 3-column tabular data (row-label, col-label, value) into z matrix
  if (panelType === 'heatmap') {
    // Expect columns: [rowCategory, colCategory, value]
    // Fall back to using col0 as y-labels, col1 as x-labels, col2 as values
    const yCol = data.columns[0]
    const xCol = data.columns.length >= 3 ? data.columns[1] : data.columns[0]
    const vCol =
      data.columns.length >= 3
        ? data.columns[2]
        : data.columns.length >= 2
          ? data.columns[1]
          : data.columns[0]
    const yIdx = data.columns.indexOf(yCol)
    const xIdx = data.columns.indexOf(xCol)
    const vIdx = data.columns.indexOf(vCol)

    const xUnique = [...new Set(data.rows.map((r) => String(r[xIdx])))]
    const yUnique = [...new Set(data.rows.map((r) => String(r[yIdx])))]

    // Build lookup: `${y}::${x}` → value
    const lookup = new Map<string, number>()
    for (const row of data.rows) {
      const key = `${String(row[yIdx])}::${String(row[xIdx])}`
      lookup.set(key, Number(row[vIdx]) || 0)
    }

    const z = yUnique.map((y) => xUnique.map((x) => lookup.get(`${y}::${x}`) ?? 0))

    trace.x = xUnique
    trace.y = yUnique
    trace.z = z
    trace.type = 'heatmap'
    trace.colorscale = (trace.colorscale as string) || 'Blues'
    trace.showscale = true
    // Remove flat x/y overrides that were set above — z matrix is the truth
  }
}

function ChartPanel({
  panel,
  data,
  boardId,
  sources,
  activeFilters,
  onPanelUpdate,
}: Readonly<BoardPanelProps>): JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const expandRef = useRef<HTMLDivElement | null>(null)
  const [showExplain, setShowExplain] = useState(false)
  const [showSQLEditor, setShowSQLEditor] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [plotlyError, setPlotlyError] = useState<string | null>(null)
  // Cache the explain answer so reopening the modal doesn't re-call the LLM
  const [explainAnswer, setExplainAnswer] = useState<string | null>(null)

  const buildPlotlyArgs = useCallback(
    (container: HTMLDivElement, isExpanded = false) => {
      const trace: Record<string, unknown> = { ...panel.plotlyTrace }
      const pt = getPlotTheme()
      const expandedMargin = { t: 24, r: 48, b: 56, l: 56 }
      const compactMargin = { t: 10, r: 16, b: 48, l: 56 }
      const layout: Record<string, unknown> = {
        ...panel.plotlyLayout,
        autosize: true,
        margin: isExpanded ? expandedMargin : compactMargin,
        paper_bgcolor: 'transparent',
        plot_bgcolor: 'transparent',
        font: {
          family: 'Inter Variable, system-ui, sans-serif',
          color: pt.font,
          size: isExpanded ? 12 : 11,
        },
        xaxis: { gridcolor: pt.grid, zerolinecolor: pt.axis, linecolor: pt.axis, automargin: true },
        yaxis: { gridcolor: pt.grid, zerolinecolor: pt.axis, linecolor: pt.axis, automargin: true },
        legend: { bgcolor: 'transparent', font: { color: pt.font, size: isExpanded ? 12 : 11 } },
        showlegend: false,
      }
      if (data && data.rows.length > 0) {
        injectTraceData(trace, panel.type, data)
      }
      // Normalize Plotly trace type — AI may generate arbitrary type strings
      if (panel.type === 'line' || panel.type === 'area') {
        trace.type = 'scatter'
        if (!trace.mode) trace.mode = 'lines'
      } else if (panel.type === 'bar' && !trace.type) {
        trace.type = 'bar'
      } else if (panel.type === 'pie' && !trace.type) {
        trace.type = 'pie'
      } else if (panel.type === 'donut') {
        trace.type = 'pie'
        trace.hole = (trace.hole as number) ?? 0.45
      } else if (panel.type === 'scatter' && !trace.type) {
        trace.type = 'scatter'
      } else if (panel.type === 'histogram') {
        trace.type = 'histogram'
        // For histograms only x (or y) is needed; remove y to avoid Plotly warnings
        if (trace.x) delete trace.y
      } else if (panel.type === 'box') {
        trace.type = 'box'
      } else if (panel.type === 'waterfall') {
        trace.type = 'waterfall'
        if (!trace.connector) trace.connector = { line: { color: pt.axis } }
      } else if (panel.type === 'heatmap') {
        trace.type = 'heatmap'
      }
      // area: fill under the line
      if (panel.type === 'area') {
        trace.fill = (trace.fill as string) ?? 'tozeroy'
        trace.fillcolor = (trace.fillcolor as string) ?? pt.accentFill
      }
      // Categorical palette derived from the current theme tokens
      const CHART_COLORS = pt.colorway
      // Ensure no chart element uses black (invisible on dark bg)
      if (!trace.marker || (trace.marker as Record<string, unknown>).color === '#3b82f6') {
        trace.marker = { color: CHART_COLORS }
      }
      if (panel.type === 'line' || panel.type === 'area') {
        const existingLine = trace.line as Record<string, unknown> | undefined
        trace.line = { ...existingLine, color: CHART_COLORS[0], width: 2 }
      }
      // Pie/donut get the full color array
      if (panel.type === 'pie' || panel.type === 'donut') {
        trace.marker = { colors: CHART_COLORS }
      }
      // Bar charts get colorful bars
      if (panel.type === 'bar') {
        const xArr = trace.x as unknown[]
        if (Array.isArray(xArr) && xArr.length > 1) {
          trace.marker = { color: xArr.map((_, i) => CHART_COLORS[i % CHART_COLORS.length]) }
        }
      }
      // Box plots: color the box outline, whiskers, and markers so they're visible on dark bg
      if (panel.type === 'box') {
        trace.marker = {
          ...(trace.marker as Record<string, unknown>),
          color: CHART_COLORS[0],
          outliercolor: CHART_COLORS[4],
        }
        trace.line = { color: CHART_COLORS[0], width: 1.5 }
        trace.fillcolor = pt.accentFill
      }
      // Histogram
      if (panel.type === 'histogram') {
        trace.marker = { color: CHART_COLORS[0], line: { color: CHART_COLORS[0], width: 0.5 } }
      }
      // Heatmap — override default black colorscale
      if (panel.type === 'heatmap' && !trace.colorscale) {
        trace.colorscale = 'YlOrRd'
      }
      // Scatter — ensure markers are visible
      if (panel.type === 'scatter') {
        trace.marker = {
          ...(trace.marker as Record<string, unknown>),
          color: CHART_COLORS[0],
          size: 6,
        }
      }
      // Waterfall
      if (panel.type === 'waterfall') {
        trace.marker = { color: CHART_COLORS[0] }
        if (!trace.increasing) trace.increasing = { marker: { color: CHART_COLORS[1] } }
        if (!trace.decreasing) trace.decreasing = { marker: { color: CHART_COLORS[3] } }
        if (!trace.totals) trace.totals = { marker: { color: CHART_COLORS[4] } }
      }
      // Safety net: replace any remaining black/near-black colors Plotly might use
      const markerObj = trace.marker as Record<string, unknown> | undefined
      if (
        markerObj?.color === '#000000' ||
        markerObj?.color === 'black' ||
        markerObj?.color === '#000'
      ) {
        markerObj.color = CHART_COLORS[0]
      }
      const lineObj = trace.line as Record<string, unknown> | undefined
      if (lineObj?.color === '#000000' || lineObj?.color === 'black' || lineObj?.color === '#000') {
        lineObj.color = CHART_COLORS[0]
      }
      if (Plotly !== undefined) {
        Plotly.react(container, [trace], layout, {
          responsive: true,
          displayModeBar: isExpanded,
          modeBarButtonsToRemove: ['lasso2d', 'select2d', 'sendDataToCloud'] as string[],
          displaylogo: false,
        })
      }
    },
    [panel, data]
  )

  useEffect(() => {
    if (!containerRef.current || Plotly === undefined) return
    setPlotlyError(null)
    try {
      buildPlotlyArgs(containerRef.current)
    } catch (err) {
      setPlotlyError(err instanceof Error ? err.message : String(err))
    }
    const el = containerRef.current
    return () => {
      if (el && Plotly !== undefined)
        (Plotly as Record<string, (...a: unknown[]) => void>).purge(el)
    }
  }, [buildPlotlyArgs])

  // Re-render chart when container becomes visible (e.g. after data loads or in preview)
  const chartCallbackRef = useCallback(
    (node: HTMLDivElement | null) => {
      containerRef.current = node
      if (node && Plotly !== undefined && data && data.rows.length > 0) {
        // Use rAF to ensure container has dimensions before Plotly renders
        requestAnimationFrame(() => {
          try {
            buildPlotlyArgs(node)
          } catch {
            /* handled by the effect above */
          }
        })
      }
    },
    [buildPlotlyArgs, data]
  )

  useEffect(() => {
    if (!expanded || !expandRef.current || Plotly === undefined) return
    try {
      buildPlotlyArgs(expandRef.current, true)
    } catch {
      /* silent */
    }
    const el = expandRef.current
    return () => {
      if (el && Plotly !== undefined)
        (Plotly as Record<string, (...a: unknown[]) => void>).purge(el)
    }
  }, [expanded, buildPlotlyArgs])

  const hasData = data && data.rows.length > 0

  return (
    <div className="h-full flex flex-col bg-surface-raised rounded-lg border border-border-subtle overflow-hidden">
      {/* Header */}
      <div className="board-panel-drag-handle flex items-center justify-between px-3 py-2 border-b border-border-subtle cursor-grab active:cursor-grabbing shrink-0">
        <h3 className="text-xs font-medium text-text-primary truncate">{panel.title}</h3>
        <div className="flex items-center gap-1 shrink-0">
          {boardId && panel.query && (
            <button
              title="Edit SQL"
              onClick={() => setShowSQLEditor(true)}
              className="p-0.5 rounded text-text-muted hover:text-text-primary transition-colors"
            >
              <Pencil size={11} />
            </button>
          )}
          <button
            title="Explain this panel"
            onClick={() => setShowExplain(true)}
            className="p-0.5 rounded text-text-muted hover:text-accent-blue transition-colors"
          >
            <Info size={11} />
          </button>
          <button
            title="Expand"
            onClick={() => setExpanded(true)}
            className="p-0.5 rounded text-text-muted hover:text-text-primary transition-colors"
          >
            <Maximize2 size={11} />
          </button>
        </div>
      </div>

      {/* Chart or no-data */}
      {plotlyError ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-2 px-3">
          <p className="text-2xs text-accent-red text-center leading-relaxed">{plotlyError}</p>
          {boardId && panel.query && (
            <button
              onClick={() => setShowSQLEditor(true)}
              className="flex items-center gap-1 px-2 py-1 rounded border border-border-subtle text-2xs text-text-muted hover:text-text-primary transition-colors"
            >
              <Pencil size={9} /> Edit SQL
            </button>
          )}
        </div>
      ) : hasData ? (
        <div ref={chartCallbackRef} className="flex-1 min-h-0" />
      ) : (
        <div className="flex-1 flex flex-col items-center justify-center gap-2 text-2xs text-text-muted">
          <span>No data</span>
          {boardId && panel.query && (
            <button
              title="Run query to load data"
              onClick={() => setShowSQLEditor(true)}
              className="flex items-center gap-1 px-2 py-1 rounded border border-border-subtle text-2xs text-text-muted hover:text-text-primary hover:border-border-strong transition-colors"
            >
              <RefreshCw size={9} />
              Load data
            </button>
          )}
        </div>
      )}

      {/* Explainability modal */}
      {showExplain && (
        <ExplainPanel
          panel={panel}
          boardId={boardId}
          onClose={() => setShowExplain(false)}
          cachedAnswer={explainAnswer}
          onAnswerReady={setExplainAnswer}
        />
      )}

      {/* Expand modal — portalled to body to escape grid transform stacking context */}
      {expanded &&
        createPortal(
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 9999,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'rgba(0,0,0,0.75)',
              backdropFilter: 'blur(4px)',
              padding: '24px',
            }}
            onClick={() => setExpanded(false)}
          >
            <motion.div
              initial={{ scale: 0.96, y: 12 }}
              animate={{ scale: 1, y: 0 }}
              className="w-[92vw] h-[88vh] bg-surface-raised border border-border-subtle rounded-xl shadow-2xl flex flex-col overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-4 py-3 border-b border-border-subtle shrink-0">
                <h2 className="text-sm font-semibold text-text-primary">{panel.title}</h2>
                <button
                  onClick={() => setExpanded(false)}
                  className="p-1.5 rounded bg-surface-base border border-border-subtle text-text-muted hover:text-text-primary transition-colors"
                >
                  <X size={14} />
                </button>
              </div>
              <div ref={expandRef} className="flex-1 min-h-0 p-4" />
            </motion.div>
          </motion.div>,
          document.body
        )}

      {/* SQL Editor modal */}
      {showSQLEditor &&
        boardId &&
        sources &&
        createPortal(
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 9999,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'rgba(0,0,0,0.7)',
              backdropFilter: 'blur(4px)',
            }}
            onClick={() => setShowSQLEditor(false)}
          >
            <motion.div
              initial={{ scale: 0.95 }}
              animate={{ scale: 1 }}
              className="w-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <BoardSQLEditor
                boardId={boardId}
                panel={panel}
                sources={sources}
                activeFilters={activeFilters ?? {}}
                onSave={(query, manuallyEdited) => {
                  onPanelUpdate?.(panel.id, query, manuallyEdited)
                  setShowSQLEditor(false)
                }}
                onClose={() => setShowSQLEditor(false)}
              />
            </motion.div>
          </motion.div>,
          document.body
        )}
    </div>
  )
}

// ─── Table Panel ────────────────────────────────────────────────────────────

function formatCellValue(cell: unknown): string {
  if (cell == null) return '—'
  if (cell instanceof Date) return cell.toLocaleDateString()
  if (typeof cell === 'object') return JSON.stringify(cell)
  return `${cell as string | number | boolean}`
}

function TablePanel({
  panel,
  data,
}: Readonly<{
  panel: PanelSpec
  data?: { columns: string[]; rows: unknown[][] }
}>): JSX.Element {
  const [expanded, setExpanded] = useState(false)

  const tableContent = (
    <table className="w-full text-xs">
      <thead>
        <tr className="border-b border-border-subtle bg-surface-base sticky top-0 z-10">
          {(data?.columns ?? []).map((col) => (
            <th
              key={col}
              className="px-3 py-2 text-left font-medium text-text-muted whitespace-nowrap"
            >
              {col}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {(data?.rows ?? []).map((row, ri) => (
          <tr
            key={`row-${ri}`} // eslint-disable-line react/no-array-index-key
            className="border-b border-border-subtle/50 hover:bg-surface-overlay transition-colors"
          >
            {row.map((cell, ci) => (
              <td
                key={`${data?.columns[ci] ?? ci}-${ri}`}
                className="px-3 py-1.5 text-text-primary whitespace-nowrap"
              >
                {formatCellValue(cell)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )

  return (
    <div className="h-full flex flex-col bg-surface-raised rounded-lg border border-border-subtle overflow-hidden">
      <div className="board-panel-drag-handle flex items-center justify-between px-3 py-2 border-b border-border-subtle cursor-grab active:cursor-grabbing shrink-0">
        <h3 className="text-xs font-medium text-text-primary truncate">{panel.title}</h3>
        <button
          title="Expand table"
          onClick={() => setExpanded(true)}
          className="p-0.5 rounded text-text-muted hover:text-text-primary transition-colors"
        >
          <Maximize2 size={11} />
        </button>
      </div>
      <div className="flex-1 overflow-auto">
        {data && data.columns.length > 0 ? (
          tableContent
        ) : (
          <div className="flex items-center justify-center h-full text-xs text-text-muted">
            No data available
          </div>
        )}
      </div>

      {/* Expand modal — portalled to body to escape grid transform stacking context */}
      {expanded &&
        createPortal(
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 9999,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'rgba(0,0,0,0.75)',
              backdropFilter: 'blur(4px)',
              padding: '24px',
            }}
            onClick={() => setExpanded(false)}
          >
            <motion.div
              initial={{ scale: 0.96, y: 12 }}
              animate={{ scale: 1, y: 0 }}
              className="w-[92vw] h-[88vh] bg-surface-raised border border-border-subtle rounded-xl shadow-2xl flex flex-col overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-4 py-3 border-b border-border-subtle shrink-0">
                <h2 className="text-sm font-semibold text-text-primary">{panel.title}</h2>
                <button
                  onClick={() => setExpanded(false)}
                  className="p-1.5 rounded bg-surface-base border border-border-subtle text-text-muted hover:text-text-primary transition-colors"
                >
                  <X size={14} />
                </button>
              </div>
              <div className="flex-1 overflow-auto">
                {data && data.columns.length > 0 ? (
                  tableContent
                ) : (
                  <div className="flex items-center justify-center h-full text-xs text-text-muted">
                    No data available
                  </div>
                )}
              </div>
            </motion.div>
          </motion.div>,
          document.body
        )}
    </div>
  )
}
// ─── Markdown Panel ─────────────────────────────────────────────────────────

function MarkdownPanel({
  panel,
  boardId,
}: Readonly<{ panel: PanelSpec; boardId?: string }>): JSX.Element {
  const { askQuestion, boards, updateBoard } = useBoardStore()
  // Initialise from persisted cachedContent so page refreshes don't re-call the LLM
  const [content, setContent] = useState<string | null>(panel.cachedContent ?? null)
  const [loading, setLoading] = useState(false)
  const [generated, setGenerated] = useState(!!panel.cachedContent)
  const sessionId = useRef(`summary-${panel.id}`)

  /** Persist the generated content back into the board spec so it survives remounts. */
  const persistContent = useCallback(
    (text: string) => {
      if (!boardId) return
      const board = boards.find((b) => b.id === boardId)
      if (!board) return
      const updatedPanels = board.spec.panels.map((p) =>
        p.id === panel.id ? { ...p, cachedContent: text } : p
      )
      void updateBoard(boardId, { spec: { ...board.spec, panels: updatedPanels } })
    },
    [boardId, boards, panel.id, updateBoard]
  )

  // Register nae:final listener once — filter by sessionId
  useEffect(() => {
    const api = (globalThis as Record<string, unknown>).api as {
      on: (event: string, cb: unknown) => (() => void) | undefined
    }
    const unsub = api.on(
      'nae:final',
      (payload: { sessionId: string; queryId: string; content: string }) => {
        if (payload.sessionId !== sessionId.current) return
        setContent(payload.content)
        setLoading(false)
        setGenerated(true)
        persistContent(payload.content)
      }
    )
    return () => unsub?.()
  }, [persistContent])

  const generate = useCallback(async () => {
    if (!boardId || loading) return
    setLoading(true)
    setContent(null)
    const prompt = `Generate a concise executive summary (3-5 bullet points) for the "${panel.title}" section of this dashboard. Focus on key business insights a decision-maker would want to know. Use markdown bullet points.`
    await askQuestion(boardId, sessionId.current, prompt)
  }, [boardId, panel.title, askQuestion, loading])

  // Auto-generate on mount only if there's no cached content yet
  useEffect(() => {
    if (boardId && !generated && !loading && !content) {
      void generate()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boardId])

  return (
    <div className="h-full flex flex-col bg-surface-raised rounded-lg border border-border-subtle overflow-hidden">
      {/* Header */}
      <div className="board-panel-drag-handle flex items-center justify-between px-3 py-2 border-b border-border-subtle cursor-grab active:cursor-grabbing shrink-0">
        <div className="flex items-center gap-1.5">
          <FileText size={12} className="text-accent-blue shrink-0" />
          <h3 className="text-xs font-medium text-text-primary truncate">{panel.title}</h3>
          {generated && !loading && (
            <span className="text-2xs text-text-muted bg-surface-overlay rounded px-1 py-0.5">
              cached
            </span>
          )}
        </div>
        {boardId && (
          <div className="flex items-center gap-1">
            {content && <CopyButton text={content} />}
            <button
              title="Regenerate summary"
              onClick={() => {
                setGenerated(false)
                setContent(null)
                // Clear persisted cache so it regenerates
                const board = boards.find((b) => b.id === boardId)
                if (board) {
                  const updatedPanels = board.spec.panels.map((p) =>
                    p.id === panel.id ? { ...p, cachedContent: undefined } : p
                  )
                  void updateBoard(boardId, { spec: { ...board.spec, panels: updatedPanels } })
                }
                void generate()
              }}
              className="p-0.5 rounded text-text-muted hover:text-accent-blue transition-colors"
            >
              <RefreshCw size={11} />
            </button>
          </div>
        )}
      </div>

      {/* Content */}
      <div className="flex-1 overflow-auto p-4">
        {loading && (
          <div className="flex items-center gap-2 text-xs text-text-muted py-6 justify-center">
            <Loader2 size={14} className="animate-spin text-accent-blue" />
            Generating summary…
          </div>
        )}
        {!loading && content && (
          <div className="prose prose-sm dark:prose-invert max-w-none text-text-primary [&_ul]:space-y-1 [&_li]:text-xs [&_p]:text-xs [&_strong]:text-text-primary">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
          </div>
        )}
        {!loading && !content && panel.explanation && (
          <p className="text-xs text-text-secondary leading-relaxed">{panel.explanation}</p>
        )}
        {!loading && !content && !panel.explanation && !boardId && (
          <p className="text-xs text-text-muted italic">No summary available.</p>
        )}
      </div>
    </div>
  )
}
