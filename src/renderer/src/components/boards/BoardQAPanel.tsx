/**
 * BoardQAPanel — Conversational Q&A panel for board data.
 * Shows live tool calls, streaming chunks, and final markdown-rendered answers.
 */

import { useState, useEffect, useRef, useCallback } from 'react'
import {
  Send,
  MessageSquare,
  Brain,
  Loader2,
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
} from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { BoardQA } from '../../../../shared/board-types'
import { useBoardStore } from '../../store/boardStore'

interface BoardQAPanelProps {
  readonly boardId: string
  readonly sessionId: string
  readonly onClose: () => void
}

const EXAMPLE_QUESTIONS = [
  'What are the key trends?',
  'Which category is underperforming?',
  'Why did sales drop last week?',
  'Compare top vs bottom performers',
  'Are there any anomalies?',
]

type ElectronApi = {
  on: (event: string, cb: unknown) => (() => void) | undefined
}

function getElectronApi(): ElectronApi {
  return (globalThis as Record<string, unknown>).api as ElectronApi
}

function CopyBtn({
  text,
  light = false,
}: {
  readonly text: string
  readonly light?: boolean
}): JSX.Element {
  const [copied, setCopied] = useState(false)
  const handle = (): void => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    })
  }
  return (
    <button
      type="button"
      onClick={handle}
      title="Copy"
      className={`rounded p-1 transition-colors shrink-0 ${
        light ? 'text-white/70 hover:text-white' : 'text-text-muted hover:text-text-primary'
      }`}
    >
      {copied ? <Check className="h-3 w-3 text-accent-green" /> : <Copy className="h-3 w-3" />}
    </button>
  )
}

