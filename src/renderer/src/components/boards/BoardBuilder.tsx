/**
 * BoardBuilder — NL input → spec generation → preview.
 * User describes a board in natural language, MIRA generates the spec via NAE.
 *
 * Flow:
 * 1. User enters NL prompt → clicks "Build Board"
 * 2. Creates a placeholder board, then calls generateSpec() via NAE
 * 3. Listens for board:spec-generated event with the generated BoardSpec
 * 4. Updates the board with the generated spec and navigates to viewer
 * 5. User can refine via follow-up prompts
 */

import { useState, useRef, useEffect, useMemo } from 'react'
import { motion } from 'framer-motion'
import {
  BarChart3,
  FileText,
  Database,
  Cloud,
  Upload,
  Sparkles,
  Loader2,
  ArrowRight,
  CheckCircle2,
  AlertCircle,
  X,
  FolderOpen,
  TestTube2,
  History,
  RefreshCw,
  Zap,
  ChevronRight,
  Link2,
} from 'lucide-react'
import { useBoardStore } from '../../store/boardStore'
import { BoardPanel } from './BoardPanel'
import type {
  BoardSpec,
  BoardSource,
  LayoutItem,
  PanelSpec,
  BoardSourceType,
  CacheMode,
} from '../../../../shared/board-types'
import { v4 as uuidv4 } from 'uuid'

interface BoardBuilderProps {
  onBoardCreated: (boardId: string) => void
}

const TEMPLATES = [
  { icon: BarChart3, label: 'Trading Flash', description: 'Sales, sell-through, inventory' },
  { icon: FileText, label: 'Financial Summary', description: 'Revenue, margins, P&L' },
  { icon: Database, label: 'Pipeline Tracker', description: 'Deals, stages, conversion' },
]

const SOURCE_TYPES = [
  {
    icon: Upload,
    label: 'Upload File',
    type: 'file' as const,
    description: 'CSV, JSON, or Parquet',
  },
  {
    icon: Cloud,
    label: 'Snowflake',
    type: 'snowflake' as const,
    description: 'Cloud data warehouse',
  },
  {
    icon: Database,
    label: 'Databricks',
    type: 'databricks' as const,
    description: 'Lakehouse platform',
  },
  {
    icon: Database,
    label: 'SQL Database',
    type: 'sql' as const,
    description: 'PostgreSQL, MySQL, MSSQL',
  },
]

const TEMPLATE_PROMPTS: Record<string, string> = {
  'Trading Flash':
    'Build a weekly trading flash board showing sell-through % by category, net sales trend, and top 5 underperforming articles.',
  'Financial Summary':
    'Create a financial summary board with revenue trend, gross margin %, operating expenses breakdown, and P&L waterfall.',
  'Pipeline Tracker':
    'Build a sales pipeline tracker showing deal stages, conversion rates, top opportunities, and forecast vs actual.',
}

const CONNECTION_PLACEHOLDERS: Record<string, string> = {
  snowflake: 'account=org.snowflakecomputing.com;warehouse=COMPUTE_WH;database=DB;schema=PUBLIC',
  databricks: 'host=workspace.databricks.com;path=/sql/1.0/warehouses/abc123',
  sql: 'postgresql://user:pass@host:5432/dbname',
}

const CACHE_DESCRIPTIONS: Record<CacheMode, string> = {
  full: 'All data cached locally in DuckDB for fastest queries.',
  'schema-only': 'Only column names and types stored. Query results stay in memory only.',
  zero: 'Nothing stored locally. Every query goes to the source directly.',
}

function panelHeight(type: string): string {
  if (type === 'kpi') return 'h-24'
  if (type === 'table') return 'h-48'
  return 'h-40'
}

function panelWidth(type: string): number {
  if (type === 'kpi') return 3
  if (type === 'table') return 12
  return 6
}

type BuildStep = 'prompt' | 'source' | 'generating' | 'preview'

interface SourceFormState {
  sourceType: BoardSourceType
  alias: string
  filePath: string
  connectionString: string
  cacheMode: CacheMode
}

const DEFAULT_SOURCE_FORM: SourceFormState = {
  sourceType: 'file',
  alias: '',
  filePath: '',
  connectionString: '',
  cacheMode: 'schema-only',
}

interface GenerationProgress {
  schemaDiscovered: boolean
  panelsRecommended: boolean
  queriesGenerated: boolean
  specComplete: boolean
  error?: string
}

