/**
 * BoardRefreshIndicator — status badge showing last refresh, next refresh, and source count.
 */

import { useState, useEffect, useCallback } from 'react'
import { RefreshCw, CheckCircle2, AlertCircle, Clock, Loader2 } from 'lucide-react'

interface RefreshStatus {
  status: string
  lastRefresh?: string
  nextRefresh?: string
}

interface BoardRefreshIndicatorProps {
  boardId: string
  sourceCount: number
  compact?: boolean
}

// Helper to invoke IPC
async function inv<T>(channel: string, args?: unknown): Promise<T | undefined> {
  const res = await (window as Record<string, any>).api.invoke(channel, args)
  if (res && res.ok) return res.data as T
  return undefined
}

export function BoardRefreshIndicator({
  boardId,
  sourceCount,
  compact = false,
}: BoardRefreshIndicatorProps): JSX.Element {
  const [status, setStatus] = useState<RefreshStatus | null>(null)
  const [isRefreshing, setIsRefreshing] = useState(false)

  const loadStatus = useCallback(async () => {
    const result = await inv<RefreshStatus>('board-refresh:status', { boardId })
    if (result) setStatus(result)
  }, [boardId])

  useEffect(() => {
    loadStatus()
    const interval = setInterval(loadStatus, 30_000) // Poll every 30s
    return () => clearInterval(interval)
  }, [loadStatus])

  // Listen for refresh events
  useEffect(() => {
    const api = (window as Record<string, any>).api
    const handleComplete = (data: { boardId: string; status: string }): void => {
      if (data.boardId === boardId) {
        setIsRefreshing(false)
        loadStatus()
      }
    }
    const handleProgress = (data: { boardId: string }): void => {
      if (data.boardId === boardId) {
        setIsRefreshing(true)
      }
    }

    api?.on?.('board:refresh-complete', handleComplete)
    api?.on?.('board:refresh-progress', handleProgress)

    return () => {
      api?.off?.('board:refresh-complete', handleComplete)
      api?.off?.('board:refresh-progress', handleProgress)
    }
  }, [boardId, loadStatus])

  const handleManualRefresh = async (): Promise<void> => {
    setIsRefreshing(true)
    await inv('board-refresh:trigger', { boardId })
  }

  const formatTimeAgo = (isoString?: string): string => {
    if (!isoString) return 'Never'
    const diff = Date.now() - new Date(isoString).getTime()
    if (diff < 60_000) return 'Just now'
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
    return `${Math.floor(diff / 86_400_000)}d ago`
  }

  const formatTimeUntil = (isoString?: string): string => {
    if (!isoString) return ''
    const diff = new Date(isoString).getTime() - Date.now()
    if (diff <= 0) return 'Now'
    if (diff < 60_000) return 'in <1m'
    if (diff < 3_600_000) return `in ${Math.floor(diff / 60_000)}m`
    return `in ${Math.floor(diff / 3_600_000)}h`
  }

  const statusIcon = isRefreshing ? (
    <Loader2 className="h-3.5 w-3.5 animate-spin text-accent-blue" />
  ) : status?.status === 'success' ? (
    <CheckCircle2 className="h-3.5 w-3.5 text-accent-green" />
  ) : status?.status === 'error' ? (
    <AlertCircle className="h-3.5 w-3.5 text-accent-red" />
  ) : (
    <Clock className="h-3.5 w-3.5 text-text-muted" />
  )

  if (compact) {
    return (
      <button
        className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-text-muted tabular-nums transition-colors duration-fast hover:bg-surface-hover hover:text-text-primary"
        onClick={handleManualRefresh}
        disabled={isRefreshing}
        title={`Last refresh: ${formatTimeAgo(status?.lastRefresh)}. Click to refresh manually.`}
      >
        {isRefreshing ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <RefreshCw className="h-3.5 w-3.5" />
        )}
        {formatTimeAgo(status?.lastRefresh)}
      </button>
    )
  }

  return (
    <div className="flex items-center gap-2.5 rounded-lg border border-border-subtle bg-surface-raised px-4 py-2 text-xs tabular-nums">
      {statusIcon}
      <span className="text-text-secondary">
        {isRefreshing ? 'Refreshing…' : `Last refresh: ${formatTimeAgo(status?.lastRefresh)}`}
      </span>
      {status?.nextRefresh && (
        <>
          <span className="text-text-muted">·</span>
          <span className="text-text-muted">Next: {formatTimeUntil(status.nextRefresh)}</span>
        </>
      )}
      <span className="text-text-muted">·</span>
      <span className="text-text-muted">
        {sourceCount} source{sourceCount !== 1 ? 's' : ''}
      </span>
      <button
        className="ml-auto flex items-center gap-1.5 h-6 rounded-md px-2 text-text-secondary transition-colors duration-fast hover:bg-surface-hover hover:text-text-primary disabled:opacity-50"
        onClick={handleManualRefresh}
        disabled={isRefreshing}
      >
        <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
        Refresh
      </button>
    </div>
  )
}
