/**
 * EvalDashboard — tabbed view with filters.
 *
 * Tab 1 "Conversations" — one card per eval run with filters (profile, date, status).
 * Tab 2 "Eval Health"   — per-eval sparklines & averages.
 */

import { useEffect, useState, useMemo } from 'react'
import {
  TrendingDown,
  TrendingUp,
  Minus,
  Activity,
  ShieldCheck,
  Info,
  MessageSquare,
  BarChart2,
  Filter,
  CalendarDays,
  CheckCircle2,
  XCircle,
  GitCompare,
  Trash2,
} from 'lucide-react'
import { clsx } from 'clsx'
import { useEvalStore } from '../../store/evalStore'
import type { RunSummary, ScoreBreakdown } from '../../../../shared/eval-types'
import { ABCompareTab } from './ABCompareTab'

type DashTab = 'conversations' | 'health' | 'compare'
type DateFilter = 'today' | '7d' | '30d' | 'all'
type StatusFilter = 'all' | 'pass' | 'fail'

function getDateCutoff(filter: DateFilter): number {
  const now = Date.now()
  if (filter === 'today') return new Date().setHours(0, 0, 0, 0)
  if (filter === '7d') return now - 7 * 24 * 60 * 60 * 1000
  if (filter === '30d') return now - 30 * 24 * 60 * 60 * 1000
  return 0
}

function dateLabelFor(d: DateFilter): string {
  if (d === 'today') return 'Today'
  if (d === 'all') return 'All'
  return d
}

function applyFilters(
  list: RunSummary[],
  profileFilter: string,
  dateFilter: DateFilter,
  statusFilter: StatusFilter
): RunSummary[] {
  let result = list
  if (profileFilter === '__none__') {
    result = result.filter(
      (s) =>
        (!s.profileIds || s.profileIds.length === 0) &&
        (s.profileId === null || s.profileId === undefined)
    )
  } else if (profileFilter !== 'all') {
    result = result.filter(
      (s) => s.profileIds?.includes(profileFilter) || s.profileId === profileFilter
    )
  }
  if (dateFilter !== 'all') {
    const cutoff = getDateCutoff(dateFilter)
    result = result.filter((s) => new Date(s.timestamp).getTime() >= cutoff)
  }
  if (statusFilter === 'pass') result = result.filter((s) => s.passed)
  else if (statusFilter === 'fail') result = result.filter((s) => !s.passed)
  return result
}

interface EvalDashboardProps {
  onRunSelect: (runId: string) => void
  onGoToProfiles: () => void
}

