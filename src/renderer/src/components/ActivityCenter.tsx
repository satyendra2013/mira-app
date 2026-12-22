import { useState, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  Zap,
  CheckCircle2,
  AlertCircle,
  XCircle,
  Loader2,
  Trash2,
  Clock,
  MessageSquare,
} from 'lucide-react'
import { useActivityStore, type ActivityEntry, type ActivityStatus } from '../store/activityStore'
import { Badge, Button, EmptyState } from './ui'

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatElapsed(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`
}

function formatRelativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

// ─── Live elapsed timer (re-renders every 500ms) ───────────────────────────────

function ElapsedTimer({ startedAt }: { startedAt: string }) {
  const [elapsed, setElapsed] = useState(() => Date.now() - new Date(startedAt).getTime())

  useEffect(() => {
    const interval = setInterval(() => {
      setElapsed(Date.now() - new Date(startedAt).getTime())
    }, 500)
    return () => clearInterval(interval)
  }, [startedAt])

  return (
    <span className="font-mono text-2xs text-accent-orange tabular-nums shrink-0">
      {formatElapsed(elapsed)}
    </span>
  )
}

// ─── Single activity row ───────────────────────────────────────────────────────

interface ActivityRowProps {
  entry: ActivityEntry
  onNavigate: (sessionId: string) => void
}

function ActivityRow({ entry, onNavigate }: ActivityRowProps) {
  const statusIcon = {
    running: <Loader2 size={14} className="text-accent-orange animate-spin shrink-0 mt-px" />,
    completed: <CheckCircle2 size={14} className="text-accent-green shrink-0 mt-px" />,
    error: <AlertCircle size={14} className="text-accent-red shrink-0 mt-px" />,
    cancelled: <XCircle size={14} className="text-text-muted shrink-0 mt-px" />,
  }[entry.status]

  const cardStyle = {
    running: 'border-accent-orange/30 bg-surface-raised hover:bg-surface-hover',
    completed: 'border-border-subtle bg-surface-raised hover:bg-surface-hover',
    error: 'border-border-subtle bg-surface-raised hover:bg-surface-hover',
    cancelled: 'border-border-subtle bg-surface-raised hover:bg-surface-hover opacity-70',
  }[entry.status]

  const queryLabel = entry.queryText?.trim() || entry.sessionTitle
  const totalTokens = (entry.inputTokens ?? 0) + (entry.outputTokens ?? 0)

  return (
    <button
      onClick={() => onNavigate(entry.sessionId)}
      className={`w-full text-left rounded-lg border ${cardStyle} px-3 py-2.5 space-y-1 transition-colors duration-fast cursor-pointer group`}
    >
      {/* Top row: status + query text + timing */}
      <div className="flex items-start gap-2">
        {statusIcon}
        <span className="text-sm font-medium text-text-primary flex-1 leading-snug line-clamp-2 text-left">
          {queryLabel}
        </span>
        <div className="flex items-center gap-1.5 shrink-0 mt-0.5">
          {entry.status === 'running' && <ElapsedTimer startedAt={entry.startedAt} />}
          {entry.elapsedMs !== undefined && entry.status !== 'running' && (
            <span className="font-mono text-2xs text-text-muted tabular-nums">
              {formatElapsed(entry.elapsedMs)}
            </span>
          )}
          <span className="text-2xs text-text-muted">{formatRelativeTime(entry.startedAt)}</span>
        </div>
      </div>

      {/* Sub-row: session name + token usage */}
      <div className="flex items-center gap-1.5 pl-[22px] flex-wrap">
        <MessageSquare size={11} className="text-text-muted shrink-0" />
        <span className="text-xs text-text-muted truncate">{entry.sessionTitle}</span>
        {entry.inputTokens !== undefined && (
          <>
            <span className="text-text-muted/50">·</span>
            <span className="text-xs text-text-muted tabular-nums shrink-0">
              {totalTokens.toLocaleString()} tokens
            </span>
            {entry.outputTokens !== undefined && (
              <span className="text-xs text-text-muted/70 tabular-nums shrink-0">
                ({entry.inputTokens.toLocaleString()} sent · {entry.outputTokens.toLocaleString()}{' '}
                received)
              </span>
            )}
          </>
        )}
      </div>

      {/* Error message */}
      {entry.error && (
        <p className="text-xs text-accent-red pl-[22px] line-clamp-2 text-left">{entry.error}</p>
      )}
    </button>
  )
}

// ─── Filter tabs ───────────────────────────────────────────────────────────────

type FilterTab = 'all' | ActivityStatus

interface FilterTabsProps {
  active: FilterTab
  counts: Record<FilterTab, number>
  onChange: (f: FilterTab) => void
}

function FilterTabs({ active, counts, onChange }: FilterTabsProps) {
  const tabs: { key: FilterTab; label: string; dot?: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'running', label: 'Running', dot: 'bg-accent-orange' },
    { key: 'completed', label: 'Done', dot: 'bg-accent-green' },
    { key: 'error', label: 'Errors', dot: 'bg-accent-red' },
    { key: 'cancelled', label: 'Cancelled' },
  ]

  return (
    <div className="flex items-center gap-1 px-4 py-2 border-b border-border-subtle overflow-x-auto shrink-0">
      {tabs.map(({ key, label, dot }) => {
        const count = counts[key]
        if (key !== 'all' && count === 0) return null
        const isActive = active === key
        return (
          <button
            key={key}
            onClick={() => onChange(key)}
            className={`flex items-center gap-1.5 h-7 px-2.5 rounded-md text-xs font-medium whitespace-nowrap transition-colors duration-fast ${
              isActive
                ? 'bg-surface-active text-text-primary'
                : 'text-text-muted hover:text-text-primary hover:bg-surface-hover'
            }`}
          >
            {dot && (
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${dot} ${key === 'running' ? 'animate-pulse' : ''}`}
              />
            )}
            {label}
            {count > 0 && <span className="text-2xs tabular-nums text-text-muted">{count}</span>}
          </button>
        )
      })}
    </div>
  )
}