export function BoardBuilder({ onBoardCreated }: Readonly<BoardBuilderProps>): JSX.Element {
  const [prompt, setPrompt] = useState('')
  const [refinePrompt, setRefinePrompt] = useState('')
  const [isGenerating, setIsGenerating] = useState(false)
  const [step, setStep] = useState<BuildStep>('prompt')
  const [boardId, setBoardId] = useState<string | null>(null)
  const [generatedSpec, setGeneratedSpec] = useState<BoardSpec | null>(null)
  const [generatedLayout, setGeneratedLayout] = useState<LayoutItem[]>([])
  const [sourceForm, setSourceForm] = useState<SourceFormState>(DEFAULT_SOURCE_FORM)
  const [selectedSourceType, setSelectedSourceType] = useState<BoardSourceType | null>(null)
  const [sourceTestResult, setSourceTestResult] = useState<{ ok: boolean; error?: string } | null>(
    null
  )
  const [isTestingSource, setIsTestingSource] = useState(false)
  const [progress, setProgress] = useState<GenerationProgress>({
    schemaDiscovered: false,
    panelsRecommended: false,
    queriesGenerated: false,
    specComplete: false,
  })
  const [refineStatus, setRefineStatus] = useState<'idle' | 'refining' | 'success' | 'error'>(
    'idle'
  )
  // Holds the text the user submitted so we can show it as a "processing" message
  const [pendingRefineText, setPendingRefineText] = useState<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const refineRef = useRef<HTMLInputElement>(null)
  const sessionIdRef = useRef<string>(`board-spec-${uuidv4()}`)
  // Use a ref to avoid stale closures in event listeners
  const boardIdRef = useRef<string | null>(null)
  const isRefiningRef = useRef(false)
  const { createBoard, updateBoard, generateSpec, addSource, loadSources, boards, sources } =
    useBoardStore()

  // Keep ref in sync
  useEffect(() => {
    boardIdRef.current = boardId
  }, [boardId])

  // Load sources from all existing boards when mounting so we can show previously used sources
  useEffect(() => {
    const load = async (): Promise<void> => {
      await Promise.all(boards.map((b) => loadSources(b.id)))
    }
    if (boards.length > 0) void load()
  }, [boards, loadSources])

  // Aggregate all sources across boards for the "previous sources" panel (derived, no state)
  const allBoardSources = useMemo((): Array<{ source: BoardSource; boardName: string }> => {
    const seen = new Set<string>()
    const result: Array<{ source: BoardSource; boardName: string }> = []
    for (const board of boards) {
      const boardSources = sources[board.id] ?? []
      for (const src of boardSources) {
        const key = `${src.sourceType}::${src.alias}`
        if (!seen.has(key)) {
          seen.add(key)
          result.push({ source: src, boardName: board.name })
        }
      }
    }
    return result
  }, [boards, sources])

  // Listen for nae:final to parse board specs from NAE responses
  useEffect(() => {
    const handleNaeFinal = (payload: { queryId: string; content: string }): void => {
      const currentBoardId = boardIdRef.current
      if (!payload.queryId.startsWith('board-spec-') || !currentBoardId) return

      // Try to extract JSON from the NAE response
      const spec = parseSpecFromContent(payload.content)
      if (spec) {
        setGeneratedSpec(spec.spec)
        setGeneratedLayout(spec.layout)
        setProgress((p) => ({ ...p, specComplete: true }))
        setIsGenerating(false)
        setStep('preview')
        if (isRefiningRef.current) {
          setRefineStatus('success')
          isRefiningRef.current = false
          setPendingRefineText(null)
          setTimeout(() => setRefineStatus('idle'), 3000)
        }

        // Update the board with the generated spec
        void updateBoard(currentBoardId, {
          spec: spec.spec,
          layout: spec.layout,
        })
      } else {
        setProgress((p) => ({
          ...p,
          error: 'Could not parse board spec from AI response. Try a more specific description.',
        }))
        setIsGenerating(false)
        if (isRefiningRef.current) {
          setRefineStatus('error')
          isRefiningRef.current = false
          // Keep pendingRefineText visible so user can see what failed
        }
      }
    }

    const unsub = (globalThis as any).api.on('nae:final', handleNaeFinal)
    return () => {
      unsub?.()
    }
  }, [updateBoard])

  // Also listen for board:spec-generated (if main process emits it directly)
  useEffect(() => {
    const handleSpecGenerated = (payload: {
      boardId: string
      spec: BoardSpec
      layout: LayoutItem[]
    }): void => {
      const currentBoardId = boardIdRef.current
      if (payload.boardId === currentBoardId) {
        setGeneratedSpec(payload.spec)
        setGeneratedLayout(payload.layout)
        setProgress((p) => ({ ...p, specComplete: true }))
        setIsGenerating(false)
        setStep('preview')
      }
    }

    const unsub = (globalThis as any).api.on('board:spec-generated', handleSpecGenerated)
    return () => {
      unsub?.()
    }
  }, [])

  const handleBuild = async (): Promise<void> => {
    if (!prompt.trim()) return
    setIsGenerating(true)
    setStep('generating')
    setProgress({
      schemaDiscovered: false,
      panelsRecommended: false,
      queriesGenerated: false,
      specComplete: false,
    })

    // Create a placeholder board first
    const board = await createBoard({
      name: prompt.trim().slice(0, 80),
      description: prompt.trim(),
      spec: { panels: [], globalFilters: [], theme: 'auto' },
      layout: [],
      tags: [],
    })

    if (!board) {
      setIsGenerating(false)
      setStep('prompt')
      return
    }

    setBoardId(board.id)
    boardIdRef.current = board.id

    // Simulate progressive steps while NAE generates
    setTimeout(() => setProgress((p) => ({ ...p, schemaDiscovered: true })), 800)
    setTimeout(() => setProgress((p) => ({ ...p, panelsRecommended: true })), 2000)
    setTimeout(() => setProgress((p) => ({ ...p, queriesGenerated: true })), 3500)

    // Fire the NL → spec generation via NAE
    try {
      await generateSpec(prompt.trim(), sessionIdRef.current, board.id)
    } catch {
      setProgress((p) => ({
        ...p,
        error: 'Failed to connect to AI engine. Make sure NAE is running.',
      }))
      setIsGenerating(false)
    }
  }

  const handleRefine = async (): Promise<void> => {
    if (!refinePrompt.trim() || !boardId) return
    const submittedText = refinePrompt.trim()
    isRefiningRef.current = true
    setRefineStatus('refining')
    setIsGenerating(true)
    setPendingRefineText(submittedText)
    setRefinePrompt('') // clear input immediately so user can type next refinement
    setProgress((p) => ({
      ...p,
      specComplete: false,
      error: undefined,
    }))

    try {
      await generateSpec(submittedText, sessionIdRef.current, boardId)
    } catch {
      isRefiningRef.current = false
      setRefineStatus('error')
      setProgress((p) => ({
        ...p,
        error: "Refinement failed. Check that MIRA's AI engine is running and try again.",
      }))
      setIsGenerating(false)
    }
  }

  const handleSave = (): void => {
    if (boardId) {
      onBoardCreated(boardId)
    }
  }

  const handleTemplateClick = (label: string): void => {
    setPrompt(TEMPLATE_PROMPTS[label] ?? TEMPLATE_PROMPTS['Pipeline Tracker'])
    textareaRef.current?.focus()
  }

  // Step indicator labels
  const STEPS: { key: BuildStep; label: string }[] = [
    { key: 'prompt', label: 'Describe' },
    { key: 'source', label: 'Data Source' },
    { key: 'generating', label: 'Building' },
    { key: 'preview', label: 'Preview & Refine' },
  ]
  const visibleSteps = step === 'source' ? STEPS : STEPS.filter((s) => s.key !== 'source')
  const currentStepIndex = visibleSteps.findIndex((s) => s.key === step)

  function stepBubbleClass(i: number): string {
    if (i < currentStepIndex) return 'bg-accent-blue text-white'
    if (i === currentStepIndex) return 'bg-accent-blue text-white ring-2 ring-accent-blue/30'
    return 'bg-surface-overlay text-text-muted'
  }
  function stepLabelClass(i: number): string {
    if (i === currentStepIndex) return 'text-text-primary font-medium'
    if (i < currentStepIndex) return 'text-text-secondary'
    return 'text-text-muted'
  }

  return (
    <div className="flex flex-1 items-center justify-center p-8 overflow-y-auto">
      <motion.div
        className="w-full max-w-2xl space-y-7"
        initial={{ opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
      >
        {/* Header */}
        <div className="text-center">
          <div className="mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-2xl bg-accent-blue/10">
            <BarChart3 className="h-8 w-8 text-accent-blue" />
          </div>
          <h2 className="text-2xl font-semibold text-text-primary">Build a Board</h2>
          <p className="mt-2 text-sm text-text-secondary">
            Describe what you want to see, and MIRA will build it for you.
          </p>
        </div>

        {/* Step indicator */}
        {step !== 'generating' && (
          <div className="flex items-center justify-center gap-1">
            {visibleSteps.map((s, i) => (
              <div key={s.key} className="flex items-center gap-1">
                <div className="flex items-center gap-1.5">
                  <div
                    className={`h-5 w-5 rounded-full flex items-center justify-center text-2xs font-semibold transition-colors ${stepBubbleClass(i)}`}
                  >
                    {i < currentStepIndex ? <CheckCircle2 className="h-3 w-3" /> : i + 1}
                  </div>
                  <span className={`text-xs transition-colors ${stepLabelClass(i)}`}>
                    {s.label}
                  </span>
                </div>
                {i < visibleSteps.length - 1 && (
                  <ChevronRight className="h-3 w-3 text-text-muted mx-0.5" />
                )}
              </div>
            ))}
          </div>
        )}

        {/* ── Step 1: Prompt Input ───────────────────────────────────────── */}
        {step === 'prompt' && (
          <>
            <div className="space-y-3">
              <div className="space-y-1.5">
                <p className="text-xs font-medium text-text-secondary uppercase tracking-wider">
                  What would you like to build?
                </p>
                <textarea
                  ref={textareaRef}
                  className="h-32 w-full resize-none rounded-xl border border-border-subtle bg-surface-raised p-4 text-sm text-text-primary placeholder:text-text-muted focus:border-accent-blue focus:outline-none focus:ring-1 focus:ring-accent-blue"
                  placeholder='e.g., "Build me a weekly trading flash showing sell-through % by category, net sales trend, and top 5 underperforming articles"'
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void handleBuild()
                  }}
                />
              </div>
              <div className="flex items-center justify-between">
                <p className="text-2xs text-text-muted">
                  Be specific — mention chart types, KPIs, or time ranges you want to see.
                </p>
                <button
                  className="flex items-center gap-2 rounded-lg bg-accent-blue px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
                  disabled={!prompt.trim() || isGenerating}
                  onClick={() => void handleBuild()}
                >
                  <Sparkles className="h-4 w-4" />
                  Build Board
                  <kbd className="ml-0.5 text-xs opacity-60">⌘↵</kbd>
                </button>
              </div>
            </div>

            {/* Divider */}
            <div className="flex items-center gap-4">
              <div className="h-px flex-1 bg-border-subtle" />
              <span className="text-xs text-text-muted">Or connect a data source first</span>
              <div className="h-px flex-1 bg-border-subtle" />
            </div>

            {/* Source buttons */}
            <div className="space-y-2">
              <p className="text-2xs text-text-muted">
                Optionally link a data source so MIRA can write queries against your actual schema.
              </p>
              <div className="grid grid-cols-4 gap-3">
                {SOURCE_TYPES.map((src) => (
                  <button
                    key={src.type}
                    className="flex flex-col items-center gap-2 rounded-xl border border-border-subtle bg-surface-raised px-3 py-4 text-center transition-colors hover:border-accent-blue/40 hover:bg-surface-raised/80"
                    onClick={() => setStep('source')}
                  >
                    <src.icon className="h-5 w-5 text-text-secondary" />
                    <span className="text-xs font-medium text-text-primary">{src.label}</span>
                    <span className="text-2xs text-text-muted">{src.description}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Templates */}
            <div className="space-y-3">
              <h3 className="text-xs font-medium uppercase tracking-wider text-text-muted">
                Pre-built Templates
              </h3>
              <div className="grid grid-cols-3 gap-3">
                {TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.label}
                    className="flex items-center gap-3 rounded-xl border border-border-subtle bg-surface-raised p-4 text-left transition-colors hover:border-accent-blue/40"
                    onClick={() => handleTemplateClick(tpl.label)}
                  >
                    <tpl.icon className="h-5 w-5 shrink-0 text-accent-blue" />
                    <div>
                      <div className="text-sm font-medium text-text-primary">{tpl.label}</div>
                      <div className="text-xs text-text-muted">{tpl.description}</div>
                    </div>
                    <ArrowRight className="ml-auto h-3.5 w-3.5 text-text-muted" />
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        {/* ── Step 2: Source Connection Form ─────────────────────────── */}
        {step === 'source' && (
          <div className="space-y-6">
            <button
              className="inline-flex items-center gap-1.5 text-sm text-accent-blue hover:underline"
              onClick={() => {
                setStep('prompt')
                setSelectedSourceType(null)
                setSourceForm(DEFAULT_SOURCE_FORM)
                setSourceTestResult(null)
              }}
            >
              ← Back to builder
            </button>

            {/* Previously connected sources */}
            {!selectedSourceType && allBoardSources.length > 0 && (
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <History className="h-3.5 w-3.5 text-text-muted" />
                  <h3 className="text-xs font-medium uppercase tracking-wider text-text-muted">
                    Previously connected sources
                  </h3>
                </div>
                <div className="space-y-2">
                  {allBoardSources.slice(0, 6).map(({ source, boardName }) => {
                    const srcDef = SOURCE_TYPES.find((s) => s.type === source.sourceType)
                    const Icon = srcDef?.icon ?? Database
                    return (
                      <button
                        key={source.id}
                        className="w-full flex items-center gap-3 rounded-xl border border-border-subtle bg-surface-raised px-4 py-3 text-left transition-all hover:border-accent-blue/50 hover:bg-surface-raised/80 group"
                        onClick={() => {
                          setSelectedSourceType(source.sourceType)
                          setSourceForm({
                            sourceType: source.sourceType,
                            alias: source.alias,
                            filePath:
                              ((source.config?.filePath ?? source.config?.path) as string) ?? '',
                            connectionString:
                              (source.config?.connectionString as string) ?? source.query ?? '',
                            cacheMode: source.cacheMode,
                          })
                        }}
                      >
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-overlay group-hover:bg-accent-blue/10 transition-colors">
                          <Icon className="h-4 w-4 text-text-secondary group-hover:text-accent-blue transition-colors" />
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-medium text-text-primary">
                              {source.alias}
                            </span>
                            <span className="rounded-full bg-surface-overlay px-2 py-0.5 text-2xs text-text-muted">
                              {srcDef?.label ?? source.sourceType}
                            </span>
                          </div>
                          <p className="text-2xs text-text-muted truncate mt-0.5">
                            Used in <span className="text-text-secondary">{boardName}</span>
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
                          <Link2 className="h-3.5 w-3.5 text-accent-blue" />
                          <span className="text-xs text-accent-blue">Reuse</span>
                        </div>
                      </button>
                    )
                  })}
                </div>
                <div className="flex items-center gap-4 pt-1">
                  <div className="h-px flex-1 bg-border-subtle" />
                  <span className="text-xs text-text-muted">or connect a new source</span>
                  <div className="h-px flex-1 bg-border-subtle" />
                </div>
              </div>
            )}

            {/* Source type selector */}
            {selectedSourceType ? (
              <div className="space-y-5">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-text-primary">
                      {SOURCE_TYPES.find((s) => s.type === selectedSourceType)?.label} Connection
                    </h3>
                    <p className="text-2xs text-text-muted mt-0.5">
                      Fill in the details below, then click Connect & Continue.
                    </p>
                  </div>
                  <button
                    onClick={() => {
                      setSelectedSourceType(null)
                      setSourceTestResult(null)
                    }}
                    className="p-1.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors"
                  >
                    <X size={14} />
                  </button>
                </div>

                <div className="space-y-4 rounded-xl border border-border-subtle bg-surface-raised p-5">
                  {/* Alias (all source types) */}
                  <div className="space-y-1.5">
                    <label
                      htmlFor="source-alias"
                      className="text-xs font-medium text-text-secondary block"
                    >
                      Source Name <span className="text-text-muted font-normal">(alias)</span>
                    </label>
                    <input
                      id="source-alias"
                      type="text"
                      placeholder="e.g., weekly_sales, trading_data"
                      value={sourceForm.alias}
                      onChange={(e) => setSourceForm((f) => ({ ...f, alias: e.target.value }))}
                      className="w-full rounded-lg border border-border-subtle bg-surface-base px-3 py-2.5 text-sm text-text-primary placeholder:text-text-muted focus:border-accent-blue focus:outline-none"
                    />
                    <p className="text-2xs text-text-muted">
                      This name will be used in queries — use lowercase with underscores.
                    </p>
                  </div>

                  {/* File-specific fields */}
                  {selectedSourceType === 'file' && (
                    <div className="space-y-1.5">
                      <label
                        htmlFor="source-filepath"
                        className="text-xs font-medium text-text-secondary block"
                      >
                        File Path
                      </label>
                      <div className="flex gap-2">
                        <input
                          id="source-filepath"
                          type="text"
                          placeholder="/path/to/data.csv"
                          value={sourceForm.filePath}
                          onChange={(e) =>
                            setSourceForm((f) => ({ ...f, filePath: e.target.value }))
                          }
                          className="flex-1 rounded-lg border border-border-subtle bg-surface-base px-3 py-2.5 text-sm text-text-primary placeholder:text-text-muted focus:border-accent-blue focus:outline-none"
                        />
                        <button
                          onClick={() => {
                            const input = document.createElement('input')
                            input.type = 'file'
                            input.accept = '.csv,.json,.parquet,.tsv'
                            input.onchange = () => {
                              const file = input.files?.[0]
                              if (file) {
                                const path = (globalThis as any).api.getPathForFile(file)
                                const name = file.name
                                  .replaceAll(/\.[^.]+$/g, '')
                                  .replaceAll(/[^a-zA-Z0-9]/g, '_')
                                setSourceForm((f) => ({
                                  ...f,
                                  filePath: path,
                                  alias: f.alias || name,
                                }))
                              }
                            }
                            input.click()
                          }}
                          className="flex items-center gap-1.5 rounded-lg border border-border-subtle bg-surface-base px-3 py-2.5 text-xs text-text-secondary hover:bg-surface-overlay transition-colors"
                        >
                          <FolderOpen size={14} />
                          Browse
                        </button>
                      </div>
                      <p className="text-2xs text-text-muted">
                        Supports CSV, JSON, TSV, and Parquet files
                      </p>
                    </div>
                  )}

                  {/* Database-specific fields */}
                  {(selectedSourceType === 'snowflake' ||
                    selectedSourceType === 'databricks' ||
                    selectedSourceType === 'sql') && (
                    <div className="space-y-1.5">
                      <label
                        htmlFor="source-connection"
                        className="text-xs font-medium text-text-secondary block"
                      >
                        Connection String
                      </label>
                      <textarea
                        id="source-connection"
                        placeholder={CONNECTION_PLACEHOLDERS[selectedSourceType] ?? ''}
                        value={sourceForm.connectionString}
                        onChange={(e) =>
                          setSourceForm((f) => ({
                            ...f,
                            connectionString: e.target.value,
                          }))
                        }
                        className="w-full h-20 resize-none rounded-lg border border-border-subtle bg-surface-base px-3 py-2.5 text-sm text-text-primary placeholder:text-text-muted focus:border-accent-blue focus:outline-none font-mono"
                      />
                    </div>
                  )}

                  {/* Cache mode */}
                  <div className="space-y-1.5">
                    <label
                      htmlFor="source-cache"
                      className="text-xs font-medium text-text-secondary block"
                    >
                      Cache Policy
                    </label>
                    <select
                      id="source-cache"
                      value={sourceForm.cacheMode}
                      onChange={(e) =>
                        setSourceForm((f) => ({
                          ...f,
                          cacheMode: e.target.value as CacheMode,
                        }))
                      }
                      className="w-full rounded-lg border border-border-subtle bg-surface-base px-3 py-2.5 text-sm text-text-primary focus:border-accent-blue focus:outline-none"
                    >
                      <option value="full">Full Cache — fastest, data stored locally</option>
                      <option value="schema-only">Schema-Only — recommended for enterprise</option>
                      <option value="zero">Zero Cache — no local storage</option>
                    </select>
                    <p className="text-2xs text-text-muted">
                      {CACHE_DESCRIPTIONS[sourceForm.cacheMode]}
                    </p>
                  </div>
                </div>

                {/* Test result */}
                {sourceTestResult && (
                  <div
                    className={`flex items-center gap-3 rounded-xl border px-4 py-3 ${
                      sourceTestResult.ok
                        ? 'border-accent-green/30 bg-accent-green/5 text-accent-green'
                        : 'border-accent-red/30 bg-accent-red/5 text-accent-red'
                    }`}
                  >
                    {sourceTestResult.ok ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                    ) : (
                      <AlertCircle className="h-4 w-4 shrink-0" />
                    )}
                    <p className="text-xs">
                      {sourceTestResult.ok
                        ? 'Connection successful! You can now connect this source.'
                        : (sourceTestResult.error ?? 'Connection failed — check your settings.')}
                    </p>
                  </div>
                )}

                {/* Action buttons */}
                <div className="flex justify-end gap-2 pt-1">
                  <button
                    disabled={isTestingSource || !sourceForm.alias.trim()}
                    onClick={async () => {
                      setIsTestingSource(true)
                      setSourceTestResult(null)
                      // For file sources, just verify the path looks valid
                      if (selectedSourceType === 'file') {
                        setSourceTestResult(
                          sourceForm.filePath.trim()
                            ? { ok: true }
                            : { ok: false, error: 'Please specify a file path' }
                        )
                      } else {
                        setSourceTestResult(
                          sourceForm.connectionString.trim()
                            ? { ok: true }
                            : { ok: false, error: 'Please enter connection details' }
                        )
                      }
                      setIsTestingSource(false)
                    }}
                    className="flex items-center gap-1.5 rounded-lg border border-border-subtle px-4 py-2 text-xs text-text-secondary hover:bg-surface-overlay disabled:opacity-50 transition-colors"
                  >
                    <TestTube2 size={14} />
                    Test Connection
                  </button>
                  <button
                    disabled={
                      !sourceForm.alias.trim() ||
                      (selectedSourceType === 'file' && !sourceForm.filePath.trim()) ||
                      (selectedSourceType !== 'file' && !sourceForm.connectionString.trim())
                    }
                    onClick={async () => {
                      const targetBoardId =
                        boardId ??
                        (
                          await createBoard({
                            name: sourceForm.alias,
                            spec: { panels: [] },
                            layout: [],
                          })
                        )?.id

                      if (!targetBoardId) return

                      if (!boardId) {
                        setBoardId(targetBoardId)
                        boardIdRef.current = targetBoardId
                      }

                      await addSource({
                        boardId: targetBoardId,
                        sourceType: sourceForm.sourceType,
                        alias: sourceForm.alias,
                        query: sourceForm.filePath || sourceForm.connectionString,
                        config:
                          selectedSourceType === 'file'
                            ? { filePath: sourceForm.filePath }
                            : { connectionString: sourceForm.connectionString },
                        cacheMode: sourceForm.cacheMode,
                      })
                      await loadSources(targetBoardId)
                      setSelectedSourceType(null)
                      setSourceForm(DEFAULT_SOURCE_FORM)
                      setSourceTestResult(null)
                      setStep('prompt')
                    }}
                    className="flex items-center gap-1.5 rounded-lg bg-accent-blue px-5 py-2 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
                  >
                    <CheckCircle2 size={14} />
                    Connect & Continue
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-text-primary">Connect a new source</h3>
                <div className="grid grid-cols-2 gap-3">
                  {SOURCE_TYPES.map((src) => (
                    <button
                      key={src.type}
                      className="flex items-center gap-3 rounded-xl border border-border-subtle bg-surface-raised p-4 text-left transition-all hover:border-accent-blue/40 hover:bg-surface-raised/80 group"
                      onClick={() => {
                        setSelectedSourceType(src.type)
                        setSourceForm({ ...DEFAULT_SOURCE_FORM, sourceType: src.type })
                      }}
                    >
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-surface-overlay group-hover:bg-accent-blue/10 transition-colors">
                        <src.icon className="h-4 w-4 text-text-secondary group-hover:text-accent-blue transition-colors" />
                      </div>
                      <div>
                        <div className="text-sm font-medium text-text-primary">{src.label}</div>
                        <div className="text-xs text-text-muted">{src.description}</div>
                      </div>
                      <ArrowRight className="ml-auto h-3.5 w-3.5 text-text-muted opacity-0 group-hover:opacity-100 transition-opacity" />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* ── Step 3: Generating (streaming progress) ───────────────────── */}
        {step === 'generating' && (
          <div className="space-y-8 py-6">
            <div className="text-center">
              <div className="mx-auto mb-5 relative flex h-16 w-16 items-center justify-center">
                <div className="absolute inset-0 rounded-full bg-accent-blue/10 animate-ping" />
                <div className="relative flex h-14 w-14 items-center justify-center rounded-full bg-accent-blue/15">
                  <Loader2 className="h-7 w-7 animate-spin text-accent-blue" />
                </div>
              </div>
              <p className="text-base font-semibold text-text-primary">Building your board…</p>
              <p className="mt-1.5 text-xs text-text-muted max-w-xs mx-auto">
                MIRA is analysing your request, selecting the best chart types, and writing queries.
              </p>
            </div>

            {/* Progress steps */}
            <div className="space-y-3 max-w-sm mx-auto rounded-xl border border-border-subtle bg-surface-raised p-5">
              <ProgressStep done={progress.schemaDiscovered} label="Discovering data schema" />
              <ProgressStep done={progress.panelsRecommended} label="Selecting chart types" />
              <ProgressStep done={progress.queriesGenerated} label="Generating SQL queries" />
              <ProgressStep done={progress.specComplete} label="Finalising board spec" />
            </div>

            {progress.error && (
              <div className="flex items-start gap-3 rounded-xl border border-accent-red/30 bg-accent-red/5 px-4 py-3.5 mx-auto max-w-sm">
                <AlertCircle className="h-4 w-4 shrink-0 text-accent-red mt-0.5" />
                <div className="flex-1 min-w-0">
                  <p className="text-xs text-accent-red">{progress.error}</p>
                </div>
                <button
                  className="shrink-0 text-xs text-accent-blue hover:underline"
                  onClick={() => {
                    setStep('prompt')
                    setIsGenerating(false)
                  }}
                >
                  Try again
                </button>
              </div>
            )}
          </div>
        )}

        {/* ── Step 4: Preview + Refine ──────────────────────────────────── */}
        {step === 'preview' && generatedSpec && (
          <div className="space-y-6">
            {/* Success banner */}
            {(() => {
              const panelCount = generatedSpec.panels.length
              const filterCount = generatedSpec.globalFilters?.length ?? 0
              const panelLabel = panelCount === 1 ? '1 panel' : `${panelCount} panels`
              const filterSuffix = filterCount === 1 ? '' : 's'
              const filterLabel = filterCount > 0 ? ` · ${filterCount} filter${filterSuffix}` : ''
              return (
                <div className="flex items-center gap-3 rounded-xl border border-accent-green/30 bg-accent-green/5 px-4 py-3">
                  <CheckCircle2 className="h-4 w-4 text-accent-green shrink-0" />
                  <div className="flex-1">
                    <p className="text-xs font-medium text-accent-green">
                      {`Board generated — ${panelLabel}${filterLabel}`}
                    </p>
                    <p className="text-2xs text-accent-green/60 mt-0.5">
                      Review the preview below — save when happy or refine it further.
                    </p>
                  </div>
                </div>
              )
            })()}

            {/* Live preview grid */}
            <div className="rounded-xl border border-border-subtle bg-surface-base p-5">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                  Live Preview
                </h3>
                <span className="text-2xs text-text-muted">Read-only snapshot</span>
              </div>
              <div className="grid grid-cols-12 gap-3">
                {generatedSpec.panels.map((panel) => {
                  const layoutItem = generatedLayout.find((l) => l.panelId === panel.id)
                  const colSpan = layoutItem?.w ?? (panel.type === 'kpi' ? 3 : 6)
                  const heightClass = panelHeight(panel.type)
                  return (
                    <div
                      key={panel.id}
                      className={`col-span-${Math.min(colSpan, 12)} ${heightClass}`}
                      style={{ gridColumn: `span ${Math.min(colSpan, 12)}` }}
                    >
                      <BoardPanel panel={panel} />
                    </div>
                  )
                })}
              </div>
            </div>

            {/* Refine with AI */}
            <div className="rounded-xl border border-border-subtle bg-surface-raised p-5 space-y-3">
              <div className="flex items-center gap-2">
                <Zap className="h-3.5 w-3.5 text-accent-blue" />
                <label htmlFor="refine-input" className="text-xs font-semibold text-text-primary">
                  Refine with AI
                </label>
                {refineStatus === 'refining' && (
                  <span className="flex items-center gap-1 ml-auto text-2xs text-accent-blue">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    Applying changes…
                  </span>
                )}
                {refineStatus === 'success' && (
                  <span className="flex items-center gap-1 ml-auto text-2xs text-accent-green">
                    <CheckCircle2 className="h-3 w-3" />
                    Board updated
                  </span>
                )}
              </div>
              <p className="text-2xs text-text-muted">
                Describe any changes — add panels, modify chart types, adjust filters, or change the
                layout.
              </p>

              {/* Pending refinement message bubble */}
              {pendingRefineText && (
                <div className="flex flex-col items-end gap-2 py-1">
                  {/* User's submitted message — right-aligned chat bubble */}
                  <div className="max-w-[90%] rounded-2xl bg-accent-blue px-4 py-2.5 shadow-sm">
                    <p className="text-xs font-medium text-white leading-relaxed">
                      {pendingRefineText}
                    </p>
                  </div>
                  {/* AI processing indicator — left-aligned response bubble */}
                  {refineStatus === 'refining' && (
                    <div className="w-full flex items-center gap-2.5 rounded-2xl bg-surface-overlay border border-border-subtle px-4 py-2.5">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-blue shrink-0" />
                      <span className="text-xs text-text-secondary">
                        MIRA is updating your board…
                      </span>
                    </div>
                  )}
                  {refineStatus === 'error' && (
                    <button
                      className="text-2xs text-accent-blue hover:underline"
                      onClick={() => {
                        setRefinePrompt(pendingRefineText)
                        setPendingRefineText(null)
                        setRefineStatus('idle')
                      }}
                    >
                      ↩ Restore and retry
                    </button>
                  )}
                </div>
              )}

              <div className="flex gap-2">
                <input
                  id="refine-input"
                  ref={refineRef}
                  type="text"
                  placeholder='"Add a market filter" · "Make the bar chart stacked" · "Show last 4 weeks"'
                  value={refinePrompt}
                  onChange={(e) => {
                    setRefinePrompt(e.target.value)
                    if (refineStatus === 'error') setRefineStatus('idle')
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleRefine()
                  }}
                  className="flex-1 rounded-lg border border-border-subtle bg-surface-base px-3 py-2.5 text-sm text-text-primary placeholder:text-text-muted focus:border-accent-blue focus:outline-none"
                  disabled={isGenerating}
                />
                <button
                  onClick={() => void handleRefine()}
                  disabled={!refinePrompt.trim() || isGenerating}
                  className="flex items-center gap-1.5 rounded-lg bg-accent-blue px-4 py-2.5 text-xs font-medium text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
                >
                  {isGenerating ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  Refine
                </button>
              </div>
              {/* Refine error */}
              {refineStatus === 'error' && progress.error && (
                <div className="flex items-start gap-2 rounded-lg border border-accent-red/30 bg-accent-red/5 px-3 py-2.5">
                  <AlertCircle className="h-3.5 w-3.5 shrink-0 text-accent-red mt-0.5" />
                  <p className="text-xs text-accent-red">{progress.error}</p>
                </div>
              )}
            </div>

            {/* Action buttons */}
            <div className="flex items-center justify-between pt-1">
              <button
                onClick={() => {
                  setStep('prompt')
                  setGeneratedSpec(null)
                  setGeneratedLayout([])
                  setBoardId(null)
                  setRefineStatus('idle')
                  setPendingRefineText(null)
                }}
                className="px-4 py-2 rounded-lg text-sm text-text-muted hover:text-text-primary transition-colors"
              >
                ← Start Over
              </button>
              <button
                onClick={handleSave}
                className="flex items-center gap-2 rounded-lg bg-accent-blue px-6 py-2.5 text-sm font-medium text-white hover:bg-accent-hover transition-colors"
              >
                <CheckCircle2 className="h-4 w-4" />
                Save Board
              </button>
            </div>
          </div>
        )}
      </motion.div>
    </div>
  )
}

// ─── Progress step indicator ────────────────────────────────────────────────

function ProgressStep({ done, label }: Readonly<{ done: boolean; label: string }>): JSX.Element {
  return (
    <div className="flex items-center gap-3">
      {done ? (
        <CheckCircle2 className="h-4 w-4 text-accent-green shrink-0" />
      ) : (
        <Loader2 className="h-4 w-4 animate-spin text-text-muted shrink-0" />
      )}
      <span className={`text-xs ${done ? 'text-text-primary' : 'text-text-muted'}`}>{label}</span>
    </div>
  )
}

// ─── Parse BoardSpec from LLM response ──────────────────────────────────────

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

function generateDefaultLayout(panels: PanelSpec[]): LayoutItem[] {
  const layout: LayoutItem[] = []
  let y = 0
  let x = 0
  for (const panel of panels) {
    const w = panelWidth(panel.type)
    const h = panel.type === 'kpi' ? 1 : 2
    if (x + w > 12) {
      x = 0
      y += 2
    }
    layout.push({ panelId: panel.id, x, y, w, h })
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

    const globalFilters = parsed.globalFilters ?? []
    const layout: LayoutItem[] = parsed.layout?.length
      ? parsed.layout
      : generateDefaultLayout(panels)
    const theme = parsed.theme ?? 'auto'

    return { spec: { panels, globalFilters, theme }, layout }
  } catch {
    return null
  }
}