export function EvalDashboard({ onRunSelect, onGoToProfiles }: Readonly<EvalDashboardProps>) {
  const {
    results,
    loadResults,
    isLoadingResults,
    lastComplete,
    defs,
    loadDefs,
    runSummaries,
    loadRunSummaries,
    profiles,
    loadProfiles,
    activeProfileIds,
    deleteRun,
  } = useEvalStore()

  const [tab, setTab] = useState<DashTab>('conversations')
  const [profileFilter, setProfileFilter] = useState<string>('all')
  const [dateFilter, setDateFilter] = useState<DateFilter>('all')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')

  useEffect(() => {
    void loadRunSummaries(50)
    void loadResults({ limit: 200 })
    if (defs.length === 0) void loadDefs()
    if (profiles.length === 0) void loadProfiles()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (lastComplete) {
      void loadResults({ limit: 200 })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastComplete])

  const defMap = new Map(defs.map((d) => [d.id, d.name]))
  const profileMap = new Map(profiles.map((p) => [p.id, p.name]))

  // All currently-active profiles and the union of their eval IDs
  const activeProfiles = profiles.filter((p) => activeProfileIds.includes(p.id))
  const profileEvalIds = new Set(activeProfiles.flatMap((p) => p.evals.map((e) => e.evalId)))
  const activeDefsInProfile =
    activeProfiles.length > 0
      ? defs.filter((d) => d.status === 'active' && profileEvalIds.has(d.id))
      : defs.filter((d) => d.status === 'active')

  // ── Filter runSummaries ──────────────────────────────────────────────────
  const filteredSummaries = useMemo(
    () => applyFilters(runSummaries, profileFilter, dateFilter, statusFilter),
    [runSummaries, profileFilter, dateFilter, statusFilter]
  )

  const evalIds = [...new Set(results.map((r) => r.evalId))]
  const hasData = runSummaries.length > 0 || results.length > 0
  const hasActiveFilter = profileFilter !== 'all' || dateFilter !== 'all' || statusFilter !== 'all'
  const clearFilters = () => {
    setProfileFilter('all')
    setDateFilter('all')
    setStatusFilter('all')
  }

  return (
    <div className="flex flex-col h-full bg-surface-base">
      {/* ── Header ── */}
      <div className="flex items-center gap-2 px-5 py-3 border-b border-border-subtle shrink-0">
        <Activity size={16} className="text-accent-blue" />
        <h2 className="text-sm font-semibold text-text-primary">Dashboard</h2>
        {lastComplete && (
          <div
            className={clsx(
              'ml-auto flex items-center gap-1.5 px-2 py-0.5 rounded text-2xs font-medium',
              lastComplete.passed
                ? 'bg-accent-green/15 text-accent-green'
                : 'bg-accent-red/15 text-accent-red'
            )}
          >
            {lastComplete.passed ? '✓' : '✕'} Last run:{' '}
            {(lastComplete.compositeScore * 100).toFixed(0)}%
          </div>
        )}
      </div>

      {/* ── Context banner ── */}
      <ContextBanner
        activeProfiles={activeProfiles}
        activeDefsInProfile={activeDefsInProfile}
        onGoToProfiles={onGoToProfiles}
      />

      {/* ── Tab bar ── */}
      <div className="flex items-center border-b border-border-subtle shrink-0 px-5">
        <TabBtn
          active={tab === 'conversations'}
          icon={<MessageSquare size={12} />}
          label="Conversations"
          count={runSummaries.length}
          onClick={() => setTab('conversations')}
        />
        <TabBtn
          active={tab === 'health'}
          icon={<BarChart2 size={12} />}
          label="Eval Health"
          count={evalIds.length}
          onClick={() => setTab('health')}
        />
        <TabBtn
          active={tab === 'compare'}
          icon={<GitCompare size={12} />}
          label="Compare"
          count={0}
          onClick={() => setTab('compare')}
        />
      </div>

      {/* ── Filter bar (Conversations only) ── */}
      {tab === 'conversations' && (
        <div className="flex items-center gap-2 px-5 py-2 border-b border-border-subtle/50 bg-surface-raised shrink-0 flex-wrap">
          <Filter size={11} className="text-text-muted shrink-0" />

          {/* Profile filter */}
          <div className="flex items-center gap-1">
            <ShieldCheck size={10} className="text-text-muted" />
            <select
              value={profileFilter}
              onChange={(e) => setProfileFilter(e.target.value)}
              className="bg-transparent text-2xs text-text-secondary border border-border-subtle rounded px-1.5 py-0.5 focus:outline-none focus:border-accent-blue cursor-pointer"
            >
              <option value="all">All profiles</option>
              <option value="__none__">No profile</option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>

          {/* Date filter */}
          <div className="flex items-center gap-1">
            <CalendarDays size={10} className="text-text-muted" />
            <div className="flex rounded overflow-hidden border border-border-subtle">
              {(['today', '7d', '30d', 'all'] as DateFilter[]).map((d) => {
                const label = dateLabelFor(d)
                return (
                  <button
                    key={d}
                    type="button"
                    onClick={() => setDateFilter(d)}
                    className={clsx(
                      'px-1.5 py-0.5 text-2xs transition-colors',
                      dateFilter === d
                        ? 'bg-accent-blue text-white'
                        : 'text-text-muted hover:text-text-primary hover:bg-surface-overlay'
                    )}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Status filter */}
          <StatusFilterBtns value={statusFilter} onChange={setStatusFilter} />

          {/* Result count */}
          {hasActiveFilter && (
            <span className="ml-auto text-2xs text-text-muted">
              {filteredSummaries.length} result{filteredSummaries.length === 1 ? '' : 's'}
            </span>
          )}
        </div>
      )}

      {/* ── Body ── */}
      {!hasData &&
        (isLoadingResults ? (
          <div className="flex items-center justify-center h-32 text-xs text-text-muted">
            Loading…
          </div>
        ) : (
          <EmptyState
            onGoToProfiles={onGoToProfiles}
            hasActiveEvals={activeDefsInProfile.length > 0}
          />
        ))}

      {hasData && tab === 'conversations' ? (
        <div className="flex-1 overflow-y-auto px-5 py-3 space-y-2">
          {filteredSummaries.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-40 gap-2 text-text-muted">
              <Filter size={20} className="opacity-30" />
              <div className="text-xs">No conversations match the current filters</div>
              <button
                type="button"
                onClick={clearFilters}
                className="text-2xs text-accent-blue  underline hover:text-accent-blue"
              >
                Clear filters
              </button>
            </div>
          ) : (
            filteredSummaries.map((summary) => {
              let profileEntries: Array<{ id: string; name: string }> | undefined
              if (summary.profileIds?.length) {
                // Only include IDs that resolve to a known profile — stale/deleted
                // profile IDs (e.g. from the V5 backfill migration) are silently dropped.
                const resolved = summary.profileIds
                  .map((id) => ({ id, name: profileMap.get(id) ?? '' }))
                  .filter((e) => e.name !== '')
                profileEntries = resolved.length > 0 ? resolved : undefined
              } else if (summary.profileId && profileMap.has(summary.profileId)) {
                profileEntries = [
                  {
                    id: summary.profileId,
                    name: profileMap.get(summary.profileId)!,
                  },
                ]
              }
              return (
                <RunCard
                  key={summary.runId}
                  summary={summary}
                  profileEntries={profileEntries}
                  onClick={() => onRunSelect(summary.runId)}
                  onDelete={() => void deleteRun(summary.runId)}
                />
              )
            })
          )}
        </div>
      ) : null}

      {hasData && tab === 'health' ? (
        <div className="flex-1 overflow-y-auto px-5 py-3 space-y-2">
          {evalIds.length === 0 ? (
            <div className="flex items-center justify-center h-32 text-xs text-text-muted">
              No eval results yet
            </div>
          ) : (
            evalIds.map((evalId) => {
              const evalResults = results.filter((r) => r.evalId === evalId).slice(0, 20)
              return (
                <EvalTrendRow
                  key={evalId}
                  evalId={evalId}
                  evalName={defMap.get(evalId)}
                  evalResults={evalResults}
                />
              )
            })
          )}
        </div>
      ) : null}

      {tab === 'compare' ? (
        <div className="flex-1 overflow-hidden">
          <ABCompareTab />
        </div>
      ) : null}
    </div>
  )
}

// ─── Tab button ───────────────────────────────────────────────────────────────

interface TabBtnProps {
  active: boolean
  icon: React.ReactNode
  label: string
  count: number
  onClick: () => void
}

function TabBtn({ active, icon, label, count, onClick }: Readonly<TabBtnProps>) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={clsx(
        'flex items-center gap-1.5 px-1 py-2.5 text-2xs font-medium border-b-2 mr-5 transition-colors',
        active
          ? 'border-accent-blue text-accent-blue'
          : 'border-transparent text-text-muted hover:text-text-primary'
      )}
    >
      {icon}
      {label}
      {count > 0 && (
        <span
          className={clsx(
            'px-1 py-0 rounded text-2xs font-bold',
            active ? 'bg-accent-blue/20 text-accent-blue' : 'bg-border-subtle text-text-muted'
          )}
        >
          {count}
        </span>
      )}
    </button>
  )
}

// ─── Status Filter Buttons ────────────────────────────────────────────────────

function StatusFilterBtns({
  value,
  onChange,
}: Readonly<{ value: StatusFilter; onChange: (s: StatusFilter) => void }>) {
  return (
    <div className="flex rounded overflow-hidden border border-border-subtle">
      {(['all', 'pass', 'fail'] as StatusFilter[]).map((s) => {
        let activeClass = 'bg-accent-blue text-white'
        if (s === 'pass') activeClass = 'bg-accent-green/20 text-accent-green'
        else if (s === 'fail') activeClass = 'bg-accent-red/20 text-accent-red'
        let label = 'All'
        if (s === 'pass') label = 'Pass'
        else if (s === 'fail') label = 'Fail'
        return (
          <button
            key={s}
            type="button"
            onClick={() => onChange(s)}
            className={clsx(
              'flex items-center gap-0.5 px-1.5 py-0.5 text-2xs transition-colors',
              value === s
                ? activeClass
                : 'text-text-muted hover:text-text-primary hover:bg-surface-overlay'
            )}
          >
            {s === 'pass' && <CheckCircle2 size={9} />}
            {s === 'fail' && <XCircle size={9} />}
            {label}
          </button>
        )
      })}
    </div>
  )
}

// ─── Context Banner ───────────────────────────────────────────────────────────

interface ContextBannerProps {
  activeProfiles: Array<{ id: string; name: string }>
  activeDefsInProfile: Array<{ id: string; name: string }>
  onGoToProfiles: () => void
}

function ContextBanner({
  activeProfiles,
  activeDefsInProfile,
  onGoToProfiles,
}: Readonly<ContextBannerProps>) {
  const evalCount = activeDefsInProfile.length
  const evalPlural = evalCount === 1 ? 'eval' : 'evals'
  const evalNames = activeDefsInProfile
    .slice(0, 3)
    .map((d) => d.name)
    .join(', ')
  const moreCount = evalCount > 3 ? ` +${evalCount - 3} more` : ''
  const profileEvalLabel =
    evalCount > 0 ? `${evalCount} ${evalPlural}: ${evalNames}${moreCount}` : 'no active evals'
  const allActiveLabel = evalCount > 0 ? `all ${evalCount} active ${evalPlural}` : 'no active evals'

  // Build a concise label for however many profiles are active
  let profileLabel = ''
  if (activeProfiles.length === 1) {
    profileLabel = activeProfiles[0].name
  } else if (activeProfiles.length === 2) {
    profileLabel = `${activeProfiles[0].name} + ${activeProfiles[1].name}`
  } else if (activeProfiles.length >= 3) {
    profileLabel = `${activeProfiles[0].name} +${activeProfiles.length - 1} more`
  }

  const hasActive = activeProfiles.length > 0

  return (
    <div
      className={clsx(
        'flex items-center gap-2 px-5 py-2 border-b text-2xs shrink-0',
        hasActive
          ? 'border-accent-blue/20 bg-accent-blue/5'
          : 'border-border-subtle/50 bg-surface-raised'
      )}
    >
      <ShieldCheck
        size={13}
        className={hasActive ? 'text-accent-blue  shrink-0' : 'text-text-muted shrink-0'}
      />
      {hasActive ? (
        <>
          <span className="text-text-secondary">
            Running under <span className="font-semibold text-accent-blue">{profileLabel}</span>
          </span>
          <span className="text-text-muted truncate">· {profileEvalLabel}</span>
          <button
            type="button"
            onClick={onGoToProfiles}
            className="ml-auto shrink-0 text-text-muted hover:text-accent-blue  underline transition-colors"
          >
            Manage
          </button>
        </>
      ) : (
        <>
          <span className="text-text-secondary">
            Running <span className="font-semibold text-text-primary">{allActiveLabel}</span>
          </span>
          <span className="text-text-muted">— no profile selected</span>
          <Info size={11} className="text-text-muted shrink-0" />
          <button
            type="button"
            onClick={onGoToProfiles}
            className="ml-auto shrink-0 text-text-muted hover:text-accent-blue  underline transition-colors"
          >
            Select profile
          </button>
        </>
      )}
    </div>
  )
}

// ─── Run Card ─────────────────────────────────────────────────────────────────

interface RunCardProps {
  summary: RunSummary
  profileEntries?: Array<{ id: string; name: string }>
  onClick: () => void
  onDelete: () => void
}

function RunCard({ summary, profileEntries, onClick, onDelete }: Readonly<RunCardProps>) {
  const [confirming, setConfirming] = useState(false)
  const msg = summary.inputMessage ?? ''
  const snippet = msg.length > 85 ? `${msg.slice(0, 85)}…` : msg
  const ts = new Date(summary.timestamp)
  const timeLabel = ts.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  const dateLabel = ts.toLocaleDateString([], { month: 'short', day: 'numeric' })
  const isToday = ts.toDateString() === new Date().toDateString()

  return (
    <div className="rounded border border-border-subtle/50 hover:border-accent-blue/40 bg-surface-raised hover:bg-surface-overlay transition-colors overflow-hidden">
      {/* Top row: left (score + snippet, clickable) + right (profile chips + trash) */}
      <div className="flex items-start gap-3 px-3 pt-2.5 pb-1">
        {/* Left clickable area */}
        <button
          type="button"
          onClick={onClick}
          className="flex items-start gap-3 flex-1 min-w-0 text-left"
        >
          <CompositeScorePill
            score={summary.compositeScore}
            passed={summary.passed}
            critical={summary.criticalFailure}
          />
          <div className="flex-1 min-w-0 pt-0.5">
            {snippet ? (
              <div className="text-xs text-text-primary leading-tight">&ldquo;{snippet}&rdquo;</div>
            ) : (
              <div className="text-xs text-text-muted italic">No input recorded</div>
            )}
          </div>
        </button>

        {/* Right: profile chips + trash — inline, always visible, no overlap */}
        <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
          {profileEntries && profileEntries.length > 0 ? (
            profileEntries.map(({ id, name }) => (
              <span
                key={id}
                className="flex items-center gap-0.5 px-1.5 py-0.5 rounded text-2xs font-semibold bg-accent-blue/15 text-accent-blue  whitespace-nowrap"
              >
                <ShieldCheck size={8} />
                {name}
              </span>
            ))
          ) : (
            <span className="flex items-center gap-0.5 px-1.5 py-0.5 rounded text-2xs font-semibold bg-border-subtle/60 text-text-muted whitespace-nowrap">
              <ShieldCheck size={8} />
              No profile
            </span>
          )}
          {!confirming && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                setConfirming(true)
              }}
              className="p-1 rounded text-text-muted/40 hover:text-accent-red hover:bg-accent-red/10 transition-colors"
              title="Delete this run"
            >
              <Trash2 size={12} />
            </button>
          )}
        </div>
      </div>

      {/* Bottom row: eval chips + timestamp — clickable */}
      <button type="button" onClick={onClick} className="w-full text-left">
        <div className="flex items-center gap-2 px-3 pb-2 pt-0.5">
          <div className="flex items-center gap-1 flex-1 min-w-0 flex-wrap">
            {summary.breakdown.slice(0, 4).map((b) => (
              <EvalChip key={b.evalId} breakdown={b} />
            ))}
            {summary.breakdown.length > 4 && (
              <span className="text-2xs text-text-muted">+{summary.breakdown.length - 4} more</span>
            )}
            {summary.breakdown.length === 0 && (
              <span className="text-2xs text-text-muted">No evals recorded</span>
            )}
          </div>
          <span className="shrink-0 text-2xs text-text-muted">
            {isToday ? timeLabel : `${dateLabel} ${timeLabel}`}
          </span>
        </div>
      </button>

      {confirming && (
        <div
          className="flex items-center justify-between gap-3 px-3 py-2 border-t border-accent-red/30 bg-accent-red/5"
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <span className="text-xs font-medium text-accent-red">Delete this run?</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                setConfirming(false)
              }}
              className="px-3 py-1 rounded text-xs font-medium text-text-muted bg-surface-overlay hover:bg-border-subtle/60 transition-colors"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation()
                onDelete()
                setConfirming(false)
              }}
              className="px-3 py-1 rounded text-xs font-semibold text-white bg-accent-red hover:bg-accent-red/80 transition-colors"
            >
              Delete
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

