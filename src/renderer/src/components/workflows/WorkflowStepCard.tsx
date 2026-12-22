import { clsx } from 'clsx'
import { useState, useRef, useEffect, useCallback } from 'react'
import {
  GripVertical,
  ChevronDown,
  ChevronRight,
  Trash2,
  GitBranch,
  Eye,
  Code2,
  History,
  MessageSquare,
  Zap,
  UserCheck,
  AlertTriangle,
  type LucideIcon,
} from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

import type { WorkflowStep, StepType } from '../../../../shared/skill-types'

interface WorkflowStepCardProps {
  step: WorkflowStep
  index: number
  totalSteps: number
  isExpanded: boolean
  onToggleExpand: () => void
  onUpdate: (updates: Partial<WorkflowStep>) => void
  onDelete: () => void
  onDragStart: (index: number) => void
  onDragOver: (index: number) => void
  onDrop: () => void
  /** E2.5: Last run output for this step, for context display */
  lastRunOutput?: string
  /** Called with true when local content diverges from saved (debounce started), false when debounce fires */
  onDirtyChange?: (dirty: boolean) => void
}

const OUTPUT_FORMATS = ['text', 'markdown', 'json', 'code', 'table'] as const

const STEP_COLORS = [
  '#0c90f5',
  '#8b5cf6',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#3b82f6',
  '#ec4899',
  '#14b8a6',
  '#f97316',
  '#a855f7',
]

const TEMPLATE_VARS = [
  { label: '{{input}}', hint: "User's original message" },
  { label: '{{prev_output}}', hint: 'Previous step output' },
  { label: '{{document}}', hint: 'Attached document content' },
]

const STEP_TYPES: { value: StepType; label: string; icon: LucideIcon; description: string }[] = [
  {
    value: 'prompt',
    label: 'Prompt',
    icon: MessageSquare,
    description: 'Send a prompt to the AI and collect its response',
  },
  {
    value: 'condition',
    label: 'Condition',
    icon: GitBranch,
    description: 'Evaluate a YES/NO condition and route on result',
  },
  {
    value: 'transform',
    label: 'Transform',
    icon: Zap,
    description: 'Reshape, extract, or reformat the previous output',
  },
  {
    value: 'human_review',
    label: 'Human Review',
    icon: UserCheck,
    description: 'Pause for a human to review, approve, or reject before continuing',
  },
]

const STEP_TYPE_COLORS: Record<StepType, string> = {
  prompt: '#0c90f5',
  condition: '#f59e0b',
  transform: '#10b981',
  human_review: '#8b5cf6',
}

// Approximate token count (4 chars ≈ 1 token)
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

