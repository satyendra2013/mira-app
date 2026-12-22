import { useState, useCallback, memo, useEffect, useRef, Suspense, lazy } from 'react'
import { createPortal } from 'react-dom'
const FileRenderer = lazy(() => import('./FileRenderer').then((m) => ({ default: m.FileRenderer })))
import Plotly from 'plotly.js-dist-min'
import { motion, AnimatePresence } from 'framer-motion'
import ReactMarkdown from 'react-markdown'
import { Prism as SyntaxHighlighter } from 'react-syntax-highlighter'
import { miraSyntaxTheme } from '../lib/syntax-theme'
import { getPlotTheme } from '../lib/plot-theme'
import remarkGfm from 'remark-gfm'
import {
  Copy,
  Check,
  ChevronDown,
  ChevronRight,
  Zap,
  UserCheck,
  PenLine,
  AlertCircle,
  Info,
  GitBranch,
  CheckCircle2,
  Square,
  Wrench,
  Users,
  Layers,
  GitMerge,
  Maximize2,
  X,
  Download,
  Cpu,
  Brain,
  MemoryStick,
  Clock,
  RefreshCw,
  Loader2,
  Circle,
  XCircle,
} from 'lucide-react'
import type { Message, IterationUpdate, NaeQuerySummary } from '@shared/types'
import type { NaeStep, NaeSubToolEvent, NaeQueryState } from '../store/nativeAgentStore'
import { useChatStore } from '../store/chatStore'

interface MessageBubbleProps {
  message: Message
  iterations?: IterationUpdate[]
  isLast?: boolean
  /** Prior workflow step messages — only passed to the final step's bubble */
  priorWorkflowSteps?: Message[]
  /** True when this is a completed intermediate step while the workflow is still running */
  isWorkflowPending?: boolean
  /** Called when the user asks to regenerate an NAE assistant response. */
  onRegenerate?: (message: Message) => void
}

export const MessageBubble = memo(function MessageBubble({
  message,
  iterations = [],
  isLast,
  priorWorkflowSteps,
  isWorkflowPending = false,
  onRegenerate,
}: MessageBubbleProps) {
  const isUser = message.role === 'user'
  const isSystem = message.role === 'system'
  const isAssistant = message.role === 'assistant'
  const meta = message.metadata

  if (isSystem) {
    if (meta?.workflowHumanReview) return <HumanReviewNote content={message.content} />
    return <SystemNote content={message.content} />
  }

  const isWorkflowStep = meta?.workflowStepOrder !== undefined
  const isFinalStep = meta?.isWorkflowFinalStep === true
  const stepOrder = meta?.workflowStepOrder ?? 0
  const stepName = meta?.workflowStepName
  const totalSteps = meta?.workflowTotalSteps

  return (
    <div className="mx-auto w-full max-w-[760px] px-6 py-3 group">
      <div
        className={`flex flex-col gap-2 min-w-0 ${isUser ? 'items-end ml-auto max-w-[85%]' : 'items-start w-full'}`}
      >
        {/* Workflow step label (shown during execution for non-final steps) */}
        {isAssistant && isWorkflowStep && !isFinalStep && (
          <div className="flex items-center gap-1.5">
            <GitBranch size={12} className="text-accent-green" />
            <span className="text-xs font-medium text-accent-green">
              Step {stepOrder + 1}
              {stepName ? `: ${stepName}` : ''}
            </span>
            {isWorkflowPending && (
              <span className="flex items-center gap-0.5 text-xs text-text-muted">
                <CheckCircle2 size={11} className="text-accent-green" />
                done
              </span>
            )}
          </div>
        )}

        {/* Final step badge */}
        {isAssistant && isFinalStep && (
          <div className="flex items-center gap-1.5">
            <CheckCircle2 size={12} className="text-accent-green" />
            <span className="text-xs font-medium text-accent-green">Final result</span>
            {totalSteps && totalSteps > 1 && (
              <span className="text-xs text-text-muted">· {totalSteps} steps</span>
            )}
          </div>
        )}

        {/* Thinking panel — RLM reasoning steps (permanent, collapsible) */}
        {isAssistant && iterations.length > 0 && <ThinkingPanel iterations={iterations} />}

        {/* NAE unified reasoning panel — state, plan, tool calls, steps (permanent, collapsed by default) */}
        {isAssistant && meta?.naeQuerySummary && (
          <NaeActivityPanel query={meta.naeQuerySummary} isStreaming={false} />
        )}

        {/* Bubble */}
        <div
          className={`relative min-w-0 text-md leading-relaxed text-text-primary ${
            isUser
              ? 'rounded-2xl px-4 py-2.5 bg-surface-overlay'
              : isFinalStep
                ? 'w-full rounded-xl px-4 py-3 border border-accent-green/25'
                : 'w-full'
          }`}
        >
          {isUser ? (
            <p className="whitespace-pre-wrap break-words">{message.content}</p>
          ) : (
            <MarkdownContent content={message.content} />
          )}

          {/* Workflow steps drilldown — only inside the final step's bubble */}
          {isFinalStep && priorWorkflowSteps && priorWorkflowSteps.length > 0 && (
            <WorkflowStepsDrilldown steps={priorWorkflowSteps} />
          )}
        </div>

        {/* Plots attached to this message (execute_python output) */}
        {isAssistant && (meta?.naePlots?.length ?? 0) + (meta?.rlmPlots?.length ?? 0) > 0 && (
          <PlotDisplay
            sessionId={message.sessionId}
            plots={[...(meta?.naePlots ?? []), ...(meta?.rlmPlots ?? [])]}
          />
        )}

        {/* Documents generated by NAE.
             Only show files belonging to THIS message — intermediate workflow step
             files are shown exclusively inside each step's drilldown card. */}
        {isAssistant && meta?.engine === 'nae' && (meta?.naeFiles?.length ?? 0) > 0 && (
          <Suspense fallback={null}>
            <FileRenderer files={meta.naeFiles!} />
          </Suspense>
        )}

        {/* Citation verification badge */}
        {isAssistant && meta?.citationVerification && (
          <CitationVerificationBadge verification={meta.citationVerification} />
        )}

        {/* Meta: timestamp + usage */}
        <div
          className={`flex items-center gap-2 h-6 text-xs text-text-muted transition-opacity duration-fast ${
            isLast ? '' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
          }`}
        >
          <span className="tabular-nums">
            {new Date(message.createdAt).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit',
            })}
          </span>
          {message.metadata?.usage && (
            <>
              <span>·</span>
              <span className="tabular-nums">
                {message.metadata.usage.totalTokens.toLocaleString()} tokens
              </span>
            </>
          )}
          <CopyButton text={message.content} />
          {isAssistant && isLast && message.metadata?.engine === 'nae' && onRegenerate && (
            <button
              onClick={() => onRegenerate(message)}
              className="flex items-center gap-1 h-6 px-1.5 rounded-md text-xs text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors"
              title="Regenerate response"
            >
              <RefreshCw size={12} />
              <span>Regenerate</span>
            </button>
          )}
        </div>
      </div>
    </div>
  )
})

// ── Workflow steps drilldown ──────────────────────────────────────────────
// Rendered inside the final step's bubble so users can audit each prior step.

interface WorkflowStepsDrilldownProps {
  steps: Message[]
}