interface CompositeScorePillProps {
  score: number
  passed: boolean
  critical: boolean
}

function CompositeScorePill({ score, passed, critical }: Readonly<CompositeScorePillProps>) {
  let colorClass = 'bg-accent-red/15 text-accent-red'
  if (critical) colorClass = 'bg-accent-red/25 text-accent-red ring-1 ring-accent-red/50'
  else if (passed) colorClass = 'bg-accent-green/15 text-accent-green'
  return (
    <div
      className={clsx('shrink-0 w-11 text-center text-2xs font-bold py-0.5 rounded', colorClass)}
    >
      {(score * 100).toFixed(0)}%
    </div>
  )
}

interface EvalChipProps {
  breakdown: ScoreBreakdown
}

function EvalChip({ breakdown }: Readonly<EvalChipProps>) {
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-2xs font-medium',
        breakdown.passed
          ? 'bg-accent-green/10 text-accent-green'
          : 'bg-accent-red/10 text-accent-red'
      )}
      title={`${breakdown.evalName}: ${(breakdown.score * 100).toFixed(0)}%`}
    >
      {breakdown.passed ? '✓' : '✕'} {breakdown.evalName}
    </span>
  )
}

// ─── Empty State ──────────────────────────────────────────────────────────────

interface EmptyStateProps {
  onGoToProfiles: () => void
  hasActiveEvals: boolean
}

