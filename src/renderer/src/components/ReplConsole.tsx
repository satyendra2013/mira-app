import { useRef, useEffect, useCallback, useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Terminal, X, Trash2, Copy, Check, ArrowDownToLine } from 'lucide-react'
import { useRLMStore } from '../store/rlmStore'
import { IconButton } from './ui'
import type { ConsoleLogEntry, ConsoleStream } from '@shared/types'

const STREAM_STYLES: Record<ConsoleStream, string> = {
  stdout: 'text-text-primary',
  stderr: 'text-accent-red',
  system: 'text-text-muted',
  stdin: 'text-accent-blue',
}

const STREAM_PREFIX: Record<ConsoleStream, string> = {
  stdout: '  ',
  stderr: '✗ ',
  system: '● ',
  stdin: '→ ',
}

function formatTimestamp(iso: string): string {
  return new Date(iso).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
}

export function ReplConsole() {
  const {
    consoleLogs,
    isConsoleOpen,
    setConsoleOpen,
    clearConsole,
    autoScrollConsole,
    setAutoScroll,
  } = useRLMStore()
  const bottomRef = useRef<HTMLDivElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const [copied, setCopied] = useState(false)

  // Auto scroll
  useEffect(() => {
    if (autoScrollConsole && isConsoleOpen) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
    }
  }, [consoleLogs.length, autoScrollConsole, isConsoleOpen])

  // Detect manual scroll away from bottom
  const handleScroll = useCallback(() => {
    const el = containerRef.current
    if (!el) return
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40
    setAutoScroll(atBottom)
  }, [setAutoScroll])

  const handleCopyAll = useCallback(async () => {
    const text = consoleLogs
      .map((l) => `[${formatTimestamp(l.timestamp)}] ${STREAM_PREFIX[l.stream]}${l.text}`)
      .join('\n')
    await navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1800)
  }, [consoleLogs])

  return (
    <AnimatePresence>
      {isConsoleOpen && (
        <motion.div
          key="repl-console"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 280, opacity: 1 }}
          exit={{ height: 0, opacity: 0 }}
          transition={{ duration: 0.2, ease: 'easeInOut' }}
          className="border-t border-border-subtle bg-surface-base overflow-hidden flex flex-col"
          style={{ position: 'relative', zIndex: 30 }}
        >
          {/* Toolbar */}
          <div className="flex items-center justify-between h-9 pl-4 pr-2 border-b border-border-subtle shrink-0">
            <div className="flex items-center gap-2 text-xs">
              <Terminal size={14} className="text-text-muted" />
              <span className="font-medium text-text-primary">REPL console</span>
              <span className="text-text-muted tabular-nums">
                {consoleLogs.length} line{consoleLogs.length !== 1 ? 's' : ''}
              </span>
            </div>
            <div className="flex items-center gap-0.5">
              {!autoScrollConsole && (
                <button
                  onClick={() => {
                    setAutoScroll(true)
                    bottomRef.current?.scrollIntoView({ behavior: 'smooth' })
                  }}
                  className="flex items-center gap-1 h-6 px-2 mr-1 rounded-md text-2xs font-medium text-text-secondary bg-surface-overlay hover:bg-surface-active hover:text-text-primary transition-colors duration-fast"
                  title="Scroll to bottom"
                >
                  <ArrowDownToLine size={12} />
                  Follow
                </button>
              )}
              <IconButton
                size="xs"
                label="Copy all"
                onClick={handleCopyAll}
                disabled={consoleLogs.length === 0}
              >
                {copied ? <Check size={14} className="text-accent-green" /> : <Copy size={14} />}
              </IconButton>
              <IconButton
                size="xs"
                label="Clear console"
                onClick={clearConsole}
                disabled={consoleLogs.length === 0}
              >
                <Trash2 size={14} />
              </IconButton>
              <IconButton
                size="xs"
                label="Close console"
                title="Close console (⌘`)"
                onClick={() => setConsoleOpen(false)}
              >
                <X size={14} />
              </IconButton>
            </div>
          </div>

          {/* Log lines */}
          <div
            ref={containerRef}
            onScroll={handleScroll}
            className="flex-1 overflow-y-auto px-4 py-2 font-mono text-xs leading-relaxed bg-surface-sunken custom-scrollbar"
          >
            {consoleLogs.length === 0 ? (
              <div className="flex h-full items-center justify-center font-sans text-xs text-text-muted">
                No console output yet. Start a chat to see REPL activity here.
              </div>
            ) : (
              consoleLogs.map((entry) => <LogLine key={entry.id} entry={entry} />)
            )}
            <div ref={bottomRef} />
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function LogLine({ entry }: { entry: ConsoleLogEntry }) {
  const colorClass = STREAM_STYLES[entry.stream] ?? 'text-text-primary'
  const prefix = STREAM_PREFIX[entry.stream] ?? '  '

  return (
    <div className={`flex gap-2 py-px ${colorClass}`}>
      <span className="text-text-muted/70 shrink-0 select-none tabular-nums">
        {formatTimestamp(entry.timestamp)}
      </span>
      <span className="text-text-muted/60 shrink-0 select-none">{prefix}</span>
      <span className="whitespace-pre-wrap break-all">{entry.text}</span>
    </div>
  )
}
