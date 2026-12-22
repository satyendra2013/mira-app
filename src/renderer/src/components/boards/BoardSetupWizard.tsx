/**
 * BoardSetupWizard — step-by-step board configuration flow.
 *
 * Triggered when a new board is created.  Guides the user through:
 *   1. Choose build mode  (AI-assisted  OR  manual)
 *   2. Connect data source
 *   3. Build panels       (AI prompt+preview  OR  add-panel selector)
 *   4. Refresh schedule   → final "Save Board"
 */

import { useState, useRef, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  CheckCircle2,
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Loader2,
  Send,
  BarChart3,
  Database,
  RefreshCw,
  Code2,
  ChevronUp,
  Pencil,
  RotateCcw,
  Play,
  Eye,
} from 'lucide-react'
import { PanelTypeIcon } from '../../lib/panel-icons'
import { clsx } from 'clsx'
import { v4 as uuidv4 } from 'uuid'

import { useBoardStore } from '../../store/boardStore'
import { BoardSourceManager } from './BoardSourceManager'
import { BoardPanel } from './BoardPanel'
import type { BoardSpec, LayoutItem, PanelSpec } from '../../../../shared/board-types'

// ─── Types ───────────────────────────────────────────────────────────────────

type SetupStep = 'source' | 'build' | 'schedule'

interface BoardSetupWizardProps {
  boardId: string
  onComplete: (boardId: string) => void
}

// ─── Constants ───────────────────────────────────────────────────────────────

const STEPS: { id: SetupStep; label: string }[] = [
  { id: 'source', label: 'Data Source' },
  { id: 'build', label: 'Build' },
  { id: 'schedule', label: 'Schedule' },
]

const PANEL_TYPE_LABELS: Record<string, string> = {
  kpi: 'KPI',
  line: 'Line Chart',
  bar: 'Bar Chart',
  pie: 'Pie Chart',
  scatter: 'Scatter',
  table: 'Table',
  area: 'Area Chart',
  heatmap: 'Heatmap',
  markdown: 'Text',
  funnel: 'Funnel',
}

const TEMPLATE_PROMPTS: { label: string; prompt: string }[] = [
  {
    label: 'Trading Flash',
    prompt:
      'Build a weekly trading flash showing sell-through % by category, net sales trend, and top 5 underperforming articles.',
  },
  {
    label: 'Financial Summary',
    prompt:
      'Create a financial summary with revenue trend, gross margin %, operating expenses breakdown, and P&L waterfall.',
  },
  {
    label: 'Pipeline Tracker',
    prompt:
      'Build a pipeline tracker showing deal stages, conversion rates, top opportunities, and forecast vs actual.',
  },
]

// ─── Helpers ─────────────────────────────────────────────────────────────────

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

function extractJson(content: string): string | null {
  const fenced = /```(?:json)?\s*\n?([\s\S]*?)\n?```/.exec(content)
  if (fenced) return fenced[1]
  const bare = /\{[\s\S]*\}/.exec(content)
  return bare ? bare[0] : null
}