export function BoardQAPanel({ boardId, sessionId, onClose }: BoardQAPanelProps): JSX.Element {
  const [input, setInput] = useState('')
  const [isAsking, setIsAsking] = useState(false)
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null)
  const [streamingChunk, setStreamingChunk] = useState('')
  const [expandedQA, setExpandedQA] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const { qaHistory, loadQAHistory, askQuestion } = useBoardStore()

  const history = qaHistory[boardId] ?? []

  const reloadHistory = useCallback(() => {
    void loadQAHistory(boardId, 50)
  }, [boardId, loadQAHistory])

  useEffect(() => {
    reloadHistory()
  }, [reloadHistory])

  // Auto-scroll on any content change
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight
    }
  }, [history.length, streamingChunk, pendingQuestion])

  // Live events: tool calls, tool results, chunks, final
  useEffect(() => {
    const api = getElectronApi()

    const unsubChunk = api.on('nae:chunk', (payload: { sessionId: string; text: string }) => {
      if (payload.sessionId !== sessionId) return
      // NAE emits field `text`, not `chunk`
      setStreamingChunk((prev) => prev + (payload.text ?? ''))
    })

    const unsubFinal = api.on('board-qa:final', (payload: { boardId: string }) => {
      if (payload.boardId !== boardId) return
      setIsAsking(false)
      setStreamingChunk('')
      setPendingQuestion(null)
      reloadHistory()
    })

    return () => {
      unsubChunk?.()
      unsubFinal?.()
    }
  }, [boardId, sessionId, reloadHistory])

  const handleAsk = (): void => {
    const q = input.trim()
    if (!q || isAsking) return
    setInput('')
    setIsAsking(true)
    setStreamingChunk('')
    setPendingQuestion(q)
    void askQuestion(boardId, sessionId, q).catch(() => {
      setIsAsking(false)
      setPendingQuestion(null)
    })
  }

  const handleExampleClick = (question: string): void => {
    setInput(question)
    inputRef.current?.focus()
  }

  return (
    <div className="flex h-full flex-col">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3 shrink-0">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-accent-blue" />
          <h3 className="text-sm font-semibold text-text-primary">Board Q&A</h3>
        </div>
        <button
          className="rounded p-1 text-text-muted hover:bg-surface-raised hover:text-text-primary"
          onClick={onClose}
        >
          ×
        </button>
      </div>

      {/* Conversation */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-5">
        {/* Empty state */}
        {history.length === 0 && !isAsking && (
          <div className="space-y-4 py-8 text-center">
            <Brain className="mx-auto h-8 w-8 text-text-muted" />
            <div>
              <p className="text-sm font-medium text-text-primary">Ask about your data</p>
              <p className="mt-1 text-xs text-text-muted">
                Ask What, How, Why questions about your board data
              </p>
            </div>
            <div className="space-y-2">
              {EXAMPLE_QUESTIONS.map((q) => (
                <button
                  key={q}
                  className="flex items-center gap-2 w-full rounded-lg border border-border-subtle px-3 py-2 text-left text-xs text-text-secondary transition-colors hover:border-accent-blue/40 hover:bg-surface-raised"
                  onClick={() => handleExampleClick(q)}
                >
                  <MessageSquare size={12} className="shrink-0 text-text-muted" />
                  {q}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* History */}
        {history.map((qa: BoardQA) => (
          <div key={qa.id} className="space-y-2">
            {/* Question bubble with copy below */}
            <div className="space-y-0.5">
              <div className="flex justify-end">
                <div className="max-w-[85%] rounded-xl rounded-br-sm bg-accent-blue px-3 py-2 text-xs text-white">
                  {qa.question}
                </div>
              </div>
              <div className="flex justify-end pr-1">
                <CopyBtn text={qa.question} light={false} />
              </div>
            </div>

            {/* Answer bubble with copy below */}
            <div className="space-y-1.5">
              <div className="max-w-[95%] rounded-xl rounded-bl-sm border border-border-subtle bg-surface-raised px-4 py-3">
                <div className="prose prose-sm dark:prose-invert max-w-none [&_p]:text-xs [&_p]:text-text-primary [&_p]:leading-relaxed [&_li]:text-xs [&_li]:text-text-primary [&_h1]:text-sm [&_h2]:text-xs [&_h3]:text-xs [&_strong]:text-text-primary [&_em]:text-text-secondary [&_table]:text-xs [&_th]:text-text-muted [&_td]:text-text-primary [&_code]:text-2xs [&_code]:bg-surface-base [&_code]:px-1 [&_code]:rounded [&_hr]:border-border-subtle">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{qa.answer.text}</ReactMarkdown>
                </div>
              </div>
              <div className="flex justify-start pl-1">
                <CopyBtn text={qa.answer.text} />
              </div>

              {/* Reasoning steps toggle */}
              {qa.answer.reasoningSteps && qa.answer.reasoningSteps.length > 0 && (
                <>
                  <button
                    className="flex items-center gap-1 text-2xs text-text-muted hover:text-text-secondary ml-1"
                    onClick={() => setExpandedQA(expandedQA === qa.id ? null : qa.id)}
                  >
                    {expandedQA === qa.id ? (
                      <ChevronDown className="h-3 w-3" />
                    ) : (
                      <ChevronRight className="h-3 w-3" />
                    )}
                    Show reasoning steps
                  </button>
                  {expandedQA === qa.id && (
                    <div className="ml-1 space-y-1 border-l-2 border-border-subtle pl-3">
                      {qa.answer.reasoningSteps.map((step) => (
                        <p key={step} className="text-2xs text-text-muted leading-relaxed">
                          {step}
                        </p>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        ))}

        {/* Optimistic: show pending question + live trace while LLM is working */}
        {isAsking && pendingQuestion && (
          <div className="space-y-2">
            {/* Pending question bubble with copy below */}
            <div className="space-y-0.5">
              <div className="flex justify-end">
                <div className="max-w-[85%] rounded-xl rounded-br-sm bg-accent-blue px-3 py-2 text-xs text-white">
                  {pendingQuestion}
                </div>
              </div>
              <div className="flex justify-end pr-1">
                <CopyBtn text={pendingQuestion} light={false} />
              </div>
            </div>

            {/* Thinking spinner or streaming preview */}
            {!streamingChunk && (
              <div className="flex items-center gap-2 text-xs text-text-muted">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>Thinking…</span>
              </div>
            )}

            {/* Streaming answer preview */}
            {streamingChunk && (
              <div className="max-w-[95%] rounded-xl rounded-bl-sm border border-border-subtle bg-surface-raised px-4 py-3">
                <div className="prose prose-sm dark:prose-invert max-w-none [&_p]:text-xs [&_p]:text-text-primary [&_p]:leading-relaxed [&_li]:text-xs [&_strong]:text-text-primary [&_code]:text-2xs [&_code]:bg-surface-base [&_code]:px-1 [&_code]:rounded">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{streamingChunk}</ReactMarkdown>
                </div>
                <span className="inline-block h-3 w-0.5 animate-pulse bg-accent-blue ml-0.5 align-middle" />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Input */}
      <div className="border-t border-border-subtle p-3 shrink-0">
        <div className="flex items-center gap-2">
          <input
            ref={inputRef}
            type="text"
            className="flex-1 rounded-lg border border-border-subtle bg-surface-raised px-3 py-2 text-xs text-text-primary placeholder:text-text-muted focus:border-accent-blue focus:outline-none"
            placeholder="Ask about this data..."
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                handleAsk()
              }
            }}
            disabled={isAsking}
          />
          <button
            className="rounded-lg bg-accent-blue p-2 text-white transition-colors hover:bg-accent-hover disabled:opacity-50"
            onClick={handleAsk}
            disabled={!input.trim() || isAsking}
          >
            <Send className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  )
}