function EmptyState({ onGoToProfiles, hasActiveEvals }: Readonly<EmptyStateProps>) {
  return (
    <div className="flex flex-col items-center justify-center h-64 gap-3 text-text-muted">
      <Activity size={32} className="opacity-30" />
      <div className="text-sm font-medium">No eval results yet</div>
      {hasActiveEvals ? (
        <div className="text-xs text-center max-w-xs">
          Results appear automatically after MIRA processes a chat message. Try sending a message in
          Chat.
        </div>
      ) : (
        <div className="text-xs text-center max-w-xs space-y-2">
          <p>No active evals are running.</p>
          <p>
            <button
              type="button"
              onClick={onGoToProfiles}
              className="text-accent-blue  underline hover:text-accent-blue  transition-colors"
            >
              Set a profile active
            </button>{' '}
            or activate individual evals in the Editor tab.
          </p>
        </div>
      )}
    </div>
  )
}

// ─── Eval Health rows ─────────────────────────────────────────────────────────

interface EvalTrendRowProps {
  evalId: string
  evalName?: string
  evalResults: Array<{ score: number; passed: boolean; createdAt: string }>
}

function EvalTrendRow({ evalId, evalName, evalResults }: Readonly<EvalTrendRowProps>) {
  if (evalResults.length === 0) return null
  const latest = evalResults[0]
  const avg = evalResults.reduce((s, r) => s + r.score, 0) / evalResults.length
  const prev = evalResults[1]?.score ?? latest.score
  let trend: 'up' | 'down' | 'flat' = 'flat'
  if (latest.score > prev + 0.05) trend = 'up'
  else if (latest.score < prev - 0.05) trend = 'down'

  return (
    <div className="flex items-center gap-3 px-3 py-2.5 bg-surface-raised rounded border border-border-subtle/50">
      <ScorePill score={latest.score} passed={latest.passed} />
      <div className="flex-1 min-w-0">
        <div className="text-xs text-text-primary truncate font-medium">
          {evalName ?? evalId.slice(0, 16)}
        </div>
        <div className="text-2xs text-text-muted mt-0.5">
          avg {(avg * 100).toFixed(0)}% · {evalResults.length} run
          {evalResults.length === 1 ? '' : 's'}
        </div>
      </div>
      <Sparkline scores={evalResults.map((r) => r.score)} />
      {trend === 'up' && <TrendingUp size={13} className="text-accent-green shrink-0" />}
      {trend === 'down' && <TrendingDown size={13} className="text-accent-red shrink-0" />}
      {trend === 'flat' && <Minus size={13} className="text-text-muted shrink-0" />}
    </div>
  )
}