export function WorkflowStepCard({
  step,
  index,
  totalSteps,
  isExpanded,
  onToggleExpand,
  onUpdate,
  onDelete,
  onDragStart,
  onDragOver,
  onDrop,
  lastRunOutput,
  onDirtyChange,
}: WorkflowStepCardProps): JSX.Element {
  const [isDragOver, setIsDragOver] = useState(false)
  const [previewMode, setPreviewMode] = useState(() => !!step.promptTemplate?.trim())
  const [showLastRun, setShowLastRun] = useState(false)
  // Local prompt template state for debounced saves
  const [localPrompt, setLocalPrompt] = useState(step.promptTemplate)
  // E3.2: autocomplete state
  const [autocomplete, setAutocomplete] = useState<{
    visible: boolean
    query: string
    index: number
  }>({ visible: false, query: '', index: 0 })
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const stepType: StepType = step.stepType ?? 'prompt'
  const color = STEP_COLORS[index % STEP_COLORS.length]
  const typeColor = STEP_TYPE_COLORS[stepType] ?? '#6b7280'
  const stepTypeMeta = STEP_TYPES.find((t) => t.value === stepType) ?? STEP_TYPES[0]

  // Sync local prompt if prop changes externally (e.g. version restore)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLocalPrompt(step.promptTemplate)
  }, [step.promptTemplate])

  // Auto-resize textarea
  useEffect(() => {
    const ta = textareaRef.current
    if (!ta || !isExpanded) return
    ta.style.height = 'auto'
    ta.style.height = `${Math.min(ta.scrollHeight, 300)}px`
  }, [localPrompt, isExpanded])

  // Debounced save — fires 600ms after the user stops typing (B2 fix)
  const handlePromptChange = useCallback(
    (value: string) => {
      setLocalPrompt(value)
      onDirtyChange?.(true)
      if (debounceRef.current) clearTimeout(debounceRef.current)
      debounceRef.current = setTimeout(() => {
        onDirtyChange?.(false)
        onUpdate({ promptTemplate: value })
      }, 600)
      // E3.2: Detect {{ to show autocomplete
      const ta = textareaRef.current
      if (ta) {
        const cursorPos = ta.selectionStart ?? value.length
        const textBeforeCursor = value.slice(0, cursorPos)
        const match = textBeforeCursor.match(/\{\{([^}]*)$/)
        if (match) {
          setAutocomplete({ visible: true, query: match[1], index: 0 })
        } else {
          setAutocomplete((prev) => ({ ...prev, visible: false }))
        }
      }
    },
    [onUpdate, onDirtyChange]
  )

  // E3.2: Accept an autocomplete suggestion
  const acceptAutocomplete = useCallback(
    (label: string): void => {
      const ta = textareaRef.current
      if (!ta) return
      const cursorPos = ta.selectionStart ?? localPrompt.length
      const textBeforeCursor = localPrompt.slice(0, cursorPos)
      // Replace the partial {{ match with the full variable
      const replaced = textBeforeCursor.replace(/\{\{[^}]*$/, label)
      const newValue = replaced + localPrompt.slice(cursorPos)
      handlePromptChange(newValue)
      setAutocomplete((prev) => ({ ...prev, visible: false }))
      requestAnimationFrame(() => {
        ta.focus()
        ta.setSelectionRange(replaced.length, replaced.length)
      })
    },
    [localPrompt, handlePromptChange]
  ) // eslint-disable-line react-hooks/exhaustive-deps

  // E1.1: Insert variable at cursor position
  const insertVar = (variable: string): void => {
    const ta = textareaRef.current
    if (!ta) {
      handlePromptChange(localPrompt + variable)
      return
    }
    const start = ta.selectionStart ?? localPrompt.length
    const end = ta.selectionEnd ?? localPrompt.length
    const newValue = localPrompt.slice(0, start) + variable + localPrompt.slice(end)
    handlePromptChange(newValue)
    // Restore cursor after the inserted variable
    requestAnimationFrame(() => {
      ta.focus()
      ta.setSelectionRange(start + variable.length, start + variable.length)
    })
  }

  // Warn if {{prev_output}} used on step 0 (E1.4)
  const prevOutputOnFirstStep = index === 0 && localPrompt.includes('{{prev_output}}')

  // Step-type aware placeholder (E1.3)
  const promptPlaceholder =
    stepType === 'condition'
      ? 'Given this output:\n{{prev_output}}\n\nAnswer with only YES or NO: Is it complete?'
      : stepType === 'transform'
        ? 'Extract only the JSON from:\n{{prev_output}}'
        : index === 0
          ? "Enter your prompt. Use {{input}} for the user's message.\nThis is the first step — {{prev_output}} is not available here."
          : "Enter your prompt. Use {{input}} for the user's message, {{prev_output}} for previous step's result."

  const tokenCount = estimateTokens(localPrompt)

  return (
    <div
      draggable
      onDragStart={() => onDragStart(index)}
      onDragOver={(e) => {
        e.preventDefault()
        setIsDragOver(true)
        onDragOver(index)
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={() => {
        setIsDragOver(false)
        onDrop()
      }}
      className={clsx(
        'rounded-xl border transition-all overflow-hidden group',
        isDragOver
          ? 'border-accent-blue bg-accent-blue/5 scale-[1.005]'
          : 'border-border-subtle bg-surface-raised hover:border-border-default'
      )}
    >
      {/* Color accent bar — uses step type color */}
      <div className="h-0.5" style={{ backgroundColor: typeColor }} />

      {/* Card header */}
      <div
        className="flex items-center gap-2 px-3 py-2.5 cursor-pointer select-none"
        onClick={onToggleExpand}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => e.key === 'Enter' && onToggleExpand()}
      >
        {/* Drag handle */}
        <div
          className="text-text-muted hover:text-text-secondary cursor-grab active:cursor-grabbing shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          <GripVertical size={13} />
        </div>

        {/* Step number badge */}
        <div
          className="w-6 h-6 rounded-lg flex items-center justify-center text-2xs font-bold text-white shrink-0"
          style={{ backgroundColor: color }}
        >
          {index + 1}
        </div>

        {/* Step name (editable inline) */}
        <input
          value={step.name}
          onChange={(e) => onUpdate({ name: e.target.value })}
          onClick={(e) => e.stopPropagation()}
          placeholder="Step name"
          className="flex-1 min-w-0 bg-transparent text-xs font-semibold text-text-primary focus:outline-none placeholder:text-text-muted"
        />

        {/* Step type badge */}
        <span
          className="inline-flex items-center gap-1 text-2xs font-medium px-1.5 py-0.5 rounded-full shrink-0"
          style={{ backgroundColor: `${typeColor}20`, color: typeColor }}
        >
          <stepTypeMeta.icon size={11} />
          {stepTypeMeta.label}
        </span>

        {/* Actions */}
        <div className="flex items-center gap-0.5 shrink-0">
          {isExpanded ? (
            <ChevronDown size={12} className="text-text-muted" />
          ) : (
            <ChevronRight size={12} className="text-text-muted" />
          )}
          <button
            onClick={(e) => {
              e.stopPropagation()
              onDelete()
            }}
            className="w-6 h-6 flex items-center justify-center rounded-md text-text-muted hover:text-accent-red hover:bg-surface-overlay transition-colors opacity-0 group-hover:opacity-100"
          >
            <Trash2 size={11} />
          </button>
        </div>
      </div>

      {/* Expanded body */}
      {isExpanded && (
        <div className="border-t border-border-subtle px-4 pb-4 pt-3 space-y-3 bg-surface-base/50">
          {/* Step type selector */}
          <div>
            <p className="text-2xs font-semibold text-text-muted uppercase tracking-wider mb-1.5">
              Step Type
            </p>
            <div className="flex gap-1.5">
              {STEP_TYPES.filter((t) => t.value !== 'condition' || stepType === 'condition').map(
                (t) => (
                  <button
                    key={t.value}
                    onClick={() => onUpdate({ stepType: t.value })}
                    title={t.description}
                    className={clsx(
                      'flex items-center gap-1 text-2xs font-medium px-2.5 py-1 rounded-lg border transition-all',
                      stepType === t.value
                        ? 'text-white border-transparent'
                        : 'text-text-muted border-border-subtle hover:text-text-secondary hover:border-border-default bg-transparent'
                    )}
                    style={
                      stepType === t.value
                        ? { backgroundColor: STEP_TYPE_COLORS[t.value] }
                        : undefined
                    }
                  >
                    <t.icon size={12} />
                    {t.label}
                  </button>
                )
              )}
            </div>
            <p className="text-2xs text-text-muted mt-1">{stepTypeMeta.description}</p>
          </div>

          {/* Description */}
          <div>
            <label
              htmlFor={`step-desc-${step.id}`}
              className="block text-2xs font-semibold text-text-muted uppercase tracking-wider mb-1"
            >
              Description
            </label>
            <input
              id={`step-desc-${step.id}`}
              value={step.description}
              onChange={(e) => onUpdate({ description: e.target.value })}
              placeholder="What does this step do? (optional)"
              className="w-full px-3 py-1.5 text-xs bg-surface-raised border border-border-subtle rounded-lg focus:outline-none focus:ring-1 focus:ring-accent-blue text-text-primary placeholder:text-text-muted"
            />
          </div>

          {/* Condition expression — only for condition steps */}
          {stepType === 'condition' && (
            <div className="bg-accent-orange/5 border border-accent-orange/20 rounded-xl px-3 py-3 space-y-2">
              <div className="flex items-center gap-1.5">
                <GitBranch size={11} className="text-accent-orange" />
                <p className="text-2xs font-semibold text-accent-orange uppercase tracking-wider">
                  Condition to Evaluate
                </p>
              </div>
              <input
                value={step.conditionExpr ?? ''}
                onChange={(e) => onUpdate({ conditionExpr: e.target.value })}
                placeholder="e.g. Is the output complete and detailed enough?"
                className="w-full px-3 py-1.5 text-xs bg-surface-raised border border-accent-orange/30 rounded-lg focus:outline-none focus:ring-1 focus:ring-accent-orange text-text-primary placeholder:text-text-muted"
              />
              <p className="text-2xs text-text-muted">
                Coming soon: conditional branching is not active yet. This step currently runs like
                a normal prompt step and the workflow always continues to the next step.
              </p>
            </div>
          )}

          {/* Prompt template */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label
                htmlFor={`step-prompt-${step.id}`}
                className="text-2xs font-semibold text-text-muted uppercase tracking-wider"
              >
                {stepType === 'condition'
                  ? 'Evaluation Prompt'
                  : stepType === 'transform'
                    ? 'Transform Prompt'
                    : 'Prompt Template'}
              </label>
              {/* Write / Preview toggle (E2.3) */}
              <div className="flex items-center gap-0.5 bg-surface-overlay rounded-lg p-0.5">
                <button
                  onClick={() => setPreviewMode(false)}
                  className={clsx(
                    'flex items-center gap-1 text-2xs px-2 py-0.5 rounded-md transition-colors',
                    !previewMode
                      ? 'bg-surface-raised text-text-primary shadow-sm'
                      : 'text-text-muted hover:text-text-secondary'
                  )}
                >
                  <Code2 size={9} /> Write
                </button>
                <button
                  onClick={() => setPreviewMode(true)}
                  className={clsx(
                    'flex items-center gap-1 text-2xs px-2 py-0.5 rounded-md transition-colors',
                    previewMode
                      ? 'bg-surface-raised text-text-primary shadow-sm'
                      : 'text-text-muted hover:text-text-secondary'
                  )}
                >
                  <Eye size={9} /> Preview
                </button>
              </div>
            </div>

            {/* Variable insert chips */}
            {!previewMode && (
              <div className="flex flex-wrap items-center gap-1 mb-1.5">
                <span className="text-2xs text-text-muted">Insert:</span>
                {TEMPLATE_VARS.map(({ label, hint }) => (
                  <button
                    key={label}
                    onClick={() => insertVar(label)}
                    title={hint}
                    className="text-2xs font-mono px-1.5 py-0.5 rounded-md bg-surface-overlay text-accent-blue hover:bg-accent-blue/10 border border-accent-blue/20 transition-colors"
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            {/* E1.4: warn {{prev_output}} on step 0 */}
            {prevOutputOnFirstStep && !previewMode && (
              <div className="flex items-center gap-1.5 mb-1.5 px-2 py-1 rounded-lg bg-accent-orange/8 border border-accent-orange/25 text-2xs text-accent-orange">
                <AlertTriangle size={12} className="shrink-0" />
                <code className="font-mono">{'{{prev_output}}'}</code> is always empty on the first
                step
              </div>
            )}

            {previewMode ? (
              <div className="min-h-[100px] px-3 py-2.5 text-xs bg-surface-raised border border-border-subtle rounded-lg text-text-primary prose prose-xs dark:prose-invert max-w-none leading-relaxed overflow-auto">
                {localPrompt ? (
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>
                    {localPrompt.replace(/\{\{(\w+)\}\}/g, '`{{$1}}`')}
                  </ReactMarkdown>
                ) : (
                  <span className="text-text-muted italic">Nothing to preview</span>
                )}
              </div>
            ) : (
              <div className="relative">
                <textarea
                  id={`step-prompt-${step.id}`}
                  ref={textareaRef}
                  value={localPrompt}
                  onChange={(e) => handlePromptChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (!autocomplete.visible) return
                    const filteredVars = TEMPLATE_VARS.filter((v) =>
                      v.label.toLowerCase().includes(autocomplete.query.toLowerCase())
                    )
                    if (e.key === 'ArrowDown') {
                      e.preventDefault()
                      setAutocomplete((prev) => ({
                        ...prev,
                        index: Math.min(prev.index + 1, filteredVars.length - 1),
                      }))
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault()
                      setAutocomplete((prev) => ({
                        ...prev,
                        index: Math.max(prev.index - 1, 0),
                      }))
                    } else if (e.key === 'Enter' || e.key === 'Tab') {
                      const selected = filteredVars[autocomplete.index]
                      if (selected) {
                        e.preventDefault()
                        acceptAutocomplete(selected.label)
                      }
                    } else if (e.key === 'Escape') {
                      e.preventDefault()
                      setAutocomplete({ visible: false, query: '', index: 0 })
                    }
                  }}
                  onBlur={() => {
                    // Delay so onMouseDown on dropdown can fire first
                    setTimeout(() => setAutocomplete({ visible: false, query: '', index: 0 }), 150)
                  }}
                  placeholder={promptPlaceholder}
                  rows={5}
                  style={{
                    resize: 'none',
                    overflowY: 'auto',
                    minHeight: '100px',
                    maxHeight: '300px',
                  }}
                  className="w-full px-3 py-2 text-xs bg-surface-raised border border-border-subtle rounded-lg focus:outline-none focus:ring-1 focus:ring-accent-blue text-text-primary placeholder:text-text-muted font-mono leading-relaxed"
                />
                {/* E3.2: Autocomplete dropdown */}
                {autocomplete.visible &&
                  (() => {
                    const filteredVars = TEMPLATE_VARS.filter((v) =>
                      v.label.toLowerCase().includes(autocomplete.query.toLowerCase())
                    )
                    return filteredVars.length > 0 ? (
                      <div className="absolute z-20 left-0 right-0 mt-0.5 bg-surface-raised border border-border-subtle rounded-lg shadow-xl overflow-hidden">
                        {filteredVars.map((v, i) => (
                          <button
                            key={v.label}
                            onMouseDown={(e) => {
                              e.preventDefault()
                              acceptAutocomplete(v.label)
                            }}
                            className={clsx(
                              'w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors',
                              i === autocomplete.index
                                ? 'bg-accent-blue/10 text-accent-blue'
                                : 'text-text-primary hover:bg-surface-overlay'
                            )}
                          >
                            <span className="font-mono">{v.label}</span>
                            <span className="text-text-muted text-2xs">{v.hint}</span>
                          </button>
                        ))}
                      </div>
                    ) : null
                  })()}
              </div>
            )}

            {/* Char + token count */}
            <div className="flex justify-end gap-2 mt-1 text-2xs text-text-muted tabular-nums">
              <span>{localPrompt.length} chars</span>
              <span>~{tokenCount} tokens</span>
            </div>

            {/* E2.5: Last-run output panel */}
            {lastRunOutput && (
              <div className="mt-1.5">
                <button
                  onClick={() => setShowLastRun((v) => !v)}
                  className="flex items-center gap-1 text-2xs text-text-muted hover:text-text-secondary transition-colors"
                >
                  <History size={9} />
                  {showLastRun ? 'Hide last run output' : 'Show last run output'}
                </button>
                {showLastRun && (
                  <pre className="mt-1 text-2xs font-mono bg-surface-sunken border border-border-subtle rounded p-1.5 max-h-32 overflow-y-auto whitespace-pre-wrap text-text-muted">
                    {lastRunOutput}
                  </pre>
                )}
              </div>
            )}
          </div>

          {/* Behavior row */}
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label
                htmlFor={`step-format-${step.id}`}
                className="block text-2xs font-semibold text-text-muted uppercase tracking-wider mb-1"
              >
                Output Format
              </label>
              <select
                id={`step-format-${step.id}`}
                value={step.outputFormat}
                onChange={(e) =>
                  onUpdate({ outputFormat: e.target.value as (typeof OUTPUT_FORMATS)[number] })
                }
                className="w-full px-2 py-1.5 text-xs bg-surface-raised border border-border-subtle rounded-lg focus:outline-none focus:ring-1 focus:ring-accent-blue text-text-primary"
              >
                {OUTPUT_FORMATS.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </div>
            <div className="col-span-2 flex items-end">
              <p className="text-2xs text-text-muted leading-snug pb-1.5">
                <span className="font-semibold text-text-secondary">Coming soon:</span> On Success /
                On Failure routing. Steps currently always run in order — add a Human Review step to
                pause for approval.
              </p>
            </div>
          </div>

          {/* Flow hint */}
          {index < totalSteps - 1 && (
            <p className="text-2xs text-text-muted pt-1 opacity-70">↓ Continues to the next step</p>
          )}
        </div>
      )}
    </div>
  )
}