function WorkflowStepsDrilldown({ steps }: WorkflowStepsDrilldownProps) {
  const [open, setOpen] = useState(false)

  return (
    <div className="mt-4 pt-3 border-t border-border-subtle/60">
      <button
        onClick={() => setOpen((p) => !p)}
        className="flex items-center gap-1.5 text-2xs text-text-muted hover:text-accent-green transition-colors"
      >
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        <GitBranch size={11} className="text-accent-green/80" />
        <span>
          {open ? 'Hide' : 'View'} {steps.length} workflow step{steps.length !== 1 ? 's' : ''}
        </span>
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="wf-steps"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <div className="mt-3 space-y-2">
              {steps.map((step, index) => (
                <WorkflowStepCard key={step.id} step={step} stepIndex={index} allSteps={steps} />
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

// Step-type badge config
const STEP_TYPE_CONFIG: Record<
  string,
  { label: string; color: string; bg: string; border: string }
> = {
  prompt: {
    label: 'Analysis',
    color: 'text-accent-green',
    bg: 'bg-accent-green/10',
    border: 'border-accent-green/20',
  },
  condition: {
    label: 'Condition',
    color: 'text-accent-orange',
    bg: 'bg-accent-orange/10',
    border: 'border-accent-orange/20',
  },
  transform: {
    label: 'Transform',
    color: 'text-accent-purple',
    bg: 'bg-accent-purple/10',
    border: 'border-accent-purple/20',
  },
  human_review: {
    label: 'Human Review',
    color: 'text-accent-purple',
    bg: 'bg-accent-purple/10',
    border: 'border-accent-purple/20',
  },
}

interface WorkflowStepCardProps {
  step: Message
  stepIndex: number
  allSteps: Message[]
}

function WorkflowStepCard({ step, stepIndex, allSteps }: WorkflowStepCardProps) {
  const [open, setOpen] = useState(false)
  const [showChainInput, setShowChainInput] = useState(false)
  const [copied, setCopied] = useState(false)
  const stepOrder = step.metadata?.workflowStepOrder ?? 0
  const stepName = step.metadata?.workflowStepName
  const stepType = step.metadata?.workflowStepType ?? 'prompt'
  const iterations: IterationUpdate[] = step.metadata?.iterations ?? []
  const typeConfig = STEP_TYPE_CONFIG[stepType] ?? STEP_TYPE_CONFIG.prompt

  // Reconstruct what was passed as {{prev_output}} to this step
  const chainInput =
    stepIndex > 0
      ? allSteps
          .slice(0, stepIndex)
          .map(
            (s) =>
              `### Step ${(s.metadata?.workflowStepOrder ?? 0) + 1}: ${
                s.metadata?.workflowStepName ?? ''
              }\n\n${s.content}`
          )
          .join('\n\n---\n\n')
      : null

  const handleCopyStep = (e: React.MouseEvent): void => {
    e.stopPropagation()
    navigator.clipboard.writeText(step.content)
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  return (
    <div className={`rounded-xl border ${typeConfig.border} overflow-hidden`}>
      {/* Header — div instead of button so we can nest the copy button inside */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => setOpen((p) => !p)}
        onKeyDown={(e) => e.key === 'Enter' && setOpen((p) => !p)}
        className={`group w-full flex items-center gap-2 px-3 py-2 cursor-pointer transition-colors hover:bg-surface-overlay/40 ${
          open ? 'bg-surface-overlay/20' : ''
        }`}
      >
        {open ? (
          <ChevronDown size={11} className="shrink-0 text-text-muted" />
        ) : (
          <ChevronRight size={11} className="shrink-0 text-text-muted" />
        )}
        <span className={`text-2xs font-semibold font-mono shrink-0 ${typeConfig.color}`}>
          Step {stepOrder + 1}
        </span>
        {stepName && (
          <span className="text-2xs text-text-secondary truncate flex-1">{stepName}</span>
        )}
        <span
          className={`text-2xs px-1.5 py-0.5 rounded-full shrink-0 ${typeConfig.bg} ${typeConfig.color} font-medium`}
        >
          {typeConfig.label}
        </span>
        {step.metadata?.usage && (
          <span className="text-2xs text-text-muted shrink-0">
            {step.metadata.usage.totalTokens.toLocaleString()} tokens
          </span>
        )}
        <button
          onClick={handleCopyStep}
          title="Copy step output"
          className="opacity-0 group-hover:opacity-100 transition-opacity shrink-0 text-text-muted hover:text-text-secondary p-0.5"
        >
          {copied ? <Check size={10} className="text-accent-green" /> : <Copy size={10} />}
        </button>
      </div>

      {/* Expanded body */}
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key={`step-body-${stepOrder}`}
            initial={{ height: 0 }}
            animate={{ height: 'auto' }}
            exit={{ height: 0 }}
            transition={{ duration: 0.15 }}
            className="overflow-hidden"
          >
            <div className={`border-t ${typeConfig.border} divide-y divide-border-subtle/30`}>
              {/* Reasoning steps — full interactive ThinkingPanel */}
              {iterations.length > 0 && (
                <div className="px-3 py-2.5">
                  <ThinkingPanel iterations={iterations} />
                </div>
              )}

              {/* Chain input — what was fed to this step as {{prev_output}} */}
              {chainInput && (
                <div className="px-3 py-2">
                  <button
                    onClick={() => setShowChainInput((p) => !p)}
                    className="flex items-center gap-1.5 text-2xs text-text-muted hover:text-accent-orange  transition-colors"
                  >
                    {showChainInput ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
                    <span className="text-accent-orange/80  font-medium">↳ Chain input</span>
                    <span className="text-text-muted">
                      · {stepIndex} prior step{stepIndex !== 1 ? 's' : ''} passed as context
                    </span>
                  </button>
                  <AnimatePresence initial={false}>
                    {showChainInput && (
                      <motion.div
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.15 }}
                        className="overflow-hidden"
                      >
                        <div className="mt-2 max-h-52 overflow-y-auto rounded-lg border border-accent-orange/20  bg-accent-orange/10  px-3 py-2 text-xs">
                          <MarkdownContent content={chainInput} />
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              )}

              {/* Full step output — rendered markdown, scrollable, no truncation */}
              <div className="px-3 py-2.5">
                <div className="text-2xs text-text-muted mb-2 font-medium uppercase tracking-wider">
                  Output
                </div>
                <div className="max-h-[28rem] overflow-y-auto pr-1">
                  <MarkdownContent content={step.content} />
                </div>
              </div>

              {/* Charts produced during this workflow step */}
              {(step.metadata?.rlmPlots?.length ?? 0) + (step.metadata?.naePlots?.length ?? 0) >
                0 && (
                <div className="px-3 py-2.5">
                  <PlotDisplay
                    plots={[...(step.metadata?.naePlots ?? []), ...(step.metadata?.rlmPlots ?? [])]}
                  />
                </div>
              )}

              {/* Documents / artifacts generated during this workflow step */}
              {(step.metadata?.naeFiles?.length ?? 0) > 0 && (
                <div className="px-3 py-2.5">
                  <Suspense fallback={null}>
                    <FileRenderer files={step.metadata?.naeFiles ?? []} />
                  </Suspense>
                </div>
              )}

              {/* Citation verification for this workflow step */}
              {step.metadata?.citationVerification && (
                <div className="px-3 py-2">
                  <CitationVerificationBadge verification={step.metadata.citationVerification} />
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

// ── Thinking / iteration panel ─────────────────────────────────────────────

interface ThinkingPanelProps {
  iterations: IterationUpdate[]
}

function ThinkingPanel({ iterations }: ThinkingPanelProps) {
  const [open, setOpen] = useState(false)

  return (
    <div className="w-full max-w-full">
      <button
        onClick={() => setOpen((p) => !p)}
        aria-expanded={open}
        className="flex items-center gap-1.5 h-7 -ml-1.5 px-1.5 rounded-md text-sm text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors"
      >
        <Zap size={13} strokeWidth={1.75} />
        <span>
          {iterations.length} reasoning step{iterations.length !== 1 ? 's' : ''}
        </span>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="thinking"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <div className="ml-1 mt-1 pl-4 border-l border-border-default space-y-3 mb-2">
              {iterations.map((iter, i) => (
                <div key={i} className="text-xs text-text-muted space-y-1.5">
                  <div className="flex items-start gap-2">
                    <span className="text-text-muted font-mono tabular-nums shrink-0">
                      {i + 1}.
                    </span>
                    {iter.responsePreview ? (
                      <span className="whitespace-pre-wrap break-words text-text-secondary">
                        {iter.responsePreview.trim()}
                      </span>
                    ) : null}
                  </div>
                  {iter.codeBlocks.length > 0 &&
                    iter.codeBlocks.map((cb, ci) => (
                      <div key={ci} className="ml-5">
                        <pre className="whitespace-pre-wrap break-words font-mono text-text-primary bg-surface-sunken border border-border-subtle rounded-md px-2.5 py-1.5">
                          {cb.trim()}
                        </pre>
                        {iter.outputs[ci] && (
                          <div className="mt-1 text-accent-green font-mono whitespace-pre-wrap">
                            → {iter.outputs[ci].trim()}
                          </div>
                        )}
                      </div>
                    ))}
                  {iter.codeBlocks.length === 0 &&
                    iter.outputs.length > 0 &&
                    iter.outputs.map((out, oi) => (
                      <div
                        key={oi}
                        className="ml-5 text-accent-green font-mono whitespace-pre-wrap"
                      >
                        → {out.trim()}
                      </div>
                    ))}
                  {!iter.responsePreview &&
                    iter.codeBlocks.length === 0 &&
                    iter.outputs.length === 0 && (
                      <span className="ml-5 text-text-muted font-mono">(no output)</span>
                    )}
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

// ── Citation Verification Badge ────────────────────────────────────────────

interface CitationVerificationProps {
  verification: NonNullable<import('@shared/types').MessageMetadata['citationVerification']>
}

function CitationVerificationBadge({ verification }: CitationVerificationProps) {
  const [expanded, setExpanded] = useState(false)
  const { totalCitations, verified, unverified, verificationRate, details } = verification

  if (totalCitations === 0) return null

  const allVerified = unverified === 0
  const ratePercent = Math.round(verificationRate * 100)

  return (
    <div className="mt-1.5">
      <button
        onClick={() => setExpanded(!expanded)}
        className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-2xs font-medium border transition-colors ${
          allVerified
            ? 'bg-accent-green/10  border-accent-green/20  text-accent-green'
            : 'bg-accent-orange/10  border-accent-orange/20  text-accent-orange'
        }`}
      >
        {allVerified ? <CheckCircle2 size={11} /> : <AlertCircle size={11} />}
        <span>
          {verified}/{totalCitations} citations verified ({ratePercent}%)
        </span>
        <ChevronDown size={10} className={`transition-transform ${expanded ? 'rotate-180' : ''}`} />
      </button>

      {expanded && (
        <div className="mt-1.5 rounded-lg border border-border-subtle dark:border-border-default bg-surface-overlay dark:bg-surface-overlay/50 overflow-hidden">
          {details.map((d, i) => (
            <div
              key={i}
              className={`flex items-start gap-2 px-3 py-1.5 text-2xs ${
                i > 0 ? 'border-t border-border-subtle dark:border-border-default/50' : ''
              }`}
            >
              <span className="shrink-0 mt-0.5">
                {d.verified ? (
                  <CheckCircle2 size={11} className="text-accent-green" />
                ) : (
                  <AlertCircle size={11} className="text-accent-orange" />
                )}
              </span>
              <div className="min-w-0 flex-1">
                <span className="font-mono text-2xs text-accent-blue">{d.citationId}</span>
                <span className="mx-1 text-text-muted">·</span>
                <span className="text-text-muted">score: {d.score.toFixed(2)}</span>
                <p className="text-text-secondary dark:text-text-primary mt-0.5 line-clamp-2 leading-relaxed">
                  {d.claimText}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// ── Markdown renderer ──────────────────────────────────────────────────────

/** Regex matching citation references like [filename.pdf:3] or [filename.pdf:3, 10] */
const CITATION_REGEX = /\[([^\]\n]+?):(\d+(?:\s*,\s*\d+)*)\]/g

/**
 * Replace raw [filename:N] or [filename:N, M] citations in markdown content with styled markers.
 * ReactMarkdown renders them via our custom `a` component as CitationBadge.
 */
function processCitations(content: string): string {
  return content.replace(CITATION_REGEX, (_match, filename, chunks) => {
    // Encode as a markdown link with a special citation: scheme
    const cleanChunks = chunks.replace(/\s/g, '')
    const label = `${filename}:${cleanChunks}`
    return `[${label}](citation://${encodeURIComponent(filename)}/${cleanChunks})`
  })
}

/** Inline citation badge rendered for citation:// links */
function CitationBadge({ filename, chunk }: { filename: string; chunk: string }) {
  const [isOpen, setIsOpen] = useState(false)
  const [chunkContents, setChunkContents] = useState<Array<{ index: number; content: string }>>([])
  const [loading, setLoading] = useState(false)
  const [activeTab, setActiveTab] = useState(0)
  const fetchedRef = useRef(false)
  const badgeRef = useRef<HTMLSpanElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number } | null>(null)

  const shortName =
    filename.length > 20 ? filename.slice(0, 8) + '…' + filename.slice(-8) : filename
  const chunkIndices = chunk.split(',').map((c) => parseInt(c.trim(), 10))

  // Close on click outside or Escape
  useEffect(() => {
    if (!isOpen) return
    const handleClickOutside = (e: MouseEvent) => {
      if (
        popoverRef.current &&
        !popoverRef.current.contains(e.target as Node) &&
        badgeRef.current &&
        !badgeRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false)
      }
    }
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false)
    }
    document.addEventListener('mousedown', handleClickOutside)
    document.addEventListener('keydown', handleEsc)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      document.removeEventListener('keydown', handleEsc)
    }
  }, [isOpen])

  const handleClick = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault()
      e.stopPropagation()

      if (isOpen) {
        setIsOpen(false)
        return
      }

      // Calculate position relative to viewport
      if (badgeRef.current) {
        const rect = badgeRef.current.getBoundingClientRect()
        const popoverWidth = 460
        const popoverMaxHeight = 350
        // Prefer below the badge; if not enough space, show above
        const spaceBelow = window.innerHeight - rect.bottom
        const spaceAbove = rect.top
        let top: number
        if (spaceBelow >= popoverMaxHeight + 8) {
          top = rect.bottom + 6
        } else if (spaceAbove >= popoverMaxHeight + 8) {
          top = rect.top - popoverMaxHeight - 6
        } else {
          // Not enough space either way — center vertically
          top = Math.max(8, (window.innerHeight - popoverMaxHeight) / 2)
        }
        // Horizontal: align to badge left, but clamp to viewport
        let left = rect.left
        if (left + popoverWidth > window.innerWidth - 16) {
          left = window.innerWidth - popoverWidth - 16
        }
        if (left < 16) left = 16
        setPopoverPos({ top, left })
      }

      setIsOpen(true)

      // Fetch all chunk contents on first open
      if (!fetchedRef.current) {
        fetchedRef.current = true
        setLoading(true)
        const sessionId = useChatStore.getState().currentSessionId
        Promise.all(
          chunkIndices.map((idx) =>
            (window as any).api
              .invoke('documents:get-chunk', { filename, chunkIndex: idx, sessionId })
              .then((result: any) => {
                if (result?.ok && result.data?.content) {
                  return { index: idx, content: result.data.content }
                }
                return null
              })
              .catch(() => null)
          )
        )
          .then((results) => {
            const valid = results.filter(Boolean) as Array<{ index: number; content: string }>
            setChunkContents(valid)
          })
          .finally(() => setLoading(false))
      }
    },
    [filename, chunk, isOpen, chunkIndices]
  )

  return (
    <>
      <span ref={badgeRef} className="inline-flex items-center">
        <span
          onClick={handleClick}
          className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 mx-0.5 rounded-md text-2xs font-medium border cursor-pointer select-none transition-colors ${
            isOpen
              ? 'bg-accent-blue/10  border-accent-blue'
              : 'bg-accent-blue/10  border-accent-blue/20  hover:bg-accent-blue/10'
          } text-accent-blue`}
        >
          <svg className="w-2.5 h-2.5 opacity-60" viewBox="0 0 16 16" fill="currentColor">
            <path d="M4.5 2A2.5 2.5 0 0 0 2 4.5v7A2.5 2.5 0 0 0 4.5 14h7a2.5 2.5 0 0 0 2.5-2.5v-7A2.5 2.5 0 0 0 11.5 2h-7ZM5 5.5a.5.5 0 0 1 .5-.5h5a.5.5 0 0 1 0 1h-5a.5.5 0 0 1-.5-.5Zm0 2.5a.5.5 0 0 1 .5-.5h5a.5.5 0 0 1 0 1h-5A.5.5 0 0 1 5 8Zm0 2.5a.5.5 0 0 1 .5-.5h3a.5.5 0 0 1 0 1h-3a.5.5 0 0 1-.5-.5Z" />
          </svg>
          {shortName}:{chunk}
        </span>
      </span>

      {/* Portal popover — rendered at document.body to avoid overflow clipping */}
      {isOpen &&
        popoverPos &&
        createPortal(
          <div
            ref={popoverRef}
            style={{ position: 'fixed', top: popoverPos.top, left: popoverPos.left }}
            className="w-[460px] max-h-[350px] rounded-xl bg-white dark:bg-surface-overlay border border-border-subtle dark:border-border-default shadow-2xl z-[9999] flex flex-col overflow-hidden animate-in fade-in duration-150"
          >
            {/* Header */}
            <div className="flex items-center justify-between px-3 py-2 border-b border-border-subtle  bg-surface-overlay dark:bg-surface-overlay/50 shrink-0">
              <div className="flex items-center gap-1.5 min-w-0">
                <svg
                  className="w-3.5 h-3.5 text-accent-blue shrink-0"
                  viewBox="0 0 16 16"
                  fill="currentColor"
                >
                  <path d="M4.5 2A2.5 2.5 0 0 0 2 4.5v7A2.5 2.5 0 0 0 4.5 14h7a2.5 2.5 0 0 0 2.5-2.5v-7A2.5 2.5 0 0 0 11.5 2h-7ZM5 5.5a.5.5 0 0 1 .5-.5h5a.5.5 0 0 1 0 1h-5a.5.5 0 0 1-.5-.5Zm0 2.5a.5.5 0 0 1 .5-.5h5a.5.5 0 0 1 0 1h-5A.5.5 0 0 1 5 8Zm0 2.5a.5.5 0 0 1 .5-.5h3a.5.5 0 0 1 0 1h-3a.5.5 0 0 1-.5-.5Z" />
                </svg>
                <span className="text-xs font-semibold text-text-primary  truncate">
                  {filename}
                </span>
              </div>
              <button
                onClick={(e) => {
                  e.stopPropagation()
                  setIsOpen(false)
                }}
                className="p-1 rounded hover:bg-surface-hover  text-text-muted hover:text-text-secondary dark:hover:text-text-primary transition-colors shrink-0"
              >
                <X size={14} />
              </button>
            </div>

            {/* Chunk tabs — only shown for multi-chunk citations */}
            {chunkIndices.length > 1 && (
              <div className="flex items-center gap-0.5 px-3 py-1.5 border-b border-border-subtle  bg-surface-overlay/50 dark:bg-surface-overlay/30 shrink-0">
                {chunkIndices.map((idx, i) => (
                  <button
                    key={idx}
                    onClick={(e) => {
                      e.stopPropagation()
                      setActiveTab(i)
                    }}
                    className={`px-2.5 py-1 rounded-md text-2xs font-medium transition-colors ${
                      activeTab === i
                        ? 'bg-accent-blue/10  text-accent-blue  border border-accent-blue/20'
                        : 'text-text-muted  hover:bg-surface-hover  hover:text-text-secondary dark:hover:text-text-primary'
                    }`}
                  >
                    Chunk {idx}
                  </button>
                ))}
              </div>
            )}

            {/* Scrollable content */}
            <div className="overflow-y-auto flex-1 px-4 py-3 text-xs leading-[1.7] text-text-primary  whitespace-pre-wrap break-words">
              {loading && <span className="text-text-muted  italic">Loading chunk content…</span>}
              {!loading && chunkContents.length > 0 && (
                <div>{chunkContents[activeTab]?.content || 'Chunk content not available.'}</div>
              )}
              {!loading && chunkContents.length === 0 && (
                <span className="text-text-muted  italic">Chunk content not available.</span>
              )}
            </div>
          </div>,
          document.body
        )}
    </>
  )
}

function MarkdownContent({ content }: { content: string }) {
  const processedContent = processCitations(content)
  return (
    <div className="prose dark:prose-invert max-w-none break-words text-md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) => {
          // Allow citation:// scheme through without sanitization
          if (url.startsWith('citation://')) return url
          // Default sanitization: allow http, https, mailto, tel
          const safeProtocols = ['http:', 'https:', 'mailto:', 'tel:']
          try {
            const parsed = new URL(url)
            if (safeProtocols.includes(parsed.protocol)) return url
          } catch {
            // Relative URLs are fine
            return url
          }
          return ''
        }}
        components={{
          code({ node: _node, className, children, ...props }) {
            const match = /language-(\w+)/.exec(className || '')
            const code = String(children).replace(/\n$/, '')
            if (match) {
              return <CodeBlock language={match[1]} code={code} />
            }
            return (
              <code
                className="px-1 py-0.5 rounded bg-surface-overlay font-mono text-[0.86em] text-text-primary"
                {...props}
              >
                {children}
              </code>
            )
          },
          pre({ children }) {
            return <>{children}</>
          },
          a({ href, children }) {
            // Handle citation:// links as inline badges
            if (href?.startsWith('citation://')) {
              const parts = href.replace('citation://', '').split('/')
              const filename = decodeURIComponent(parts[0] || '')
              const chunk = parts[1] || '1'
              return <CitationBadge filename={filename} chunk={chunk} />
            }
            return (
              <a
                href={href}
                target="_blank"
                rel="noreferrer"
                className="text-text-link underline underline-offset-2 decoration-text-link/40 hover:decoration-text-link"
              >
                {children}
              </a>
            )
          },
          table({ children }) {
            return (
              <div className="overflow-x-auto my-3 rounded-lg border border-border-subtle">
                <table className="text-sm border-collapse w-full my-0 tabular-nums">
                  {children}
                </table>
              </div>
            )
          },
          th({ children }) {
            return (
              <th className="border-b border-border-default px-3 py-2 text-left font-medium bg-surface-raised text-text-secondary">
                {children}
              </th>
            )
          },
          td({ children }) {
            return (
              <td className="border-b border-border-subtle px-3 py-2 text-text-primary">
                {children}
              </td>
            )
          },
          blockquote({ children }) {
            return (
              <blockquote className="border-l-2 border-border-muted pl-3 text-text-secondary not-italic my-2">
                {children}
              </blockquote>
            )
          },
        }}
      >
        {processedContent}
      </ReactMarkdown>
    </div>
  )
}

// ── Token-themed syntax highlighter (follows light/dark via CSS vars) ───────

function SyntaxHighlighterThemed({ language, code }: { language: string; code: string }) {
  return (
    <SyntaxHighlighter
      language={language}
      style={miraSyntaxTheme}
      customStyle={{
        margin: 0,
        padding: '14px 16px',
        background: 'var(--surface-sunken)',
        fontSize: '12.5px',
        lineHeight: '1.65',
      }}
      showLineNumbers={code.split('\n').length > 6}
      lineNumberStyle={{ color: 'var(--text-muted)', opacity: 0.6, minWidth: '2.5em' }}
    >
      {code}
    </SyntaxHighlighter>
  )
}

// ── Code block with language label + copy ─────────────────────────────────

function CodeBlock({ language, code }: { language: string; code: string }) {
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    await navigator.clipboard.writeText(code)
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  return (
    <div className="not-prose rounded-lg overflow-hidden border border-border-subtle bg-surface-sunken my-3">
      <div className="flex items-center justify-between h-8 pl-3 pr-1.5 border-b border-border-subtle">
        <span className="text-xs font-mono text-text-muted">{language}</span>
        <button
          onClick={handleCopy}
          aria-label="Copy code"
          className="flex items-center gap-1 h-6 px-1.5 rounded-md text-xs text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors"
        >
          {copied ? <Check size={12} className="text-accent-green" /> : <Copy size={12} />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <SyntaxHighlighterThemed language={language} code={code} />
    </div>
  )
}

// ── Inline copy button ─────────────────────────────────────────────────────

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false)
  const handleCopy = useCallback(async () => {
    await navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }, [text])

  return (
    <button
      onClick={handleCopy}
      className="flex items-center justify-center w-6 h-6 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors"
      title="Copy message"
      aria-label="Copy message"
    >
      {copied ? <Check size={12} className="text-accent-green" /> : <Copy size={12} />}
    </button>
  )
}

// ── System message note ────────────────────────────────────────────────────

// ── Human review card ───────────────────────────────────────────────────────
// Rendered when a human_review workflow step is reached. Uses full markdown so
// the rendered prompt template (with headers, tables, bold text) looks correct.
function HumanReviewNote({ content }: { content: string }) {
  // Strip the leading bold title line so we can render it as a header separately
  const titleMatch = content.match(/^\*\*👤 ([^*]+)\*\*/)
  const title = titleMatch ? titleMatch[1] : 'Human review required'
  const body = titleMatch ? content.slice(titleMatch[0].length).trimStart() : content

  return (
    <div className="mx-auto w-[calc(100%-3rem)] max-w-[712px] my-3 rounded-xl border border-accent-purple/25 bg-surface-raised overflow-hidden">
      {/* Header strip */}
      <div className="flex items-center gap-2 px-4 h-10 border-b border-border-subtle">
        <UserCheck size={14} className="text-accent-purple" />
        <span className="text-sm font-medium text-text-primary">{title}</span>
        <span className="ml-auto text-xs font-medium text-accent-purple">Review required</span>
      </div>
      {/* Markdown body */}
      <div className="px-4 py-3">
        <MarkdownContent content={body} />
      </div>
      {/* Footer prompt */}
      <div className="flex items-center gap-1.5 px-4 py-2 border-t border-border-subtle">
        <PenLine size={12} className="text-text-muted shrink-0" />
        <p className="text-xs text-text-muted">
          Type your review, decision, and notes below — your response will continue the workflow.
        </p>
      </div>
    </div>
  )
}

function SystemNote({ content }: { content: string }) {
  const isError = content.startsWith('❌')
  const isCancelled = content.startsWith('⏹')
  // Strip the leading emoji so we control the icon rendering ourselves
  const text = content.replace(/^[⏹❌]\s*/, '')

  if (isCancelled) {
    return (
      <div className="mx-auto max-w-[760px] flex items-center gap-3 my-4 px-6">
        {/* left rule */}
        <div className="flex-1 h-px bg-border-subtle" />
        <div className="inline-flex items-center gap-1.5 text-xs text-text-muted select-none">
          <Square size={8} className="fill-current" />
          {text}
        </div>
        {/* right rule */}
        <div className="flex-1 h-px bg-border-subtle" />
      </div>
    )
  }

  if (isError) {
    return (
      <div className="mx-auto w-[calc(100%-3rem)] max-w-[712px] flex items-start gap-2 my-2 px-3 py-2.5 rounded-lg text-sm border bg-accent-red/10 border-accent-red/25 text-accent-red">
        <AlertCircle size={14} className="shrink-0 mt-0.5" />
        <span>{text}</span>
      </div>
    )
  }

  return (
    <div className="mx-auto w-[calc(100%-3rem)] max-w-[712px] flex items-start gap-2 my-2 px-3 py-2.5 rounded-lg text-sm border bg-surface-raised border-border-subtle text-text-secondary">
      <Info size={14} className="shrink-0 mt-0.5" />
      <span>{content}</span>
    </div>
  )
}

// ── Plot display ───────────────────────────────────────────────────────────

interface PlotItem {
  format: string
  data: string
}

function PlotDisplay({ plots, sessionId }: { plots: PlotItem[]; sessionId?: string }) {
  if (!plots || plots.length === 0) return null
  return (
    <div className="flex flex-col gap-2 mt-3 w-full">
      {plots.map((plot, idx) => (
        <PlotCard key={idx} plot={plot} index={idx} total={plots.length} sessionId={sessionId} />
      ))}
    </div>
  )
}

function PlotCard({
  plot,
  index,
  total,
  sessionId,
}: {
  plot: PlotItem
  index: number
  total: number
  sessionId?: string
}) {
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState(false)

  const isPlotly = plot.format === 'plotly_json'
  const isPng = plot.format === 'png_base64'

  const handleCopy = async () => {
    await navigator.clipboard.writeText(plot.data)
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }

  const handleDownload = () => {
    const a = document.createElement('a')
    a.href = `data:image/png;base64,${plot.data}`
    a.download = `chart-${index + 1}.png`
    a.click()

    // Implicit learning signal: user downloaded a chart → prefer PNG exports.
    if (sessionId) {
      void window.api.invoke('nae:send-signal', {
        sessionId,
        signals: [{ type: 'artifact_downloaded', file_type: 'png' }],
      })
    }
  }

  return (
    <>
      {/* ── Inline card ── */}
      <div className="rounded-lg border border-black/10 dark:border-white/10 bg-white dark:bg-surface-raised overflow-hidden w-full">
        {/* Header bar */}
        <div className="flex items-center justify-between px-3 py-1.5 border-b border-black/10 dark:border-white/10 bg-black/[0.03] dark:bg-white/[0.05]">
          <span className="text-2xs font-mono text-black/50 dark:text-white/40 uppercase tracking-widest">
            {isPlotly ? 'Interactive Chart' : 'Plot'}
            {total > 1 && (
              <span className="ml-1.5 text-black/35 dark:text-white/25">
                {index + 1}/{total}
              </span>
            )}
          </span>
          <div className="flex items-center gap-3">
            {isPng && (
              <button
                onClick={handleDownload}
                className="flex items-center gap-1 text-2xs text-black/50 dark:text-white/40 hover:text-black/80 dark:hover:text-white/70 transition-colors"
              >
                <Download size={10} />
                <span>Save</span>
              </button>
            )}
            <button
              onClick={() => setExpanded(true)}
              className="flex items-center gap-1 text-2xs text-black/50 dark:text-white/40 hover:text-black/80 dark:hover:text-white/70 transition-colors"
            >
              <Maximize2 size={10} />
              <span>Expand</span>
            </button>
            <button
              onClick={handleCopy}
              className="flex items-center gap-1 text-2xs text-black/50 dark:text-white/40 hover:text-black/80 dark:hover:text-white/70 transition-colors"
            >
              {copied ? <Check size={10} className="text-accent-green" /> : <Copy size={10} />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          </div>
        </div>

        {/* Chart area */}
        {isPng && (
          <div
            role="button"
            tabIndex={0}
            className="cursor-zoom-in p-3 flex justify-center bg-white dark:bg-white/[0.03]"
            onClick={() => setExpanded(true)}
            onKeyDown={(e) => e.key === 'Enter' && setExpanded(true)}
          >
            <img
              src={`data:image/png;base64,${plot.data}`}
              alt={`Chart ${index + 1}`}
              className="w-full h-auto rounded object-contain"
              style={{ maxHeight: '320px' }}
            />
          </div>
        )}

        {isPlotly && <PlotlyInline json={plot.data} />}
      </div>

      {/* ── Expand modal ── */}
      {expanded && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-8 bg-black/75 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          tabIndex={-1}
          onClick={(e) => {
            if (e.target === e.currentTarget) setExpanded(false)
          }}
          onKeyDown={(e) => e.key === 'Escape' && setExpanded(false)}
        >
          <div
            className="flex flex-col rounded-xl overflow-hidden border border-black/15 dark:border-white/15 bg-white dark:bg-surface-sunken shadow-2xl"
            style={{ width: '94vw', maxWidth: '1400px', height: '92vh' }}
          >
            {/* Modal header */}
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-black/10 dark:border-white/10 bg-surface-overlay dark:bg-white/[0.04] shrink-0">
              <span className="text-2xs font-mono text-black/50 dark:text-white/50 uppercase tracking-widest">
                {isPlotly ? 'Interactive Chart' : 'Plot'}
                {total > 1 && ` — ${index + 1} of ${total}`}
              </span>
              <div className="flex items-center gap-4">
                {isPng && (
                  <button
                    onClick={handleDownload}
                    className="flex items-center gap-1.5 text-xs text-black/50 dark:text-white/50 hover:text-black/90 dark:hover:text-white/90 transition-colors"
                  >
                    <Download size={12} /> Download
                  </button>
                )}
                <button
                  onClick={() => setExpanded(false)}
                  className="flex items-center gap-1.5 text-xs text-black/50 dark:text-white/50 hover:text-black/90 dark:hover:text-white/90 transition-colors"
                >
                  <X size={13} /> Close
                </button>
              </div>
            </div>
            {/* Modal body */}
            <div className="flex-1 overflow-hidden flex items-center justify-center p-4">
              {isPng && (
                <img
                  src={`data:image/png;base64,${plot.data}`}
                  alt={`Chart ${index + 1} expanded`}
                  className="max-w-full max-h-full object-contain rounded-lg select-none bg-white p-2"
                />
              )}
              {isPlotly && <PlotlyExpanded json={plot.data} />}
            </div>
          </div>
        </div>
      )}
    </>
  )
}

/** Inline compact Plotly — fixed 420px height, width locked to container after DOM settles */
function PlotlyInline({ json }: { json: string }) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const specRef = useRef<Plotly.Figure | null>(null)

  useEffect(() => {
    try {
      specRef.current = JSON.parse(json)
    } catch {
      return
    }

    const wrapper = wrapperRef.current
    const container = containerRef.current
    if (!wrapper || !container) return

    const renderPlot = (width: number) => {
      if (!container || !specRef.current) return
      const pt = getPlotTheme()
      const fontColor = pt.font
      const gridColor = pt.grid
      const axisColor = pt.axis
      const axisDefaults = {
        gridcolor: gridColor,
        linecolor: axisColor,
        zerolinecolor: axisColor,
        tickfont: { color: fontColor, size: 10 },
      }
      const {
        width: _w,
        height: _h,
        paper_bgcolor: _pb,
        plot_bgcolor: _plb,
        font: _font,
        xaxis: specXaxis,
        yaxis: specYaxis,
        ...rest
      } = (specRef.current.layout ?? {}) as Record<string, unknown>
      Plotly.react(
        container,
        specRef.current.data ?? [],
        {
          paper_bgcolor: 'rgba(0,0,0,0)',
          plot_bgcolor: 'rgba(0,0,0,0)',
          font: { color: fontColor, size: 11 },
          margin: { t: 32, b: 44, l: 52, r: 12 },
          showlegend: true,
          legend: { font: { size: 10, color: fontColor } },
          xaxis: { ...axisDefaults, ...((specXaxis as object) ?? {}) },
          yaxis: { ...axisDefaults, ...((specYaxis as object) ?? {}) },
          ...rest,
          width,
          height: 420,
          autosize: false,
        },
        { responsive: false, displayModeBar: false, displaylogo: false, staticPlot: false }
      )
    }

    // Defer first render so wrapper has settled to its real width
    const raf = requestAnimationFrame(() => {
      renderPlot(wrapper.offsetWidth || 500)
    })

    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (w && w > 10) renderPlot(w)
    })
    ro.observe(wrapper)

    // Re-render when light/dark mode toggles
    const mo = new MutationObserver(() => renderPlot(wrapper.offsetWidth || 500))
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      mo.disconnect()
      if (container) Plotly.purge(container)
    }
  }, [json])

  return (
    <div
      ref={wrapperRef}
      className="bg-surface-raised"
      style={{ width: '100%', overflow: 'hidden' }}
    >
      <div ref={containerRef} />
    </div>
  )
}

/** Expanded full-size Plotly — fills modal, scroll+zoom enabled */
function PlotlyExpanded({ json }: { json: string }) {
  const wrapperRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    let spec: Plotly.Figure
    try {
      spec = JSON.parse(json)
    } catch {
      return
    }

    const wrapper = wrapperRef.current
    const container = containerRef.current
    if (!wrapper || !container) return

    const renderPlot = (w: number, h: number) => {
      if (!container) return
      const pt = getPlotTheme()
      const fontColor = pt.font
      const paperBg = pt.surface
      const plotBg = pt.surface
      const gridColor = pt.grid
      const axisColor = pt.axis
      const axisDefaults = {
        gridcolor: gridColor,
        linecolor: axisColor,
        zerolinecolor: axisColor,
        tickfont: { color: fontColor, size: 11 },
      }
      const {
        width: _w,
        height: _h,
        paper_bgcolor: _pb,
        plot_bgcolor: _plb,
        font: _font,
        xaxis: specXaxis,
        yaxis: specYaxis,
        ...rest
      } = (spec.layout ?? {}) as Record<string, unknown>
      Plotly.react(
        container,
        spec.data ?? [],
        {
          paper_bgcolor: paperBg,
          plot_bgcolor: plotBg,
          font: { color: fontColor, size: 13 },
          margin: { t: 90, b: 56, l: 64, r: 24 },
          xaxis: { ...axisDefaults, ...((specXaxis as object) ?? {}) },
          yaxis: { ...axisDefaults, ...((specYaxis as object) ?? {}) },
          ...rest,
          width: w,
          height: h,
          autosize: false,
        },
        { responsive: false, displayModeBar: true, scrollZoom: true, displaylogo: false }
      )
    }

    const raf = requestAnimationFrame(() => {
      renderPlot(wrapper.offsetWidth || 900, wrapper.offsetHeight || 600)
    })

    const ro = new ResizeObserver((entries) => {
      const { width: w, height: h } = entries[0]?.contentRect ?? {}
      if (w && h && w > 10) renderPlot(w, h)
    })
    ro.observe(wrapper)

    // Re-render when light/dark mode toggles
    const mo = new MutationObserver(() =>
      renderPlot(wrapper.offsetWidth || 900, wrapper.offsetHeight || 600)
    )
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      mo.disconnect()
      if (container) Plotly.purge(container)
    }
  }, [json])

  return (
    <div ref={wrapperRef} style={{ width: '100%', height: '100%' }}>
      <div ref={containerRef} />
    </div>
  )
}

// ── Streaming bubble (shown while AI is responding) ────────────────────────

interface StreamingBubbleProps {
  iterations: IterationUpdate[]
  isStreaming: boolean
  /** Accumulated token text (NAE engine only) */
  streamText?: string
  /** Which engine is producing this response */
  engine?: 'rlm' | 'nae'
  /** Full NAE query state for the unified reasoning panel */
  naeQuery?: NaeQueryState
  /** Live plots captured during execute_python calls */
  naePlots?: Array<{ format: string; data: string }>
}

export const StreamingBubble = memo(function StreamingBubble({
  iterations,
  isStreaming,
  streamText,
  engine = 'rlm',
  naeQuery,
  naePlots = [],
}: StreamingBubbleProps) {
  return (
    <div className="mx-auto w-full max-w-[760px] px-6 py-3">
      <div className="flex">
        <div className="flex flex-col gap-2 w-full min-w-0 items-start">
          {/* RLM: thinking steps panel */}
          {iterations.length > 0 && <ThinkingPanel iterations={iterations} />}
          {/* NAE: unified reasoning panel (state, plan, steps) */}
          {engine === 'nae' && naeQuery && (
            <NaeActivityPanel query={naeQuery} isStreaming={isStreaming} />
          )}
          {isStreaming && (
            <div className="w-full min-w-0 text-md leading-relaxed text-text-primary">
              {streamText ? (
                engine === 'nae' ? (
                  <MarkdownContent content={streamText} />
                ) : (
                  <p className="whitespace-pre-wrap break-words">{streamText}</p>
                )
              ) : (
                <span className="typing-dots">
                  <span />
                </span>
              )}
            </div>
          )}
          {/* Live plots (execute_python output during streaming) */}
          {engine === 'nae' && naePlots.length > 0 && <PlotDisplay plots={naePlots} />}
        </div>
      </div>
    </div>
  )
})

// ── NAE Activity Panel ─────────────────────────────────────────────────────

/** Compact expandable row for a tool call nested inside a sub-agent step */
function SubToolEventRow({ event }: { event: NaeSubToolEvent }) {
  const [open, setOpen] = useState(false)
  const isCall = event.type === 'tool_call'
  const payload = isCall ? event.input : event.output
  return (
    <div className="text-2xs space-y-0.5">
      <button
        onClick={() => !!payload && setOpen((p) => !p)}
        className={`flex items-center gap-1.5 w-full text-left ${payload ? 'cursor-pointer' : 'cursor-default'}`}
      >
        {isCall ? (
          <Wrench size={9} className="text-accent-orange  shrink-0" />
        ) : (
          <Check size={9} className="text-accent-green  shrink-0" />
        )}
        <span className={isCall ? 'font-medium text-accent-orange' : 'text-accent-green/70'}>
          {isCall ? event.toolName : `← ${event.toolName}`}
        </span>
        {!open && payload && (
          <span className="text-text-muted font-mono truncate max-w-[200px]">
            {payload.slice(0, 80)}
          </span>
        )}
        {payload &&
          (open ? (
            <ChevronDown size={8} className="text-text-muted shrink-0 ml-auto" />
          ) : (
            <ChevronRight size={8} className="text-text-muted shrink-0 ml-auto" />
          ))}
      </button>
      <AnimatePresence initial={false}>
        {open && payload && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.12 }}
            className="overflow-hidden ml-3"
          >
            <pre className="text-2xs font-mono bg-surface-overlay/40 rounded px-2 py-1.5 max-h-24 overflow-y-auto whitespace-pre-wrap break-all border border-accent-blue/20">
              {payload}
            </pre>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/** Expandable row for a single NAE step */
function NaeStepRow({ step }: { step: NaeStep }) {
  const [open, setOpen] = useState(false)
  const hasDetail = !!(step.input || step.output)

  if (step.type === 'tool_call') {
    const toolName = normalizeActionLabel(step.label)
    return (
      <div className="text-2xs space-y-1">
        <button
          onClick={() => hasDetail && setOpen((p) => !p)}
          className={`flex items-center gap-2 w-full text-left ${hasDetail ? 'cursor-pointer' : 'cursor-default'}`}
        >
          {hasDetail ? (
            open ? (
              <ChevronDown size={10} className="text-accent-orange/60  shrink-0" />
            ) : (
              <ChevronRight size={10} className="text-accent-orange/60  shrink-0" />
            )
          ) : (
            <Wrench size={11} className="text-accent-orange  shrink-0" />
          )}
          {hasDetail && <Wrench size={11} className="text-accent-orange  shrink-0" />}
          <span className="font-semibold text-accent-orange">{toolName}</span>
          {!open && step.detail && (
            <span className="text-text-muted truncate max-w-[240px] font-mono">{step.detail}</span>
          )}
        </button>
        <AnimatePresence initial={false}>
          {open && step.input && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="overflow-hidden ml-4"
            >
              <div className="text-2xs text-text-muted font-semibold uppercase tracking-wider mb-1">
                Input
              </div>
              <pre className="text-2xs text-text-secondary font-mono bg-surface-overlay/70 rounded-lg px-3 py-2 max-h-48 overflow-y-auto whitespace-pre-wrap break-all leading-relaxed border border-accent-orange/20">
                {step.input}
              </pre>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    )
  }

  if (step.type === 'tool_result') {
    const toolName = normalizeActionLabel(step.label)
    return (
      <div className="text-2xs space-y-1">
        <button
          onClick={() => hasDetail && setOpen((p) => !p)}
          className={`flex items-center gap-2 w-full text-left ${hasDetail ? 'cursor-pointer' : 'cursor-default'}`}
        >
          {hasDetail ? (
            open ? (
              <ChevronDown size={10} className="text-accent-green/60  shrink-0" />
            ) : (
              <ChevronRight size={10} className="text-accent-green/60  shrink-0" />
            )
          ) : (
            <Check size={11} className="text-accent-green  shrink-0" />
          )}
          {hasDetail && <Check size={11} className="text-accent-green  shrink-0" />}
          <span className="text-accent-green dark:text-accent-green/80 font-medium">
            ← {toolName}
          </span>
          {!open && step.detail && (
            <span className="text-text-muted truncate max-w-[240px] font-mono">{step.detail}</span>
          )}
        </button>
        <AnimatePresence initial={false}>
          {open && step.output && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="overflow-hidden ml-4"
            >
              <div className="text-2xs text-text-muted font-semibold uppercase tracking-wider mb-1">
                Output
              </div>
              <pre className="text-2xs text-text-secondary font-mono bg-surface-overlay/40 rounded-lg px-3 py-2 max-h-48 overflow-y-auto whitespace-pre-wrap break-all leading-relaxed border border-accent-green/20">
                {step.output}
              </pre>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    )
  }

  if (step.type === 'sub_agent') {
    const isCompleted = step.detail === 'completed'
    const isFailed = step.detail === 'failed'
    const isSpawning = !/Sub-agent \d/.test(step.label)
    const subTools = step.subToolEvents ?? []
    const toolCallCount = subTools.filter((e) => e.type === 'tool_call').length
    const color = isSpawning
      ? 'text-accent-purple'
      : isCompleted
        ? 'text-accent-green/80'
        : isFailed
          ? 'text-accent-red'
          : 'text-text-secondary'
    const iconColor = isSpawning
      ? 'text-accent-purple'
      : isCompleted
        ? 'text-accent-green'
        : isFailed
          ? 'text-accent-red'
          : 'text-accent-blue'
    const canExpand = hasDetail || subTools.length > 0
    return (
      <div className="text-2xs space-y-1">
        <button
          onClick={() => canExpand && setOpen((p) => !p)}
          className={`flex items-center gap-2 w-full text-left ${canExpand ? 'cursor-pointer' : 'cursor-default'}`}
        >
          {canExpand ? (
            open ? (
              <ChevronDown size={10} className={`${iconColor} opacity-60 shrink-0`} />
            ) : (
              <ChevronRight size={10} className={`${iconColor} opacity-60 shrink-0`} />
            )
          ) : (
            <Users size={11} className={`${iconColor} shrink-0`} />
          )}
          {canExpand && <Users size={11} className={`${iconColor} shrink-0`} />}
          <span className={`font-medium ${color}`}>{step.label}</span>
          {step.detail && (
            <span
              className={`text-2xs ${isCompleted ? 'text-accent-green/60' : isFailed ? 'text-accent-red/60' : 'text-accent-blue/60'}`}
            >
              {step.detail}
            </span>
          )}
          {toolCallCount > 0 && (
            <span className="ml-auto text-2xs text-text-muted bg-surface-overlay/50 rounded px-1.5 py-0.5 shrink-0">
              {toolCallCount} tool{toolCallCount !== 1 ? 's' : ''}
            </span>
          )}
        </button>
        <AnimatePresence initial={false}>
          {open && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="overflow-hidden ml-4 space-y-2"
            >
              {step.input && (
                <div>
                  <div className="text-2xs text-text-muted font-semibold uppercase tracking-wider mb-1">
                    Task
                  </div>
                  <div className="text-2xs text-text-secondary bg-surface-overlay/60 rounded-lg px-3 py-2 border border-accent-purple/20 leading-relaxed">
                    {step.input}
                  </div>
                </div>
              )}
              {subTools.length > 0 && (
                <div>
                  <div className="text-2xs text-text-muted font-semibold uppercase tracking-wider mb-1.5">
                    Tool calls
                  </div>
                  <div className="space-y-1.5 pl-2 border-l-2 border-accent-blue/20">
                    {subTools.map((ev, idx) => (
                      <SubToolEventRow key={`${ev.ts}-${idx}`} event={ev} />
                    ))}
                  </div>
                </div>
              )}
              {step.output && (
                <div>
                  <div className="text-2xs text-text-muted font-semibold uppercase tracking-wider mb-1">
                    Result
                  </div>
                  <div className="text-2xs text-text-secondary bg-surface-overlay/40 rounded-lg px-3 py-2 max-h-52 overflow-y-auto border border-accent-green/20 leading-relaxed whitespace-pre-wrap">
                    {step.output}
                  </div>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    )
  }

  // compacting / summarising / synthesising
  const isCompacting = step.type === 'compacting'
  const isSummarising = step.label.startsWith('Synthesising')
  const synthHasDetail = isSummarising && !!step.input

  return (
    <div className="text-2xs space-y-1">
      <button
        onClick={() => synthHasDetail && setOpen((p) => !p)}
        className={`flex items-center gap-2 w-full text-left ${synthHasDetail ? 'cursor-pointer' : 'cursor-default'}`}
      >
        {synthHasDetail ? (
          open ? (
            <ChevronDown size={10} className="text-accent-green/60 shrink-0" />
          ) : (
            <ChevronRight size={10} className="text-accent-green/60 shrink-0" />
          )
        ) : isSummarising ? (
          <GitMerge size={11} className="text-accent-green shrink-0" />
        ) : isCompacting ? (
          <Layers size={11} className="text-accent-purple shrink-0" />
        ) : (
          <Layers size={11} className="text-accent-blue shrink-0" />
        )}
        {synthHasDetail && <GitMerge size={11} className="text-accent-green shrink-0" />}
        <span className={isSummarising ? 'text-accent-green/80' : 'text-text-secondary'}>
          {step.label}
        </span>
      </button>
      <AnimatePresence initial={false}>
        {open && step.input && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="overflow-hidden ml-4"
          >
            <div className="text-2xs text-text-muted font-semibold uppercase tracking-wider mb-1">
              Sub-agent results fed to synthesiser
            </div>
            <pre className="text-2xs text-text-secondary font-mono bg-surface-overlay/40 rounded-lg px-3 py-2 max-h-64 overflow-y-auto whitespace-pre-wrap break-all leading-relaxed border border-accent-green/20">
              {step.input}
            </pre>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

function filterMeaningfulSteps(steps: NaeStep[], planGoals: string[] = []): NaeStep[] {
  // Generic "thinking" placeholders carry no actionable information; the panel
  // header already surfaces the current agent state. Keep tool calls, results,
  // sub-agents, compaction and synthesis events which have real content.
  // Also drop tool-call-looking steps whose label matches a plan goal exactly —
  // those are fake tool calls emitted by the model instead of plain text.
  return steps.filter((s) => {
    if (s.type === 'thinking') return false
    if (s.type === 'tool_call') {
      const label = normalizeActionLabel(s.label).toLowerCase()
      if (label && planGoals.some((g) => normalizeActionLabel(g).toLowerCase() === label)) {
        return false
      }
    }
    return true
  })
}

function normalizeActionLabel(label: string): string {
  // Some models emit tool names that look like state descriptions
  // (e.g. "Executing: Explain knowledge limitation"). Strip noisy prefixes
  // so the timeline reads like an action.
  return (
    label
      .replace(/^Tool:\s*/i, '')
      .replace(/^Executing:\s*/i, '')
      .replace(/^Result:\s*/i, '')
      // Normalize curly quotes/apostrophes to straight ASCII so "user's"
      // and "user’s" compare equal.
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201c\u201d]/g, '"')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

function labelsAreRedundant(a: string, b: string): boolean {
  const na = normalizeActionLabel(a).toLowerCase()
  const nb = normalizeActionLabel(b).toLowerCase()
  if (!na || !nb) return false
  if (na === nb) return true
  // Treat one label as redundant if it is wholly contained within the other,
  // but require a meaningful length so short words don't over-match.
  if (na.length >= 8 && nb.length >= 8 && (na.includes(nb) || nb.includes(na))) return true
  return false
}

function NaeActivityPanel({
  query,
  isStreaming,
}: {
  query: NaeQueryState | NaeQuerySummary
  isStreaming: boolean
}) {
  const [open, setOpen] = useState(false)
  const plan = query.plan
  const planGoals = plan?.steps.map((p) => p.goal) ?? []
  const steps = filterMeaningfulSteps(query.steps, planGoals)
  // Tool count: only real tool calls remain after filterMeaningfulSteps.
  // Built-ins (code_interpreter, generate_document) and MCP tools pass through;
  // fake step-goal calls are filtered out.
  const toolCount = steps.reduce(
    (n, s) =>
      n +
      (s.type === 'tool_call' ? 1 : 0) +
      (s.subToolEvents?.filter((e) => e.type === 'tool_call').length ?? 0),
    0
  )
  const state = query.currentState
  const stepIndex = state?.stepIndex ?? plan?.currentStepIndex ?? 0
  const stepTotal = state?.stepTotal ?? plan?.steps.length ?? 0
  // Show completed count rather than current index so "1/1" means done.
  const completedFromPlan = plan?.steps.filter((s) => s.status === 'completed').length ?? 0
  const completedSteps =
    state?.state === 'completed' ? stepTotal : Math.max(completedFromPlan, stepIndex)
  const currentPlanGoal = plan?.steps[plan.currentStepIndex]?.goal
  const stateGoal = state?.stepGoal
  // Show the agent state line only when it carries information beyond the plan
  // (e.g. a specific action like a tool call). When it just repeats the plan
  // goal, the numbered plan already communicates the same thing.
  const showStateLine =
    stateGoal &&
    state?.state !== 'idle' &&
    !(currentPlanGoal && labelsAreRedundant(stateGoal, currentPlanGoal))

  return (
    <div className="w-full max-w-full">
      <button
        onClick={() => setOpen((p) => !p)}
        aria-expanded={open}
        className="flex items-center gap-1.5 h-7 -ml-1.5 px-1.5 rounded-md text-sm text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors"
      >
        {isStreaming ? (
          <Loader2 size={13} className="animate-spin text-accent" />
        ) : (
          <Zap size={13} strokeWidth={1.75} />
        )}
        <span className={isStreaming ? 'shimmer-text' : ''}>
          {isStreaming ? 'Reasoning' : 'Reasoned'}
        </span>
        {stepTotal > 0 && (
          <span className="text-text-muted tabular-nums">
            · {completedSteps}/{stepTotal} step{stepTotal !== 1 ? 's' : ''}
          </span>
        )}
        {toolCount > 0 && (
          <span className="text-text-muted tabular-nums">
            · {toolCount} tool{toolCount !== 1 ? 's' : ''}
          </span>
        )}
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>

      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="nae-reasoning"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="overflow-hidden"
          >
            <div className="ml-1 mt-1 pl-4 border-l border-border-default space-y-2.5 mb-2 text-xs">
              {/* Memory / truncation / resume notices */}
              {'memoryFacts' in query &&
                typeof query.memoryFacts === 'number' &&
                query.memoryFacts > 0 && (
                  <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-accent-purple/10 dark:bg-accent-purple/15 text-accent-purple  text-2xs font-medium border border-accent-purple/20">
                    <MemoryStick size={10} />
                    {query.memoryFacts} project fact{query.memoryFacts !== 1 ? 's' : ''} loaded
                  </div>
                )}

              {'truncation' in query && query.truncation && (
                <div className="flex items-start gap-2 px-2.5 py-1.5 rounded-lg bg-accent-blue/10  border border-accent-blue/20  text-2xs text-accent-blue">
                  <Clock size={12} className="shrink-0 mt-0.5" />
                  <span>
                    Some older context was summarized to stay within model limits (
                    {Math.round(query.truncation.budget.percentUsed)}% used).
                  </span>
                </div>
              )}

              {'resumeNotice' in query && query.resumeNotice && (
                <div className="flex items-start gap-2 px-2.5 py-1.5 rounded-lg bg-accent-orange/10  border border-accent-orange/20  text-2xs text-accent-orange">
                  <RefreshCw size={12} className="shrink-0 mt-0.5" />
                  {query.resumeNotice}
                </div>
              )}

              {/* Plan checklist */}
              {plan && plan.steps.length > 0 && (
                <div className="space-y-1">
                  <div className="text-xs font-medium text-text-muted px-0.5">Plan</div>
                  <div className="space-y-1">
                    {plan.steps.map((pStep, idx) => {
                      const isCurrent = idx === plan.currentStepIndex
                      const actedOn = steps.some((s) => labelsAreRedundant(s.label, pStep.goal))
                      const isDone =
                        idx < plan.currentStepIndex ||
                        actedOn ||
                        pStep.status === 'completed' ||
                        state?.state === 'completed'
                      const isError = pStep.status === 'error'
                      return (
                        <div
                          key={pStep.id}
                          className={`flex items-start gap-2 px-2 py-1 rounded-md text-xs ${
                            isCurrent && !isDone
                              ? 'bg-surface-hover text-text-primary'
                              : 'text-text-secondary'
                          }`}
                        >
                          <span className="shrink-0 mt-0.5">
                            {isError ? (
                              <XCircle size={12} className="text-accent-red" />
                            ) : isDone ? (
                              <CheckCircle2 size={12} className="text-accent-green" />
                            ) : isCurrent && isStreaming ? (
                              <Loader2 size={12} className="text-accent-blue animate-spin" />
                            ) : (
                              <Circle size={12} className="text-text-muted" />
                            )}
                          </span>
                          <span className={isDone ? 'text-text-muted line-through' : ''}>
                            {pStep.goal}
                          </span>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* Agent state / latest action — shown below the plan so users
                  can see which step is/was active, during and after execution. */}
              {showStateLine && (
                <div className="flex items-start gap-2 text-2xs italic text-text-muted/80">
                  <span className="shrink-0 mt-0.5">
                    {state?.state === 'completed' ? (
                      <CheckCircle2 size={12} className="text-accent-green/70" />
                    ) : state?.state === 'error' ? (
                      <XCircle size={12} className="text-accent-red/70" />
                    ) : state?.state === 'executing' ? (
                      <Cpu size={12} className="text-accent-orange/70" />
                    ) : state?.state === 'reflecting' ? (
                      <Brain size={12} className="text-accent-blue/70" />
                    ) : (
                      <Layers size={12} className="text-accent-purple/70" />
                    )}
                  </span>
                  <span className="capitalize">
                    {state?.state}: {stateGoal}
                  </span>
                </div>
              )}

              {/* Step timeline */}
              {steps.map((step, i) => (
                <NaeStepRow key={`${step.ts}-${i}`} step={step} />
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