function normalizePanels(panels: PanelSpec[]): void {
  for (const panel of panels) {
    panel.id ||= `panel_${Math.random().toString(36).slice(2, 8)}`
    panel.sourceAliases ||= []
    panel.plotlyTrace ||= {}
    panel.queryManuallyEdited ??= false
    panel.explanation ||= ''
  }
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

function parseSpecFromContent(content: string): { spec: BoardSpec; layout: LayoutItem[] } | null {
  try {
    const json = extractJson(content)
    if (!json) return null
    const parsed = JSON.parse(json)
    const panels: PanelSpec[] = parsed.panels ?? []
    if (panels.length === 0) return null
    normalizePanels(panels)
    const panelMap = new Map(panels.map((p) => [p.id, p]))
    let layout: LayoutItem[] = parsed.layout?.length ? parsed.layout : layoutFromPanels(panels)
    // Enforce minimum heights so charts are always readable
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

// ─── Sub-components ──────────────────────────────────────────────────────────

function StepIndicator({
  steps,
  current,
}: Readonly<{ steps: { id: SetupStep; label: string }[]; current: SetupStep }>): JSX.Element {
  const currentIndex = steps.findIndex((s) => s.id === current)
  return (
    <div className="flex items-center gap-0 px-6">
      {steps.map((step, i) => {
        const done = i < currentIndex
        const active = step.id === current
        return (
          <div key={step.id} className="flex items-center">
            <div className="flex flex-col items-center gap-0.5">
              <div
                className={clsx(
                  'w-6 h-6 rounded-full flex items-center justify-center text-2xs font-bold transition-colors',
                  done && 'bg-accent-blue text-white',
                  !done &&
                    active &&
                    'bg-accent-blue/20 text-accent-blue border border-accent-blue/40',
                  !done && !active && 'bg-surface-overlay text-text-muted'
                )}
              >
                {done ? <CheckCircle2 size={12} /> : i + 1}
              </div>
              <span
                className={clsx(
                  'text-2xs font-medium whitespace-nowrap',
                  active && 'text-accent-blue',
                  !active && done && 'text-text-muted',
                  !active && !done && 'text-text-muted/50'
                )}
              >
                {step.label}
              </span>
            </div>
            {i < steps.length - 1 && (
              <div
                className={clsx(
                  'w-12 h-px mx-1 mb-3 transition-colors',
                  done ? 'bg-accent-blue/60' : 'bg-border-subtle'
                )}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}

function NavButtons({
  onBack,
  onNext,
  nextLabel,
  nextDisabled,
  nextLoading,
  hideBack,
}: Readonly<{
  onBack?: () => void
  onNext?: () => void
  nextLabel?: string
  nextDisabled?: boolean
  nextLoading?: boolean
  hideBack?: boolean
}>): JSX.Element {
  return (
    <div className="flex items-center justify-between pt-6 mt-2 border-t border-border-subtle">
      {!hideBack && onBack ? (
        <button
          onClick={onBack}
          className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm text-text-muted hover:text-text-primary hover:bg-surface-raised transition-colors"
        >
          <ArrowLeft size={14} />
          Back
        </button>
      ) : (
        <div />
      )}
      {onNext && (
        <button
          onClick={onNext}
          disabled={nextDisabled || nextLoading}
          className="flex items-center gap-2 px-6 py-2.5 rounded-lg bg-accent-blue text-white text-sm font-semibold hover:bg-accent-hover disabled:opacity-50 transition-colors shadow-sm shadow-accent-blue/20"
        >
          {nextLoading && <Loader2 size={14} className="animate-spin" />}
          {nextLabel ?? 'Continue'}
          {!nextLoading && <ArrowRight size={14} />}
        </button>
      )}
    </div>
  )
}

// ─── Step 1: Data Source ──────────────────────────────────────────────────────

function StepDataSource({
  boardId,
  onContinue,
}: Readonly<{
  boardId: string
  onContinue: () => void
}>): JSX.Element {
  const { sources, loadSources } = useBoardStore()
  const boardSources = sources[boardId] ?? []
  const sourcePlural = boardSources.length === 1 ? 'source' : 'sources'
  const sourceNextLabel =
    boardSources.length === 0 ? 'Skip for now' : `Continue (${boardSources.length} ${sourcePlural})`

  useEffect(() => {
    loadSources(boardId)
  }, [boardId, loadSources])

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h2 className="text-2xl font-semibold text-text-primary">Connect your data</h2>
        <p className="text-sm text-text-muted">
          Add at least one data source so your board panels have data to query. You can add more
          sources later from the board editor.
        </p>
      </div>

      {/* Reuse the full source manager */}
      <div className="rounded-xl border border-border-subtle bg-surface-raised overflow-hidden">
        <BoardSourceManager boardId={boardId} />
      </div>

      {boardSources.length === 0 && (
        <p className="text-2xs text-text-muted text-center">
          You can also skip this and add sources later from the board editor.
        </p>
      )}

      <NavButtons onNext={onContinue} nextLabel={sourceNextLabel} hideBack />
    </div>
  )
}

// ─── Dataset context banner (shown at top of both build steps) ───────────────

function SourceContextBanner({ boardId }: Readonly<{ boardId: string }>): JSX.Element | null {
  const { sources } = useBoardStore()
  const boardSources = sources[boardId] ?? []
  if (boardSources.length === 0) return null

  return (
    <div className="flex flex-wrap items-center gap-2 px-3 py-2 rounded-lg border border-border-subtle bg-surface-raised">
      <span className="text-2xs font-medium text-text-muted uppercase tracking-wider shrink-0">
        Dataset{boardSources.length > 1 ? 's' : ''}:
      </span>
      {boardSources.map((src) => {
        const fileName =
          src.sourceType === 'file'
            ? ((src.config as Record<string, string>)['filePath']?.split('/').pop() ?? src.alias)
            : src.alias
        return (
          <span
            key={src.id}
            className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-accent-blue/10 border border-accent-blue/20 text-2xs font-medium text-accent-blue"
          >
            <Database size={10} className="shrink-0" />
            {fileName}
            {src.sourceType !== 'file' && (
              <span className="text-text-muted font-normal ml-0.5 capitalize">
                · {src.sourceType}
              </span>
            )}
          </span>
        )
      })}
    </div>
  )
}

// ─── Step 3a: Build with AI ───────────────────────────────────────────────────

type AIBuildStep = 'prompt' | 'generating' | 'preview'

interface GenerationProgress {
  schemaDiscovered: boolean
  panelsRecommended: boolean
  queriesGenerated: boolean
  specComplete: boolean
  error?: string
}

function StepBuildAI({
  boardId,
  onBack,
  onContinue,
}: Readonly<{
  boardId: string
  onBack: () => void
  onContinue: () => void
}>): JSX.Element {
  const { updateBoard, generateSpec, queryCache } = useBoardStore()
  const [aiStep, setAiStep] = useState<AIBuildStep>('prompt')
  const [prompt, setPrompt] = useState('')
  const [refinePrompt, setRefinePrompt] = useState('')
  const [generatedSpec, setGeneratedSpec] = useState<BoardSpec | null>(null)
  const layoutRef = useRef<LayoutItem[]>([])
  const [isGenerating, setIsGenerating] = useState(false)
  // per-panel SQL overrides: panelId → edited query string
  const [queryOverrides, setQueryOverrides] = useState<Record<string, string>>({})
  // Store original AI-generated queries so we can reset after user edits
  const [originalQueries, setOriginalQueries] = useState<Record<string, string>>({})
  const [expandedQueries, setExpandedQueries] = useState<Record<string, boolean>>({})
  const [editingQueries, setEditingQueries] = useState<Record<string, boolean>>({})
  const [pendingRefineText, setPendingRefineText] = useState<string | null>(null)
  const [refineError, setRefineError] = useState<string | null>(null)
  // SQL run results per panel
  const [sqlResults, setSqlResults] = useState<
    Record<string, { columns: string[]; rows: unknown[][] } | null>
  >({})
  const [sqlRunning, setSqlRunning] = useState<Record<string, boolean>>({})
  const [sqlErrors, setSqlErrors] = useState<Record<string, string | null>>({})
  // Preview mode
  const [showPreview, setShowPreview] = useState(false)
  const [previewData, setPreviewData] = useState<
    Record<string, { columns: string[]; rows: unknown[][] } | null>
  >({})
  const [previewLoading, setPreviewLoading] = useState(false)
  const [progress, setProgress] = useState<GenerationProgress>({
    schemaDiscovered: false,
    panelsRecommended: false,
    queriesGenerated: false,
    specComplete: false,
  })
  const boardIdRef = useRef(boardId)
  const sessionIdRef = useRef(`board-spec-${uuidv4()}`)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  // Run SQL for a single panel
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

  // Preview all panels — fetch data for each
  const handlePreview = async (): Promise<void> => {
    if (!generatedSpec) return
    setPreviewLoading(true)
    setShowPreview(true)
    const results: Record<string, { columns: string[]; rows: unknown[][] } | null> = {}
    for (const panel of generatedSpec.panels) {
      const sql = queryOverrides[panel.id] ?? panel.query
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

  // Listen for NAE final response
  useEffect(() => {
    const handleNaeFinal = (payload: { queryId: string; content: string }): void => {
      if (!payload.queryId.startsWith('board-spec-')) return
      const spec = parseSpecFromContent(payload.content)
      if (spec) {
        setGeneratedSpec(spec.spec)
        layoutRef.current = spec.layout
        setQueryOverrides({})
        setOriginalQueries(Object.fromEntries(spec.spec.panels.map((p) => [p.id, p.query ?? ''])))
        setExpandedQueries({})
        setEditingQueries({})
        setProgress((p) => ({ ...p, specComplete: true }))
        setIsGenerating(false)
        setAiStep('preview')
        setPendingRefineText(null)
        setRefineError(null)
        void updateBoard(boardIdRef.current, { spec: spec.spec, layout: spec.layout })
      } else {
        setProgress((p) => ({
          ...p,
          error: 'Could not parse board spec. Try a more specific description.',
        }))
        setIsGenerating(false)
      }
    }

    const handleSpecGenerated = (payload: {
      boardId: string
      spec: BoardSpec
      layout: LayoutItem[]
    }): void => {
      if (payload.boardId !== boardIdRef.current) return
      setGeneratedSpec(payload.spec)
      layoutRef.current = payload.layout
      setQueryOverrides({})
      setOriginalQueries(Object.fromEntries(payload.spec.panels.map((p) => [p.id, p.query ?? ''])))
      setExpandedQueries({})
      setEditingQueries({})
      setProgress((p) => ({ ...p, specComplete: true }))
      setIsGenerating(false)
      setAiStep('preview')
      setPendingRefineText(null)
      setRefineError(null)
      void updateBoard(boardIdRef.current, { spec: payload.spec, layout: payload.layout })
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
  }, [updateBoard])

  const handleGenerate = async (text: string): Promise<void> => {
    setIsGenerating(true)
    setAiStep('generating')
    setProgress({
      schemaDiscovered: false,
      panelsRecommended: false,
      queriesGenerated: false,
      specComplete: false,
    })
    setTimeout(() => setProgress((p) => ({ ...p, schemaDiscovered: true })), 800)
    setTimeout(() => setProgress((p) => ({ ...p, panelsRecommended: true })), 2000)
    setTimeout(() => setProgress((p) => ({ ...p, queriesGenerated: true })), 3500)
    try {
      await generateSpec(text, sessionIdRef.current, boardIdRef.current)
    } catch {
      setProgress((p) => ({
        ...p,
        error: 'Failed to connect to AI engine. Make sure NAE is running.',
      }))
      setIsGenerating(false)
    }
  }

  const handleRefine = async (): Promise<void> => {
    if (!refinePrompt.trim()) return
    const submittedText = refinePrompt.trim()
    setIsGenerating(true)
    setRefineError(null)
    setPendingRefineText(submittedText)
    setRefinePrompt('') // clear immediately so user can type next refinement
    setProgress((p) => ({ ...p, specComplete: false, error: undefined }))
    try {
      await generateSpec(submittedText, sessionIdRef.current, boardIdRef.current)
    } catch {
      setRefineError('Refinement failed — check that the AI engine is running.')
      setIsGenerating(false)
    }
  }

  if (aiStep === 'generating') {
    return (
      <div className="space-y-6 py-6">
        <div className="text-center space-y-1">
          <Loader2 className="mx-auto h-8 w-8 animate-spin text-accent-blue" />
          <p className="text-sm font-medium text-text-primary">Building your board…</p>
          <p className="text-xs text-text-muted">
            Analysing your request and generating visualisations
          </p>
        </div>
        <div className="space-y-2 max-w-xs mx-auto">
          {[
            { done: progress.schemaDiscovered, label: 'Discovering schema' },
            { done: progress.panelsRecommended, label: 'Recommending chart types' },
            { done: progress.queriesGenerated, label: 'Generating SQL queries' },
            { done: progress.specComplete, label: 'Finalising board spec' },
          ].map(({ done, label }) => (
            <div key={label} className="flex items-center gap-3">
              {done ? (
                <CheckCircle2 size={14} className="text-accent-green shrink-0" />
              ) : (
                <Loader2 size={14} className="animate-spin text-text-muted shrink-0" />
              )}
              <span className={clsx('text-xs', done ? 'text-text-primary' : 'text-text-muted')}>
                {label}
              </span>
            </div>
          ))}
        </div>
        {progress.error && (
          <div className="flex items-center gap-2 rounded-lg border border-accent-red/30 bg-accent-red/5 px-4 py-3 max-w-xs mx-auto">
            <AlertCircle size={14} className="text-accent-red shrink-0" />
            <p className="text-xs text-accent-red">{progress.error}</p>
            <button
              className="ml-auto text-xs text-accent-blue hover:underline shrink-0"
              onClick={() => setAiStep('prompt')}
            >
              Retry
            </button>
          </div>
        )}
      </div>
    )
  }

  if (aiStep === 'preview' && generatedSpec) {
    return (
      <div className="space-y-4">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={16} className="text-accent-green" />
            <p className="text-sm font-semibold text-text-primary">
              {generatedSpec.panels.length} panel{generatedSpec.panels.length === 1 ? '' : 's'}{' '}
              generated
            </p>
          </div>
          <p className="text-2xs text-text-muted">
            Review each panel and override queries if needed
          </p>
        </div>

        {/* Panel review cards */}
        <div className="space-y-3 max-h-[600px] overflow-y-auto pr-1">
          {generatedSpec.panels.map((panel, idx) => {
            const isExpanded = expandedQueries[panel.id] ?? false
            const isEditing = editingQueries[panel.id] ?? false
            const currentQuery = queryOverrides[panel.id] ?? panel.query
            const isOverridden = panel.id in queryOverrides || panel.queryManuallyEdited

            const toggleExpand = (): void =>
              setExpandedQueries((e) => ({ ...e, [panel.id]: !isExpanded }))

            const startEdit = (): void => {
              setQueryOverrides((o) => ({ ...o, [panel.id]: currentQuery }))
              setEditingQueries((e) => ({ ...e, [panel.id]: true }))
              setExpandedQueries((e) => ({ ...e, [panel.id]: true }))
            }

            const saveEdit = (): void => {
              // Persist the query override into the spec
              const updatedPanels = generatedSpec.panels.map((p) =>
                p.id === panel.id ? { ...p, query: currentQuery, queryManuallyEdited: true } : p
              )
              const updatedSpec = { ...generatedSpec, panels: updatedPanels }
              setGeneratedSpec(updatedSpec)
              void updateBoard(boardIdRef.current, { spec: updatedSpec })
              setEditingQueries((e) => ({ ...e, [panel.id]: false }))
            }

            const resetQuery = (): void => {
              const originalSql = originalQueries[panel.id] ?? ''
              // Restore the original AI query in both the spec and overrides
              const updatedPanels = generatedSpec.panels.map((p) =>
                p.id === panel.id ? { ...p, query: originalSql, queryManuallyEdited: false } : p
              )
              const updatedSpec = { ...generatedSpec, panels: updatedPanels }
              setGeneratedSpec(updatedSpec)
              void updateBoard(boardIdRef.current, { spec: updatedSpec })
              setQueryOverrides((o) => {
                const next = { ...o }
                delete next[panel.id]
                return next
              })
              setEditingQueries((e) => ({ ...e, [panel.id]: false }))
            }

            return (
              <div
                key={panel.id}
                className="rounded-xl border border-border-subtle bg-surface-raised overflow-hidden"
              >
                {/* Panel header row */}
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
                      {isOverridden && !isEditing && (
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
                  {/* Actions */}
                  <div className="flex items-center gap-1 shrink-0">
                    {!isEditing && (
                      <button
                        title="Edit SQL query"
                        onClick={startEdit}
                        className="p-1.5 rounded text-text-muted hover:text-accent-blue hover:bg-accent-blue/5 transition-colors"
                      >
                        <Pencil size={14} />
                      </button>
                    )}
                    <button
                      title={isExpanded ? 'Collapse query' : 'Show SQL query'}
                      onClick={toggleExpand}
                      className="p-1.5 rounded text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors"
                    >
                      {isExpanded ? <ChevronUp size={14} /> : <Code2 size={14} />}
                    </button>
                  </div>
                </div>

                {/* SQL block — collapsible */}
                <AnimatePresence>
                  {isExpanded && (
                    <motion.div
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: 'auto', opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.15 }}
                      className="overflow-hidden border-t border-border-subtle"
                    >
                      <div className="px-4 pt-3 pb-4 space-y-3 bg-surface-base">
                        <div className="flex items-center justify-between">
                          <span className="text-2xs font-semibold text-text-muted uppercase tracking-wider flex items-center gap-1">
                            <Code2 size={10} /> Generated SQL
                          </span>
                          {isOverridden && !isEditing && (
                            <button
                              onClick={resetQuery}
                              className="flex items-center gap-1 text-2xs text-accent-orange hover:text-accent-orange transition-colors"
                            >
                              <RotateCcw size={9} /> Reset to AI query
                            </button>
                          )}
                        </div>
                        {isEditing ? (
                          <>
                            <textarea
                              value={currentQuery}
                              onChange={(e) =>
                                setQueryOverrides((o) => ({ ...o, [panel.id]: e.target.value }))
                              }
                              rows={6}
                              spellCheck={false}
                              className="w-full text-xs font-mono bg-surface-overlay border border-border-subtle rounded-lg px-4 py-3 text-text-primary focus:border-accent-blue focus:outline-none resize-y"
                            />
                            <div className="flex items-center gap-2">
                              <button
                                onClick={saveEdit}
                                className="px-3 py-1 rounded-lg bg-accent-blue text-white text-2xs font-medium hover:bg-accent-hover transition-colors"
                              >
                                Save override
                              </button>
                              <button
                                onClick={() => void handleRunSQL(panel.id, currentQuery)}
                                disabled={sqlRunning[panel.id] || !currentQuery?.trim()}
                                className="flex items-center gap-1 px-3 py-1 rounded-lg bg-accent-green/10 border border-accent-green/20 text-accent-green text-2xs font-medium hover:bg-accent-green/20 disabled:opacity-50 transition-colors"
                              >
                                {sqlRunning[panel.id] ? (
                                  <Loader2 size={10} className="animate-spin" />
                                ) : (
                                  <Play size={10} />
                                )}
                                Run
                              </button>
                              <button
                                onClick={() =>
                                  setEditingQueries((e) => ({ ...e, [panel.id]: false }))
                                }
                                className="px-3 py-1 rounded-lg text-2xs text-text-muted hover:text-text-primary transition-colors"
                              >
                                Cancel
                              </button>
                            </div>
                          </>
                        ) : (
                          <>
                            <pre className="text-xs font-mono text-text-secondary bg-surface-overlay rounded-lg px-4 py-3 overflow-x-auto whitespace-pre-wrap leading-relaxed">
                              {currentQuery || (
                                <span className="text-text-muted italic">
                                  No SQL generated for this panel
                                </span>
                              )}
                            </pre>
                            {currentQuery && (
                              <button
                                onClick={() => void handleRunSQL(panel.id, currentQuery)}
                                disabled={sqlRunning[panel.id]}
                                className="flex items-center gap-1 px-3 py-1 rounded-lg bg-accent-green/10 border border-accent-green/20 text-accent-green text-2xs font-medium hover:bg-accent-green/20 disabled:opacity-50 transition-colors w-fit"
                              >
                                {sqlRunning[panel.id] ? (
                                  <Loader2 size={10} className="animate-spin" />
                                ) : (
                                  <Play size={10} />
                                )}
                                Run Query
                              </button>
                            )}
                          </>
                        )}
                        {/* SQL Run Results */}
                        {sqlErrors[panel.id] && (
                          <div className="flex items-center gap-2 rounded-lg border border-accent-red/30 bg-accent-red/5 px-3 py-2 mt-1">
                            <AlertCircle size={11} className="text-accent-red shrink-0" />
                            <p className="text-2xs text-accent-red">{sqlErrors[panel.id]}</p>
                          </div>
                        )}
                        {sqlResults[panel.id] && (
                          <div className="mt-3 rounded-lg border border-border-subtle bg-surface-overlay overflow-hidden">
                            <div className="px-4 py-2 border-b border-border-subtle bg-surface-raised">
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
                              <div className="px-4 py-1.5 border-t border-border-subtle bg-surface-raised text-2xs text-text-muted">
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
        </div>

        {/* Refine with AI */}
        <div className="space-y-2">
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
              {isGenerating && (
                <div className="w-full flex items-center gap-2.5 rounded-2xl bg-surface-overlay border border-border-subtle px-4 py-2.5">
                  <Loader2 size={13} className="animate-spin text-accent-blue shrink-0" />
                  <span className="text-xs text-text-secondary">MIRA is updating your board…</span>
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
              <AlertCircle size={13} className="text-accent-red shrink-0" />
              <p className="text-xs text-accent-red">{refineError}</p>
            </div>
          )}

          <div className="flex gap-2">
            <input
              type="text"
              placeholder='"Add a date filter", "Make the bar chart stacked", "Add a YoY comparison KPI"'
              value={refinePrompt}
              onChange={(e) => setRefinePrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleRefine()
              }}
              disabled={isGenerating}
              className="flex-1 rounded-lg border border-border-subtle bg-surface-raised px-3 py-2 text-xs text-text-primary placeholder:text-text-muted focus:border-accent-blue focus:outline-none"
            />
            <button
              onClick={() => void handleRefine()}
              disabled={!refinePrompt.trim() || isGenerating}
              className="flex items-center gap-1.5 rounded-lg bg-surface-overlay border border-border-subtle px-3 py-2 text-xs text-text-secondary hover:bg-surface-raised disabled:opacity-50 transition-colors"
            >
              {isGenerating ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
              Refine
            </button>
          </div>
        </div>

        {/* Preview Board */}
        {showPreview && generatedSpec && (
          <div className="rounded-xl border border-border-subtle bg-surface-raised overflow-hidden">
            <div className="flex items-center justify-between px-4 py-3 border-b border-border-subtle bg-surface-base">
              <span className="text-sm font-semibold text-text-primary flex items-center gap-2">
                <Eye size={14} className="text-accent-blue" />
                Board Preview
              </span>
              <button
                onClick={() => setShowPreview(false)}
                className="text-xs text-text-muted hover:text-text-primary transition-colors"
              >
                Close
              </button>
            </div>
            {previewLoading ? (
              <div className="flex items-center justify-center gap-2 py-16">
                <Loader2 size={18} className="animate-spin text-accent-blue" />
                <span className="text-sm text-text-muted">Loading panel data…</span>
              </div>
            ) : (
              <div className="p-4 grid grid-cols-2 gap-4 max-h-[500px] overflow-y-auto">
                {generatedSpec.panels.map((panel) => {
                  const panelData = previewData[panel.id] ?? undefined
                  return (
                    <div
                      key={panel.id}
                      className={clsx(
                        'rounded-lg overflow-hidden',
                        panel.type === 'kpi' ? 'h-[120px]' : 'h-[240px]',
                        panel.type === 'table' && 'col-span-2 h-[200px]'
                      )}
                    >
                      <BoardPanel panel={panel} data={panelData ?? undefined} boardId={boardId} />
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {/* Action buttons */}
        <div className="flex items-center justify-between pt-6 mt-2 border-t border-border-subtle">
          <button
            onClick={() => {
              setAiStep('prompt')
              setGeneratedSpec(null)
            }}
            className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm text-text-muted hover:text-text-primary hover:bg-surface-raised transition-colors"
          >
            <ArrowLeft size={14} />
            Back
          </button>
          <div className="flex items-center gap-3">
            <button
              onClick={() => void handlePreview()}
              disabled={previewLoading}
              className="flex items-center gap-2 px-4 py-2.5 rounded-lg border border-border-subtle bg-surface-raised text-sm text-text-primary hover:bg-surface-overlay transition-colors"
            >
              {previewLoading ? <Loader2 size={14} className="animate-spin" /> : <Eye size={14} />}
              Preview
            </button>
            <button
              onClick={onContinue}
              className="flex items-center gap-2 px-6 py-2.5 rounded-lg bg-accent-blue text-white text-sm font-semibold hover:bg-accent-hover transition-colors shadow-sm shadow-accent-blue/20"
            >
              Set Schedule →
              <ArrowRight size={14} />
            </button>
          </div>
        </div>
      </div>
    )
  }

  // Prompt step
  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h2 className="text-2xl font-semibold text-text-primary">Describe your board</h2>
        <p className="text-sm text-text-muted">
          Tell MIRA what insights you want to see. Be specific about metrics, time periods, and
          comparisons — the more detail you give, the better the result.
        </p>
      </div>

      {/* Connected dataset context */}
      <SourceContextBanner boardId={boardId} />

      <textarea
        ref={textareaRef}
        rows={4}
        className="w-full resize-none rounded-xl border border-border-subtle bg-surface-raised p-4 text-sm text-text-primary placeholder:text-text-muted focus:border-accent-blue focus:outline-none focus:ring-1 focus:ring-accent-blue/30"
        placeholder='e.g. "Show weekly sell-through % by category, net sales trend, and top 5 underperforming articles"'
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void handleGenerate(prompt)
        }}
      />

      {/* Quick-start templates */}
      <div className="space-y-2">
        <p className="text-2xs text-text-muted uppercase tracking-wider font-medium">
          Or start from a template
        </p>
        <div className="grid grid-cols-3 gap-2">
          {TEMPLATE_PROMPTS.map((tpl) => (
            <button
              key={tpl.label}
              onClick={() => {
                setPrompt(tpl.prompt)
                textareaRef.current?.focus()
              }}
              className="flex flex-col gap-1 rounded-lg border border-border-subtle bg-surface-raised p-3 text-left hover:border-accent-blue/40 transition-colors"
            >
              <span className="text-xs font-medium text-text-primary">{tpl.label}</span>
              <span className="text-2xs text-text-muted line-clamp-2 leading-relaxed">
                {tpl.prompt}
              </span>
            </button>
          ))}
        </div>
      </div>

      <NavButtons
        onBack={onBack}
        onNext={() => void handleGenerate(prompt)}
        nextLabel="Build with AI"
        nextDisabled={!prompt.trim()}
        nextLoading={isGenerating}
      />
    </div>
  )
}

// ─── Step 4: Schedule + Save ──────────────────────────────────────────────────

const CADENCE_LABELS: Record<string, string> = {
  manual: 'Manual — refresh only when I ask',
  interval: 'Interval — refresh every N minutes',
  cron: 'Cron — custom schedule expression',
  event: 'Event — triggered by upstream data',
}

function StepSchedule({
  boardId,
  onBack,
  onSave,
  isSaving,
}: Readonly<{
  boardId: string
  onBack: () => void
  onSave: () => void
  isSaving: boolean
}>): JSX.Element {
  const { schedules, setSchedule, loadSchedule } = useBoardStore()
  const schedule = schedules[boardId]
  const [cadenceType, setCadenceType] = useState<'manual' | 'interval' | 'cron' | 'event'>(
    (schedule?.cadenceType as 'manual' | 'interval' | 'cron' | 'event') ?? 'manual'
  )
  const [cadenceExpr, setCadenceExpr] = useState(
    schedule?.cadenceExpr || (schedule?.cadenceType === 'interval' ? String(30 * 60000) : '')
  )
  const [saved, setSaved] = useState(false)

  const handleSaveSchedule = async (): Promise<void> => {
    await setSchedule({ boardId, cadenceType, cadenceExpr })
    await loadSchedule(boardId)
    setSaved(true)
    onSave()
  }

  return (
    <div className="space-y-7">
      <div className="space-y-2">
        <h2 className="text-2xl font-semibold text-text-primary">Set refresh schedule</h2>
        <p className="text-sm text-text-muted">
          How often should this board automatically pull fresh data from your source?
        </p>
      </div>

      {/* Cadence selector */}
      <div className="space-y-3">
        {(['manual', 'interval', 'cron', 'event'] as const).map((type) => (
          <button
            key={type}
            onClick={() => {
              setCadenceType(type)
              if (type === 'interval' && !cadenceExpr) {
                setCadenceExpr(String(30 * 60000))
              }
            }}
            className={clsx(
              'w-full flex items-center gap-4 px-5 py-4 rounded-xl border-2 text-left transition-all',
              cadenceType === type
                ? 'border-accent-blue/50 bg-accent-blue/5 shadow-sm'
                : 'border-border-subtle bg-surface-raised hover:bg-surface-overlay hover:border-border-strong'
            )}
          >
            <div
              className={clsx(
                'w-5 h-5 rounded-full border-2 flex items-center justify-center shrink-0',
                cadenceType === type ? 'border-accent-blue' : 'border-border-strong'
              )}
            >
              {cadenceType === type && <div className="w-2.5 h-2.5 rounded-full bg-accent-blue" />}
            </div>
            <div className="flex-1">
              <div
                className={clsx(
                  'text-sm font-semibold capitalize',
                  cadenceType === type ? 'text-text-primary' : 'text-text-secondary'
                )}
              >
                {type}
              </div>
              <div className="text-xs text-text-muted mt-0.5">{CADENCE_LABELS[type]}</div>
            </div>
            {cadenceType === type && (
              <CheckCircle2 size={16} className="text-accent-blue shrink-0" />
            )}
          </button>
        ))}
      </div>

      {/* Expression input */}
      {cadenceType === 'interval' && (
        <div className="flex items-center gap-3 px-4 py-3 rounded-xl border border-border-subtle bg-surface-raised">
          <RefreshCw size={14} className="text-text-muted shrink-0" />
          <span className="text-xs text-text-muted">Every</span>
          <input
            type="number"
            min={1}
            value={cadenceExpr ? Math.round(Number(cadenceExpr) / 60000) : 30}
            onChange={(e) => setCadenceExpr(String(Number(e.target.value) * 60000))}
            className="w-16 bg-surface-overlay border border-border-subtle rounded px-2 py-1 text-xs text-text-primary text-center focus:outline-none focus:border-accent-blue"
          />
          <span className="text-xs text-text-muted">minutes</span>
        </div>
      )}

      {cadenceType === 'cron' && (
        <div className="space-y-1.5">
          <label htmlFor="cron-expr" className="text-2xs font-medium text-text-secondary">
            Cron expression
          </label>
          <input
            id="cron-expr"
            type="text"
            placeholder="0 9 * * 1-5  (weekdays at 9am)"
            value={cadenceExpr}
            onChange={(e) => setCadenceExpr(e.target.value)}
            className="w-full rounded-lg border border-border-subtle bg-surface-raised px-3 py-2 text-xs text-text-primary placeholder:text-text-muted focus:border-accent-blue focus:outline-none font-mono"
          />
        </div>
      )}

      {/* Save board */}
      <div className="flex items-center justify-between pt-6 mt-2 border-t border-border-subtle">
        <button
          onClick={onBack}
          className="flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm text-text-muted hover:text-text-primary hover:bg-surface-raised transition-colors"
        >
          <ArrowLeft size={14} />
          Back
        </button>
        <button
          onClick={() => void handleSaveSchedule()}
          disabled={isSaving || saved}
          className="flex items-center gap-2 px-6 py-2.5 rounded-lg bg-accent-blue text-white text-sm font-semibold hover:bg-accent-hover disabled:opacity-60 transition-colors shadow-sm shadow-accent-blue/20"
        >
          {isSaving ? <Loader2 size={14} className="animate-spin" /> : <CheckCircle2 size={14} />}
          Save Board
        </button>
      </div>
    </div>
  )
}

// ─── Main Wizard ──────────────────────────────────────────────────────────────

export function BoardSetupWizard({
  boardId,
  onComplete,
}: Readonly<BoardSetupWizardProps>): JSX.Element {
  const { boards } = useBoardStore()
  const board = boards.find((b) => b.id === boardId)

  const [step, setStep] = useState<SetupStep>('source')
  const [isSaving, setIsSaving] = useState(false)

  const boardName = board?.name ?? 'New Board'

  const handleSave = (): void => {
    setIsSaving(true)
    // Small delay so the user sees the saving state before navigating
    setTimeout(() => {
      setIsSaving(false)
      onComplete(boardId)
    }, 400)
  }

  return (
    <div className="flex flex-1 flex-col overflow-hidden bg-surface-base">
      {/* Top bar */}
      <div className="shrink-0 px-6 py-4 border-b border-border-subtle flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-accent-blue/10 flex items-center justify-center">
            <BarChart3 size={16} className="text-accent-blue" />
          </div>
          <div>
            <div className="text-xs font-semibold text-text-primary">{boardName}</div>
            <div className="text-2xs text-text-muted">Board setup</div>
          </div>
        </div>
        <StepIndicator steps={STEPS} current={step} />
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-4xl mx-auto px-6 py-8">
          <AnimatePresence mode="wait">
            <motion.div
              key={step}
              initial={{ opacity: 0, x: 16 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -16 }}
              transition={{ duration: 0.18 }}
            >
              {step === 'source' && (
                <StepDataSource boardId={boardId} onContinue={() => setStep('build')} />
              )}

              {step === 'build' && (
                <StepBuildAI
                  boardId={boardId}
                  onBack={() => setStep('source')}
                  onContinue={() => setStep('schedule')}
                />
              )}

              {step === 'schedule' && (
                <StepSchedule
                  boardId={boardId}
                  onBack={() => setStep('build')}
                  onSave={handleSave}
                  isSaving={isSaving}
                />
              )}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </div>
  )
}