// ─── Activity Center ───────────────────────────────────────────────────────────

interface ActivityCenterProps {
  onNavigateToSession: (sessionId: string) => void
}

export function ActivityCenter({ onNavigateToSession }: ActivityCenterProps): JSX.Element {
  const { entries, clearCompleted, clearAll } = useActivityStore()
  const [activeFilter, setActiveFilter] = useState<FilterTab>('all')

  const counts: Record<FilterTab, number> = {
    all: entries.length,
    running: entries.filter((e) => e.status === 'running').length,
    completed: entries.filter((e) => e.status === 'completed').length,
    error: entries.filter((e) => e.status === 'error').length,
    cancelled: entries.filter((e) => e.status === 'cancelled').length,
  }

  const filtered =
    activeFilter === 'all' ? entries : entries.filter((e) => e.status === activeFilter)

  const running = filtered.filter((e) => e.status === 'running')
  const completed = filtered.filter((e) => e.status === 'completed')
  const failed = filtered.filter((e) => e.status === 'error' || e.status === 'cancelled')
  const hasHistory =
    entries.filter(
      (e) => e.status === 'completed' || e.status === 'cancelled' || e.status === 'error'
    ).length > 0

  return (
    <div className="flex flex-col flex-1 min-w-0 h-full bg-surface-base overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between h-12 px-4 border-b border-border-subtle shrink-0">
        <div className="flex items-center gap-2">
          <Zap size={16} className="text-text-muted" />
          <span className="text-md font-semibold text-text-primary">Activity</span>
          {counts.running > 0 && (
            <Badge tone="warning" className="tabular-nums">
              {counts.running} running
            </Badge>
          )}
        </div>
        {hasHistory && (
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="xs"
              icon={<Trash2 size={12} />}
              onClick={clearCompleted}
              title="Clear completed and cancelled entries"
            >
              Clear done
            </Button>
            <Button
              variant="ghost"
              size="xs"
              onClick={clearAll}
              className="hover:text-accent-red"
              title="Clear all history (keeps running)"
            >
              Clear all
            </Button>
          </div>
        )}
      </div>

      {/* Filter tabs */}
      <FilterTabs active={activeFilter} counts={counts} onChange={setActiveFilter} />

      {/* Content */}
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-5 custom-scrollbar">
        {/* Empty state */}
        {entries.length === 0 && (
          <EmptyState
            icon={<Clock size={20} />}
            title="No activity yet"
            description="Queries appear here as you chat, across all sessions."
          />
        )}

        {/* Filtered empty state */}
        {entries.length > 0 && filtered.length === 0 && (
          <div className="flex flex-col items-center justify-center h-32 gap-2 text-text-muted">
            <p className="text-sm">No {activeFilter} entries</p>
          </div>
        )}

        {/* In Progress */}
        {running.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-medium text-text-muted flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-accent-orange animate-pulse" />
              In progress · <span className="tabular-nums">{running.length}</span>
            </p>
            <AnimatePresence>
              {running.map((entry) => (
                <motion.div
                  key={entry.id}
                  initial={{ opacity: 0, y: -6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.15 }}
                >
                  <ActivityRow entry={entry} onNavigate={onNavigateToSession} />
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        )}

        {/* Completed */}
        {completed.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-medium text-text-muted flex items-center gap-1.5">
              <CheckCircle2 size={12} className="text-accent-green" />
              Completed · <span className="tabular-nums">{completed.length}</span>
            </p>
            {completed.map((entry) => (
              <ActivityRow key={entry.id} entry={entry} onNavigate={onNavigateToSession} />
            ))}
          </div>
        )}

        {/* Errors & cancelled */}
        {failed.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-medium text-text-muted flex items-center gap-1.5">
              <AlertCircle size={12} className="text-accent-red" />
              Errors &amp; cancelled · <span className="tabular-nums">{failed.length}</span>
            </p>
            {failed.map((entry) => (
              <ActivityRow key={entry.id} entry={entry} onNavigate={onNavigateToSession} />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
