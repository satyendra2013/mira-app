/**
 * Usage Dashboard — Cost & token tracking view.
 * Follows MIRA_MONITORING_V1_PLAN.md sections 5A-5D.
 * Full-width, compact design aligned with MIRA theme.
 */

import { useEffect, useCallback, useRef, useState } from 'react'
import {
  DollarSign,
  MessageSquare,
  Coins,
  TrendingUp,
  ArrowLeft,
  Download,
  ChevronDown,
  Settings,
  Plus,
  Trash2,
  Zap,
  LayoutDashboard,
  ClipboardCheck,
  Terminal,
  Bot,
  Wrench,
  Circle,
  Lightbulb,
  type LucideIcon,
} from 'lucide-react'
import { clsx } from 'clsx'
import { useUsageStore, type UsagePeriod } from '../store/usageStore'
import { getPlotTheme, tokenColor } from '../lib/plot-theme'

// ─── Helpers ──────────────────────────────────────────────────────────────────

function formatCost(cost: number): string {
  if (cost === 0) return '$0.00'
  if (cost < 0.005) return `$${cost.toFixed(4)}`
  return `$${cost.toFixed(4)}`
}

function formatTokens(tokens: number): string {
  if (tokens === 0) return '0'
  if (tokens < 1000) return String(tokens)
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(1)}K`
  return `${(tokens / 1_000_000).toFixed(1)}M`
}

function formatRelativeDate(timestamp: number): string {
  const diff = Date.now() - timestamp
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days === 1) return 'yesterday'
  if (days < 7) return `${days}d ago`
  return new Date(timestamp).toLocaleDateString()
}

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
}

function formatLatency(ms: number): string {
  if (!ms || ms === 0) return '—'
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

function formatDateLabel(dateStr: string): string {
  const d = new Date(dateStr + 'T00:00:00')
  const today = new Date()
  const yesterday = new Date(today)
  yesterday.setDate(yesterday.getDate() - 1)
  if (d.toDateString() === today.toDateString()) return 'Today'
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday'
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })
}

const FEATURE_LABELS: Record<string, string> = {
  chat: 'Chat',
  workflow: 'Workflows',
  boards: 'Boards',
  evals: 'Evals',
  repl: 'REPL',
  agent: 'Agent',
  skill: 'Skill',
}

const FEATURE_ICONS: Record<string, LucideIcon> = {
  chat: MessageSquare,
  workflow: Zap,
  boards: LayoutDashboard,
  evals: ClipboardCheck,
  repl: Terminal,
  agent: Bot,
  skill: Wrench,
}

const FEATURE_COLORS_TW: Record<string, string> = {
  chat: 'bg-accent-blue',
  workflow: 'bg-accent-purple',
  boards: 'bg-accent-green',
  evals: 'bg-accent-orange',
  repl: 'bg-accent-blue',
  agent: 'bg-accent-red',
  skill: 'bg-accent-orange',
}

const PERIOD_LABELS: Record<UsagePeriod, string> = {
  today: 'Today',
  week: 'This Week',
  month: 'This Month',
}

// ─── Plotly Chart Wrapper ─────────────────────────────────────────────────────

function PlotlyChart({
  data,
  layout,
  height = 200,
}: {
  data: any[]
  layout?: any
  height?: number
}) {
  const containerRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!containerRef.current) return
    import('plotly.js-dist-min').then((Plotly) => {
      if (!containerRef.current) return
      const pt = getPlotTheme()
      const mergedLayout = {
        margin: { t: 6, r: 10, b: 26, l: 42 },
        paper_bgcolor: 'transparent',
        plot_bgcolor: 'transparent',
        font: { family: "'Inter Variable', system-ui, sans-serif", color: pt.muted, size: 10 },
        showlegend: false,
        bargap: 0.3,
        ...layout,
        xaxis: {
          gridcolor: pt.grid,
          linecolor: pt.axis,
          zeroline: false,
          ...layout?.xaxis,
        },
        yaxis: {
          gridcolor: pt.grid,
          linecolor: pt.axis,
          zeroline: false,
          ...layout?.yaxis,
        },
      }
      Plotly.newPlot(containerRef.current, data, mergedLayout, {
        responsive: true,
        displayModeBar: 'hover',
        staticPlot: false,
        modeBarButtonsToRemove: ['lasso2d', 'select2d', 'toImage'],
        displaylogo: false,
        modeBarPosition: 'top-right',
      })
    })

    return () => {
      if (containerRef.current) {
        import('plotly.js-dist-min').then((Plotly) => {
          if (containerRef.current) Plotly.purge(containerRef.current)
        })
      }
    }
  }, [data, layout])

  return <div ref={containerRef} style={{ width: '100%', height: `${height}px` }} />
}

// ─── 5A: Summary View ─────────────────────────────────────────────────────────

function SummaryView() {
  const { summary, period, dailyTrend, byFeature, byModel, recentEvents, navigateTo } =
    useUsageStore()
  if (!summary) return null

  const avgDailyCost =
    dailyTrend.length > 0 ? dailyTrend.reduce((s, d) => s + d.cost, 0) / dailyTrend.length : 0

  return (
    <div className="flex flex-col h-full">
      {/* Top cards row */}
      <div className="grid grid-cols-4 gap-2 mb-3">
        {[
          {
            label: `Spend ${PERIOD_LABELS[period].toLowerCase()}`,
            value: formatCost(summary.totalCost),
            icon: <DollarSign size={13} />,
            change: summary.changeVsPrev,
          },
          {
            label: 'Messages Sent',
            value: String(summary.totalQueries),
            icon: <MessageSquare size={13} />,
            change: null,
          },
          {
            label: 'Tokens Processed',
            value: formatTokens(summary.totalTokens),
            icon: <Coins size={13} />,
            change: null,
          },
          {
            label: 'Avg Cost / Message',
            value: formatCost(summary.avgCostPerQuery),
            icon: <TrendingUp size={13} />,
            change: null,
          },
        ].map((card) => (
          <div
            key={card.label}
            className="bg-surface-raised border border-border-subtle rounded px-3 py-2"
          >
            <div className="flex items-center gap-1.5 text-text-muted">
              {card.icon}
              <span className="text-2xs leading-none">{card.label}</span>
            </div>
            <div className="text-base font-semibold text-text-primary mt-1">{card.value}</div>
            {card.change !== null && card.change !== 0 && (
              <span
                className={clsx(
                  'text-2xs',
                  card.change > 0 ? 'text-accent-red' : 'text-accent-green'
                )}
              >
                {card.change > 0 ? '↑' : '↓'}
                {Math.abs(card.change)}% vs prev
              </span>
            )}
          </div>
        ))}
      </div>

      {/* Daily spend chart — "How much are you spending each day?" */}
      {dailyTrend.length > 0 && (
        <div className="bg-surface-raised border border-border-subtle rounded px-3 py-2 mb-3">
          <div className="flex items-baseline justify-between">
            <h3 className="text-xs font-medium text-text-primary">
              How much are you spending each day?
            </h3>
            <span className="text-2xs text-text-muted">
              Your average is {formatCost(avgDailyCost)}/day
            </span>
          </div>
          <PlotlyChart
            height={220}
            data={[
              {
                x: dailyTrend.map((d) => formatDateLabel(d.date)),
                y: dailyTrend.map((d) => d.cost),
                type: 'bar',
                marker: {
                  color: tokenColor('accent-blue', 0.8),
                  line: { color: tokenColor('accent-blue'), width: 1 },
                },
                hovertemplate: '<b>%{x}</b><br>Spent: $%{y:.2f}<extra></extra>',
              },
            ]}
            layout={{
              xaxis: { type: 'category' },
              yaxis: { tickprefix: '$', tickformat: '.2f' },
              shapes: [
                {
                  type: 'line',
                  x0: -0.5,
                  x1: dailyTrend.length - 0.5,
                  y0: avgDailyCost,
                  y1: avgDailyCost,
                  xref: 'x',
                  yref: 'y',
                  line: { color: tokenColor('accent-orange'), width: 1.5, dash: 'dash' },
                },
              ],
              annotations: [
                {
                  x: dailyTrend.length - 1,
                  y: avgDailyCost,
                  xref: 'x',
                  yref: 'y',
                  text: 'avg',
                  showarrow: false,
                  font: { size: 9, color: tokenColor('accent-orange') },
                  xanchor: 'left',
                  xshift: 4,
                },
              ],
            }}
          />
        </div>
      )}

      {/* Middle row: Feature + Model breakdown side by side */}
      <div className="grid grid-cols-2 gap-2 mb-3">
        {/* "Where is your spend going?" */}
        <div className="bg-surface-raised border border-border-subtle rounded px-3 py-2">
          <h3 className="text-xs font-medium text-text-primary mb-1.5">
            Where is your spend going?
          </h3>
          {byFeature.length > 0 ? (
            <div className="space-y-1">
              {byFeature.map((entry) => (
                <button
                  key={entry.key}
                  onClick={() => navigateTo('feature-detail', { feature: entry.key })}
                  className="w-full flex items-center gap-2 py-1 px-1.5 rounded hover:bg-surface-overlay transition-colors text-left"
                >
                  <div
                    className={clsx(
                      'w-2 h-2 rounded-sm shrink-0',
                      FEATURE_COLORS_TW[entry.key] || 'bg-text-muted/40'
                    )}
                  />
                  <span className="text-xs text-text-primary flex-1">
                    {FEATURE_LABELS[entry.key] || entry.key}
                  </span>
                  <div className="w-14 h-1.5 bg-surface-overlay rounded-full overflow-hidden">
                    <div
                      className={clsx(
                        'h-full rounded-full',
                        FEATURE_COLORS_TW[entry.key] || 'bg-text-muted/40'
                      )}
                      style={{ width: `${Math.max(entry.pct, 5)}%` }}
                    />
                  </div>
                  <span className="text-xs font-medium text-text-primary w-11 text-right">
                    {formatCost(entry.cost)}
                  </span>
                  <span className="text-2xs text-text-muted w-7 text-right">{entry.pct}%</span>
                </button>
              ))}
              <p className="text-2xs text-text-muted mt-1 opacity-50">
                Click any feature to see detailed breakdown
              </p>
            </div>
          ) : (
            <p className="text-xs text-text-muted py-2">No feature data yet</p>
          )}
        </div>

        {/* "Which models cost the most?" */}
        <div className="bg-surface-raised border border-border-subtle rounded px-3 py-2">
          <h3 className="text-xs font-medium text-text-primary mb-0.5">
            Which models cost the most?
          </h3>
          {byModel.length > 0 ? (
            <>
              {byModel[0] && (
                <p className="text-2xs text-text-muted mb-1.5">
                  {byModel.reduce((s, m) => s + m.cost, 0) > 0
                    ? `${Math.round((byModel[0].cost / byModel.reduce((s, m) => s + m.cost, 0)) * 100)}¢ of every $1 goes to ${byModel[0].key.split('/').pop()?.replace(/^eu\./, '') || byModel[0].key}`
                    : ''}
                </p>
              )}
              <div className="space-y-1">
                {byModel.map((entry) => {
                  const name = entry.key.split('/').pop()?.replace(/^eu\./, '') || entry.key
                  const isLocal = entry.key.includes('ollama') || entry.cost === 0
                  return (
                    <div key={entry.key} className="flex items-center gap-2 py-0.5 px-1">
                      <span className="text-xs text-text-primary flex-1 truncate" title={entry.key}>
                        {name}
                      </span>
                      <div className="w-14 h-1.5 bg-surface-overlay rounded-full overflow-hidden">
                        <div
                          className="h-full bg-accent-blue rounded-full"
                          style={{ width: `${Math.max(entry.pct, 5)}%` }}
                        />
                      </div>
                      <span className="text-xs font-medium text-text-primary w-11 text-right">
                        {isLocal ? 'FREE' : formatCost(entry.cost)}
                      </span>
                    </div>
                  )
                })}
              </div>
            </>
          ) : (
            <p className="text-xs text-text-muted py-2">No model data yet</p>
          )}
        </div>
      </div>

      {/* 5D: Activity Feed — "What just happened" (always at bottom) */}
      {recentEvents.length > 0 && (
        <div className="bg-surface-raised border border-border-subtle rounded px-3 py-2 flex-1 min-h-0">
          <h3 className="text-xs font-medium text-text-primary mb-1">What just happened</h3>
          <div className="overflow-y-auto" style={{ maxHeight: '140px' }}>
            {recentEvents.slice(0, 10).map((event) => (
              <div key={event.id} className="flex items-center gap-2 text-xs py-0.5 px-0.5">
                <span className="text-text-muted w-9 shrink-0 text-2xs">
                  {formatTime(event.timestamp)}
                </span>
                <span className="shrink-0 text-text-muted">
                  {(() => {
                    const Icon = FEATURE_ICONS[event.feature] ?? Circle
                    return <Icon size={12} aria-label={FEATURE_LABELS[event.feature]} />
                  })()}
                </span>
                <span className="text-text-primary flex-1 truncate">
                  {event.modelId.split('/').pop()?.replace(/^eu\./, '') || event.modelId}
                </span>
                <span className="text-text-muted shrink-0 text-2xs">
                  {formatTokens(event.totalTokens)} tok
                </span>
                <span className="font-medium text-accent-blue shrink-0 w-10 text-right text-2xs">
                  {formatCost(event.cost)}
                </span>
                <span className="text-text-muted shrink-0 w-8 text-right text-2xs">
                  {formatLatency(event.latencyMs)}
                </span>
              </div>
            ))}
          </div>
          {summary && (
            <div className="border-t border-border-subtle mt-1 pt-1">
              <span className="text-2xs text-text-muted">
                Running total {PERIOD_LABELS[period].toLowerCase()}:{' '}
                <span className="text-text-primary font-medium">
                  {formatCost(summary.totalCost)}
                </span>{' '}
                across {summary.totalQueries} messages
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ─── 5B: Feature Detail View (Drill-Down) ────────────────────────────────────

function FeatureDetailView() {
  const { selectedFeature, sessionCosts, byFeature, goBack, navigateTo, period } = useUsageStore()
  if (!selectedFeature) return null

  const featureData = byFeature.find((f) => f.key === selectedFeature)
  const featureLabel = FEATURE_LABELS[selectedFeature] || selectedFeature

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-2 mb-2">
        <button onClick={goBack} className="p-1 rounded hover:bg-surface-overlay text-text-muted">
          <ArrowLeft size={14} />
        </button>
        <h2 className="text-sm font-semibold text-text-primary">
          {featureLabel} — Your Conversations
        </h2>
      </div>

      {/* Summary text */}
      {featureData && (
        <p className="text-xs text-text-muted mb-3">
          You spent{' '}
          <span className="text-text-primary font-medium">{formatCost(featureData.cost)}</span> on{' '}
          {featureLabel.replace(/[^\w\s]/g, '').trim()} {PERIOD_LABELS[period].toLowerCase()} across{' '}
          <span className="text-text-primary font-medium">{featureData.queries} messages</span>.
          {featureData.queries > 0 && (
            <>
              {' '}
              Each message costs you about{' '}
              <span className="text-text-primary font-medium">
                {formatCost(featureData.cost / featureData.queries)}
              </span>{' '}
              on average.
            </>
          )}
        </p>
      )}

      {/* "Which conversations cost the most?" table */}
      <div className="bg-surface-raised border border-border-subtle rounded overflow-hidden flex-1 min-h-0 flex flex-col">
        <div className="px-3 py-2 border-b border-border-subtle shrink-0">
          <h3 className="text-xs font-medium text-text-primary">
            Which conversations cost the most?
          </h3>
        </div>
        <div className="overflow-y-auto flex-1">
          {sessionCosts.length > 0 ? (
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-surface-raised">
                <tr className="border-b border-border-subtle text-text-muted text-2xs">
                  <th className="text-left px-3 py-1.5 font-normal">Session</th>
                  <th className="text-left px-3 py-1.5 font-normal">When</th>
                  <th className="text-right px-3 py-1.5 font-normal">Messages</th>
                  <th className="text-right px-3 py-1.5 font-normal">Tokens</th>
                  <th className="text-right px-3 py-1.5 font-normal">Cost</th>
                </tr>
              </thead>
              <tbody>
                {sessionCosts.map((session) => (
                  <tr
                    key={session.sessionId}
                    onClick={() =>
                      navigateTo('session-detail', {
                        sessionId: session.sessionId,
                        feature: selectedFeature,
                      })
                    }
                    className="border-b border-border-subtle hover:bg-surface-overlay cursor-pointer transition-colors"
                  >
                    <td className="px-3 py-2">
                      <div className="text-text-primary font-medium">
                        {session.sessionName || session.sessionId.slice(0, 12)}
                      </div>
                      <div className="text-2xs text-text-muted font-mono mt-0.5">
                        {session.sessionId.slice(0, 12)}
                      </div>
                    </td>
                    <td className="px-3 py-2 text-text-muted">
                      {formatRelativeDate(session.date)}
                    </td>
                    <td className="px-3 py-2 text-right text-text-muted">{session.messages}</td>
                    <td className="px-3 py-2 text-right text-text-muted">
                      {formatTokens(session.tokens)}
                    </td>
                    <td className="px-3 py-2 text-right font-semibold text-accent-blue">
                      {formatCost(session.cost)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="px-3 py-6 text-center text-xs text-text-muted">
              No sessions found for this period
            </div>
          )}
        </div>
      </div>

      <p className="text-2xs text-text-muted mt-1.5 opacity-50">
        Click any row to see message-by-message breakdown ↓
      </p>
    </div>
  )
}

// ─── 5C: Session Detail View (Message-Level Breakdown) ────────────────────────

function SessionDetailView() {
  const { selectedSessionId, sessionDetail, sessionCosts, goBack } = useUsageStore()
  if (!selectedSessionId || sessionDetail.length === 0) return null

  const totalCost = sessionDetail.reduce((s, m) => s + m.cost, 0)
  const totalTokens = sessionDetail.reduce((s, m) => s + m.inputTokens + m.outputTokens, 0)
  const avgCost = totalCost / sessionDetail.length
  const duration =
    sessionDetail.length > 1
      ? Math.round(
          (sessionDetail[sessionDetail.length - 1].timestamp - sessionDetail[0].timestamp) / 60000
        )
      : 0

  // Resolve session display name from sessionCosts (which has enriched names)
  const sessionInfo = sessionCosts.find((s) => s.sessionId === selectedSessionId)
  const sessionTitle = sessionInfo?.sessionName || selectedSessionId.slice(0, 16)

  const chartData = [
    {
      x: sessionDetail.map((m, i) => {
        const snippet = m.messageSnippet ? m.messageSnippet.slice(0, 20) : ''
        return snippet ? `#${i + 1}: ${snippet}` : `#${i + 1}`
      }),
      y: sessionDetail.map((m) => m.cost),
      type: 'bar',
      marker: {
        color: sessionDetail.map((m) =>
          m.cost > avgCost * 2 ? tokenColor('accent-red', 0.8) : tokenColor('accent-blue', 0.8)
        ),
        line: {
          color: sessionDetail.map((m) =>
            m.cost > avgCost * 2 ? tokenColor('accent-red') : tokenColor('accent-blue')
          ),
          width: 1,
        },
      },
      hovertemplate: sessionDetail.map((m, i) => {
        const snippet = m.messageSnippet || `Message #${i + 1}`
        return `<b>${snippet}</b><br>Cost: $%{y:.4f}<br>Tokens sent: ${formatTokens(m.inputTokens)}<br>Tokens received: ${formatTokens(m.outputTokens)}<extra></extra>`
      }),
      customdata: sessionDetail.map((m) => [
        formatTokens(m.inputTokens),
        formatTokens(m.outputTokens),
      ]),
    },
  ]

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-2 mb-1">
        <button onClick={goBack} className="p-1 rounded hover:bg-surface-overlay text-text-muted">
          <ArrowLeft size={14} />
        </button>
        <div>
          <h2 className="text-sm font-semibold text-text-primary">{sessionTitle}</h2>
          <span className="text-2xs text-text-muted font-mono">{selectedSessionId}</span>
        </div>
      </div>

      {/* Summary sentence */}
      <p className="text-xs text-text-muted mb-3">
        This conversation cost{' '}
        <span className="text-text-primary font-medium">{formatCost(totalCost)}</span> over{' '}
        <span className="text-text-primary font-medium">{sessionDetail.length} messages</span>
        {duration > 0 && <> in {duration} minutes</>}. You used{' '}
        <span className="text-text-primary font-medium">{formatTokens(totalTokens)} tokens</span>{' '}
        total.
      </p>

      {/* "How did cost grow during this conversation?" chart */}
      <div className="bg-surface-raised border border-border-subtle rounded px-3 py-2 mb-3">
        <div className="flex items-baseline justify-between">
          <h3 className="text-xs font-medium text-text-primary">
            How did cost grow during this conversation?
          </h3>
          <span className="text-2xs text-text-muted">
            Each bar = one message. Red bars are 2× above average.
          </span>
        </div>
        <PlotlyChart
          height={200}
          data={chartData}
          layout={{
            xaxis: {
              type: 'category',
              title: { text: 'Message #', font: { size: 9 } },
            },
            yaxis: { tickprefix: '$', tickformat: '.3f' },
          }}
        />
        <p className="flex items-start gap-1.5 text-2xs text-text-muted mt-1">
          <Lightbulb size={12} className="shrink-0 mt-px" />
          Later messages cost more because the conversation history grows. Starting a new session
          resets this.
        </p>
      </div>

      {/* Message-by-Message Details table */}
      <div className="bg-surface-raised border border-border-subtle rounded overflow-hidden flex-1 min-h-0 flex flex-col">
        <div className="px-3 py-1.5 border-b border-border-subtle shrink-0">
          <h3 className="text-xs font-medium text-text-primary">Message-by-Message Details</h3>
        </div>
        <div className="overflow-y-auto flex-1">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-surface-raised">
              <tr className="border-b border-border-subtle text-text-muted text-2xs">
                <th className="text-left px-3 py-1 font-normal w-7">#</th>
                <th className="text-left px-3 py-1 font-normal">Question</th>
                <th className="text-left px-3 py-1 font-normal">Time</th>
                <th className="text-left px-3 py-1 font-normal">Model</th>
                <th className="text-right px-3 py-1 font-normal">Sent</th>
                <th className="text-right px-3 py-1 font-normal">Received</th>
                <th className="text-right px-3 py-1 font-normal">Cost</th>
                <th className="text-right px-3 py-1 font-normal">Speed</th>
              </tr>
            </thead>
            <tbody>
              {sessionDetail.map((msg, i) => {
                const isExpensive = msg.cost > avgCost * 2
                return (
                  <tr
                    key={i}
                    className={clsx(
                      'border-b border-border-subtle',
                      isExpensive && 'bg-accent-red/5'
                    )}
                  >
                    <td className="px-3 py-1.5 text-text-muted">{i + 1}</td>
                    <td
                      className="px-3 py-1.5 text-text-primary truncate max-w-[200px]"
                      title={msg.messageSnippet || ''}
                    >
                      {msg.messageSnippet || '—'}
                    </td>
                    <td className="px-3 py-1.5 text-text-muted">{formatTime(msg.timestamp)}</td>
                    <td className="px-3 py-1.5 text-text-primary truncate max-w-[140px]">
                      {msg.modelId.split('/').pop()?.replace(/^eu\./, '') || msg.modelId}
                    </td>
                    <td className="px-3 py-1.5 text-right text-text-muted">
                      {formatTokens(msg.inputTokens)}
                    </td>
                    <td className="px-3 py-1.5 text-right text-text-muted">
                      {formatTokens(msg.outputTokens)}
                    </td>
                    <td
                      className={clsx(
                        'px-3 py-1.5 text-right font-medium',
                        isExpensive ? 'text-accent-red' : 'text-accent-blue'
                      )}
                    >
                      {formatCost(msg.cost)}
                    </td>
                    <td className="px-3 py-1.5 text-right text-text-muted">
                      {formatLatency(msg.latencyMs)}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

// ─── Empty State ──────────────────────────────────────────────────────────────

function EmptyState() {
  return (
    <div className="flex flex-col items-center justify-center h-full text-center">
      <DollarSign size={28} className="text-text-muted mb-2 opacity-30" />
      <h3 className="text-xs font-medium text-text-primary mb-1">No usage data yet</h3>
      <p className="text-xs text-text-muted max-w-xs">
        Start using MIRA to see your usage stats here
      </p>
    </div>
  )
}

// ─── Pricing Configuration View ──────────────────────────────────────────────

interface PricingEntry {
  provider: string
  modelId: string
  inputPer1m: number
  outputPer1m: number
}

// Known providers — matches what users can configure in Settings
const AVAILABLE_PROVIDERS = ['bedrock', 'anthropic', 'openai', 'ollama'] as const

function PricingView(): JSX.Element {
  const { goBack } = useUsageStore()
  const [pricing, setPricing] = useState<PricingEntry[]>([])
  const [usedModels, setUsedModels] = useState<{ provider: string; modelId: string }[]>([])
  const [loading, setLoading] = useState(true)
  const [editRow, setEditRow] = useState<PricingEntry | null>(null)
  const [showAdd, setShowAdd] = useState(false)
  const [newEntry, setNewEntry] = useState<PricingEntry>({
    provider: 'bedrock',
    modelId: '',
    inputPer1m: 0,
    outputPer1m: 0,
  })

  const loadData = useCallback(async () => {
    setLoading(true)
    try {
      const [pricingRes, modelsRes] = await Promise.all([
        window.api.invoke('usage:list-model-pricing', {}),
        window.api.invoke('usage:list-used-models', {}),
      ])
      if (pricingRes.ok) setPricing(pricingRes.data)
      if (modelsRes.ok) setUsedModels(modelsRes.data)
    } catch {
      /* ignore */
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    loadData()
  }, [loadData])

  const handleSave = async (entry: PricingEntry): Promise<void> => {
    await window.api.invoke('usage:upsert-model-pricing', {
      provider: entry.provider,
      modelId: entry.modelId,
      inputPer1m: entry.inputPer1m,
      outputPer1m: entry.outputPer1m,
    })
    setEditRow(null)
    await loadData()
  }

  const handleDelete = async (provider: string, modelId: string): Promise<void> => {
    await window.api.invoke('usage:delete-model-pricing', { provider, modelId })
    await loadData()
  }

  const handleAdd = async (): Promise<void> => {
    if (!newEntry.provider || !newEntry.modelId) return
    await handleSave(newEntry)
    setNewEntry({ provider: '', modelId: '', inputPer1m: 0, outputPer1m: 0 })
    setShowAdd(false)
  }

  // Models used but not yet configured
  const unconfiguredModels = usedModels.filter(
    (m) => !pricing.some((p) => p.provider === m.provider && p.modelId === m.modelId)
  )

  return (
    <div className="space-y-3">
      {/* Back + title */}
      <div className="flex items-center gap-2">
        <button
          onClick={goBack}
          className="p-1 rounded hover:bg-surface-overlay text-text-muted hover:text-text-primary transition-colors"
        >
          <ArrowLeft size={14} />
        </button>
        <h2 className="text-sm font-semibold text-text-primary">Model Pricing Configuration</h2>
      </div>

      <p className="text-xs text-text-muted">
        Configure cost per 1M tokens for each model. These rates are used to calculate your usage
        costs. Models without custom pricing use built-in defaults.
      </p>

      {/* Unconfigured models hint */}
      {unconfiguredModels.length > 0 && (
        <div className="bg-surface-overlay border border-border-subtle rounded p-2">
          <p className="text-2xs text-text-muted mb-1.5">
            Models you&apos;ve used without custom pricing (using defaults):
          </p>
          <div className="flex flex-wrap gap-1.5">
            {unconfiguredModels.map((m) => (
              <button
                key={`${m.provider}:${m.modelId}`}
                onClick={() => {
                  setNewEntry({
                    provider: m.provider,
                    modelId: m.modelId,
                    inputPer1m: 0,
                    outputPer1m: 0,
                  })
                  setShowAdd(true)
                }}
                className="text-2xs px-2 py-1 bg-surface-base border border-border-subtle rounded hover:bg-surface-overlay transition-colors text-text-primary"
              >
                {m.provider}:{m.modelId}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Add new row */}
      {!showAdd && (
        <button
          onClick={() => setShowAdd(true)}
          className="flex items-center gap-1 text-xs text-accent hover:text-accent-hover transition-colors font-medium"
        >
          <Plus size={14} /> Add custom pricing
        </button>
      )}

      {showAdd && (
        <div className="rounded-xl border border-border-subtle bg-surface-base overflow-hidden">
          <div className="px-4 py-3 border-b border-border-subtle bg-surface-overlay/40">
            <p className="text-xs font-semibold text-text-primary">Add Model Pricing</p>
          </div>
          <div className="p-4 space-y-4">
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-text-secondary uppercase tracking-wide">
                Provider
              </label>
              <select
                value={newEntry.provider}
                onChange={(e) => setNewEntry({ ...newEntry, provider: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-border-subtle bg-surface-overlay text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-blue"
              >
                {AVAILABLE_PROVIDERS.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <label className="block text-xs font-semibold text-text-secondary uppercase tracking-wide">
                Model ID
              </label>
              <input
                type="text"
                placeholder="e.g. claude-sonnet-4-20250514"
                value={newEntry.modelId}
                onChange={(e) => setNewEntry({ ...newEntry, modelId: e.target.value })}
                className="w-full px-3 py-2 rounded-lg border border-border-subtle bg-surface-overlay text-sm text-text-primary font-mono placeholder-text-muted focus:outline-none focus:ring-1 focus:ring-accent-blue"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-text-secondary uppercase tracking-wide">
                  Input Cost ($/1M tokens)
                </label>
                <input
                  type="number"
                  step="0.01"
                  placeholder="e.g. 3.00"
                  value={newEntry.inputPer1m || ''}
                  onChange={(e) =>
                    setNewEntry({ ...newEntry, inputPer1m: parseFloat(e.target.value) || 0 })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-border-subtle bg-surface-overlay text-sm text-text-primary font-mono placeholder-text-muted focus:outline-none focus:ring-1 focus:ring-accent-blue"
                />
              </div>
              <div className="space-y-1.5">
                <label className="block text-xs font-semibold text-text-secondary uppercase tracking-wide">
                  Output Cost ($/1M tokens)
                </label>
                <input
                  type="number"
                  step="0.01"
                  placeholder="e.g. 15.00"
                  value={newEntry.outputPer1m || ''}
                  onChange={(e) =>
                    setNewEntry({ ...newEntry, outputPer1m: parseFloat(e.target.value) || 0 })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-border-subtle bg-surface-overlay text-sm text-text-primary font-mono placeholder-text-muted focus:outline-none focus:ring-1 focus:ring-accent-blue"
                />
              </div>
            </div>
            <div className="flex items-center gap-3 pt-1">
              <button
                onClick={handleAdd}
                className="flex items-center gap-2 px-5 py-2 rounded-xl text-sm font-medium bg-accent-blue hover:bg-accent-blue text-white shadow-sm shadow-accent-blue/30 transition-all"
              >
                Save
              </button>
              <button
                onClick={() => setShowAdd(false)}
                className="flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium text-text-muted hover:text-text-primary border border-border-subtle hover:bg-surface-overlay transition-all"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pricing table */}
      {loading && <div className="text-xs text-text-muted animate-pulse">Loading...</div>}

      {!loading && pricing.length === 0 && (
        <div className="text-xs text-text-muted py-4 text-center">
          No custom pricing configured. Default rates will be used.
        </div>
      )}

      {!loading && pricing.length > 0 && (
        <div className="rounded-xl border border-border-subtle bg-surface-base overflow-hidden">
          <table className="w-full text-sm">
            <thead className="bg-surface-overlay">
              <tr className="text-text-muted text-left">
                <th className="px-3 py-2 font-medium">Provider</th>
                <th className="px-3 py-2 font-medium">Model</th>
                <th className="px-3 py-2 font-medium text-right">Input ($/1M tokens)</th>
                <th className="px-3 py-2 font-medium text-right">Output ($/1M tokens)</th>
                <th className="px-3 py-2 font-medium text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {pricing.map((entry) => {
                const isEditing =
                  editRow?.provider === entry.provider && editRow?.modelId === entry.modelId
                return (
                  <tr
                    key={`${entry.provider}:${entry.modelId}`}
                    className="border-t border-border-subtle hover:bg-surface-overlay/50"
                  >
                    <td className="px-3 py-2 text-text-primary font-mono">{entry.provider}</td>
                    <td className="px-3 py-2 text-text-primary font-mono">{entry.modelId}</td>
                    <td className="px-3 py-2 text-right">
                      {isEditing ? (
                        <input
                          type="number"
                          step="0.01"
                          value={editRow.inputPer1m}
                          onChange={(e) =>
                            setEditRow({ ...editRow, inputPer1m: parseFloat(e.target.value) || 0 })
                          }
                          className="w-24 px-2 py-1 rounded-lg border border-border-subtle bg-surface-overlay text-sm text-text-primary font-mono text-right focus:outline-none focus:ring-1 focus:ring-accent-blue"
                        />
                      ) : (
                        <span className="text-text-primary">${entry.inputPer1m.toFixed(2)}</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {isEditing ? (
                        <input
                          type="number"
                          step="0.01"
                          value={editRow.outputPer1m}
                          onChange={(e) =>
                            setEditRow({ ...editRow, outputPer1m: parseFloat(e.target.value) || 0 })
                          }
                          className="w-24 px-2 py-1 rounded-lg border border-border-subtle bg-surface-overlay text-sm text-text-primary font-mono text-right focus:outline-none focus:ring-1 focus:ring-accent-blue"
                        />
                      ) : (
                        <span className="text-text-primary">${entry.outputPer1m.toFixed(2)}</span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-right">
                      {isEditing ? (
                        <div className="flex gap-2 justify-end">
                          <button
                            onClick={() => handleSave(editRow)}
                            className="px-3 py-1 rounded-lg text-xs font-medium bg-accent-blue hover:bg-accent-blue text-white shadow-sm shadow-accent-blue/30 transition-all"
                          >
                            Save
                          </button>
                          <button
                            onClick={() => setEditRow(null)}
                            className="px-3 py-1 rounded-lg text-xs font-medium text-text-muted hover:text-text-primary border border-border-subtle hover:bg-surface-overlay transition-all"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <div className="flex gap-2 justify-end">
                          <button
                            onClick={() => setEditRow({ ...entry })}
                            className="px-3 py-1 rounded-lg text-xs font-medium text-text-muted hover:text-text-primary border border-border-subtle hover:bg-surface-overlay transition-all"
                          >
                            Edit
                          </button>
                          <button
                            onClick={() => handleDelete(entry.provider, entry.modelId)}
                            className="text-text-muted hover:text-accent-red transition-colors p-0.5"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

// ─── Main Dashboard ───────────────────────────────────────────────────────────

export function UsageDashboard(): JSX.Element {
  const { period, setPeriod, currentView, summary, loading, fetchSummaryData, exportCsv } =
    useUsageStore()

  useEffect(() => {
    fetchSummaryData()
  }, [])

  const handleExport = useCallback(async () => {
    const csv = await exportCsv()
    if (!csv) return
    const blob = new Blob([csv], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `mira-usage-${period}-${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }, [exportCsv, period])

  const isEmpty = !loading && summary && summary.totalQueries === 0

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Header bar */}
      <div className="flex items-center justify-between px-4 py-2 border-b border-border-subtle shrink-0">
        <h1 className="text-xs font-semibold text-text-primary uppercase tracking-wide">Usage</h1>
        <div className="flex items-center gap-2">
          <div className="relative">
            <select
              value={period}
              onChange={(e) => setPeriod(e.target.value as UsagePeriod)}
              className="appearance-none bg-surface-overlay border border-border-subtle rounded px-2 py-0.5 pr-5 text-xs text-text-primary cursor-pointer"
            >
              <option value="today">Today</option>
              <option value="week">This Week</option>
              <option value="month">This Month</option>
            </select>
            <ChevronDown
              size={10}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"
            />
          </div>
          <button
            onClick={handleExport}
            className="flex items-center gap-1 px-2 py-0.5 text-2xs text-text-muted hover:text-text-primary border border-border-subtle rounded hover:bg-surface-overlay transition-colors"
          >
            <Download size={10} />
            Export CSV
          </button>
          <button
            onClick={() => useUsageStore.getState().navigateTo('pricing')}
            className="flex items-center gap-1 px-2 py-0.5 text-2xs text-text-muted hover:text-text-primary border border-border-subtle rounded hover:bg-surface-overlay transition-colors"
            title="Configure model pricing"
          >
            <Settings size={10} />
            Pricing
          </button>
        </div>
      </div>

      {/* Content — fills available space */}
      <div className="flex-1 overflow-y-auto px-4 py-3 min-h-0">
        {loading && !summary && (
          <div className="flex items-center justify-center h-full">
            <div className="animate-pulse text-xs text-text-muted">Loading...</div>
          </div>
        )}

        {isEmpty && <EmptyState />}

        {!isEmpty && currentView === 'summary' && <SummaryView />}
        {currentView === 'feature-detail' && <FeatureDetailView />}
        {currentView === 'session-detail' && <SessionDetailView />}
        {currentView === 'pricing' && <PricingView />}
      </div>
    </div>
  )
}