function Sparkline({ scores }: Readonly<{ scores: number[] }>) {
  const w = 60
  const h = 20
  if (scores.length < 2) return <div style={{ width: w, height: h }} />
  const min = Math.min(...scores)
  const max = Math.max(...scores)
  const range = max - min || 0.01
  const pts = scores
    .slice(0, 15)
    .reverse()
    .map((s, i) => {
      const x = (i / (scores.length - 1)) * w
      const y = h - ((s - min) / range) * h
      return `${x},${y}`
    })
    .join(' ')
  const last = scores[0]
  let color = '#ef4444'
  if (last >= 0.7) color = '#22c55e'
  else if (last >= 0.4) color = '#f59e0b'
  return (
    <svg width={w} height={h} className="shrink-0">
      <polyline
        points={pts}
        fill="none"
        stroke={color}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity={0.8}
      />
    </svg>
  )
}

function ScorePill({ score, passed }: Readonly<{ score: number; passed: boolean }>) {
  return (
    <div
      className={clsx(
        'shrink-0 w-10 text-center text-2xs font-bold py-0.5 rounded',
        passed ? 'bg-accent-green/15 text-accent-green' : 'bg-accent-red/15 text-accent-red'
      )}
    >
      {(score * 100).toFixed(0)}%
    </div>
  )
}

// Re-export for EvalStudio use
