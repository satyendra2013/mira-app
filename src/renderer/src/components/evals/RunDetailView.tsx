/**
 * RunDetailView — detailed view for a single eval run.
 * Shows run metadata, per-evaluator score breakdown, and human review panel.
 */

import { useState, useId } from 'react'
import { clsx } from 'clsx'
import {
  ArrowLeft,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Clock,
  Cpu,
  MessageSquare,
  ThumbsUp,
  ThumbsDown,
  ChevronDown,
  ChevronRight,
  Loader2,
  ShieldCheck,
  UserCheck,
  Layers,
} from 'lucide-react'
import { useEvalStore } from '../../store/evalStore'
import type {
  EvalRun,
  EvalResult,
  EvalProfile,
  EvalDefinition,
  ScoreBreakdown,
  HumanOverride,
} from '../../../../shared/eval-types'

function renderStatusIcon(status: string) {
  if (status === 'complete')
    return <CheckCircle2 size={14} className="text-accent-green shrink-0" />
  if (status === 'error') return <XCircle size={14} className="text-accent-red shrink-0" />
  return <Loader2 size={14} className="animate-spin text-text-muted shrink-0" />
}

function getScorePillClass(criticalFailure: boolean, passed: boolean): string {
  if (criticalFailure) return 'bg-accent-red/15 text-accent-red'
  if (passed) return 'bg-accent-green/15 text-accent-green'
  return 'bg-accent-orange/15 text-accent-orange'
}

/**
 * Returns the human override that applies in the context of a specific profile.
 * Priority: profileOverrides[profileId] > legacy humanOverride.
 * When profileId is undefined (uncategorized / no-profile context), falls back
 * to the global humanOverride only.
 */
function getEffectiveOverride(
  result: EvalResult | undefined,
  profileId?: string
): HumanOverride | undefined {
  if (!result) return undefined
  if (profileId && result.profileOverrides?.[profileId]) {
    return result.profileOverrides[profileId]
  }
  return result.humanOverride
}

interface RunDetailViewProps {
  onBack: () => void
}

export function RunDetailView({ onBack }: Readonly<RunDetailViewProps>) {
  const {
    selectedRun,
    selectedScore,
    results,
    isLoadingResults,
    submitHumanReview,
    profiles,
    defs,
  } = useEvalStore()

  if (isLoadingResults) {
    return (
      <div className="flex items-center justify-center h-full gap-2 text-xs text-text-muted">
        <Loader2 size={14} className="animate-spin" />
        Loading run details…
      </div>
    )
  }

  if (!selectedRun) {
    return (
      <div className="flex items-center justify-center h-full text-xs text-text-muted">
        No run selected
      </div>
    )
  }

  const runResults = results.filter((r) => r.runId === selectedRun.id)

  // Resolve which profiles were active when this run was captured
  let activeProfileIds: string[]
  if (selectedRun.profileIds?.length) {
    activeProfileIds = selectedRun.profileIds
  } else if (selectedRun.profileId) {
    activeProfileIds = [selectedRun.profileId]
  } else {
    activeProfileIds = []
  }
  const activeProfiles = activeProfileIds
    .map((id) => profiles.find((p) => p.id === id))
    .filter((p): p is EvalProfile => Boolean(p))

  return (
    <div className="flex flex-col h-full bg-surface-base overflow-hidden">
      {/* Header */}
      <div className="flex items-center gap-3 px-5 py-3 border-b border-border-subtle shrink-0">
        <button
          type="button"
          onClick={onBack}
          className="flex items-center gap-1.5 text-xs text-text-muted hover:text-text-primary transition-colors"
        >
          <ArrowLeft size={13} />
          Back
        </button>
        <span className="w-px h-4 bg-border-subtle" />
        <div className="flex items-center gap-2">
          {renderStatusIcon(selectedRun.status)}
          <span className="text-sm font-semibold text-text-primary">
            Run {selectedRun.id.slice(0, 8)}
          </span>
          <span className="text-xs text-text-muted capitalize">· {selectedRun.mode}</span>
        </div>
        {selectedScore && (
          <div className="ml-auto flex items-center gap-1.5 flex-wrap justify-end">
            {activeProfiles.length > 0 ? (
              // Show one pill per active profile — use effective (human-overridden) scores
              activeProfiles.map((profile) => {
                const profileEvalIdSet = new Set(profile.evals.map((e) => e.evalId))
                const items = selectedScore.breakdown.filter((b) => profileEvalIdSet.has(b.evalId))
                const totalWeight = items.reduce((s, b) => s + b.weight, 0)
                const score =
                  totalWeight > 0
                    ? items.reduce((s, b) => {
                        const result = runResults.find((r) => r.evalId === b.evalId)
                        const override = getEffectiveOverride(result, profile.id)
                        const effectiveScore = override ? override.score : b.score
                        return s + effectiveScore * b.weight
                      }, 0) / totalWeight
                    : 0
                const passed = score >= (profile.passThreshold ?? 0.7)
                const hasCritical = items.some((b) => {
                  const result = runResults.find((r) => r.evalId === b.evalId)
                  const override = getEffectiveOverride(result, profile.id)
                  const effectivePassed = override ? override.score >= 0.5 : b.passed
                  return b.priority === 'critical' && !effectivePassed
                })
                return (
                  <div
                    key={profile.id}
                    className={clsx(
                      'flex items-center gap-1 px-2 py-0.5 rounded-full text-2xs font-bold',
                      getScorePillClass(hasCritical, passed)
                    )}
                    title={profile.name}
                  >
                    <ShieldCheck size={9} />
                    <span className="font-normal opacity-70 max-w-[5rem] truncate">
                      {profile.name}
                    </span>
                    <span>{Math.round(score * 100)}%</span>
                  </div>
                )
              })
            ) : (
              // No profile — show overall pill as before
              <div
                className={clsx(
                  'flex items-center gap-1.5 px-2.5 py-1 rounded-full text-2xs font-bold',
                  getScorePillClass(selectedScore.criticalFailure, selectedScore.passed)
                )}
              >
                {selectedScore.criticalFailure && <AlertTriangle size={11} />}
                {(selectedScore.compositeScore * 100).toFixed(0)}%
                <span className="font-normal opacity-70">
                  {selectedScore.passedEvals}/{selectedScore.totalEvals}
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
        {/* Run metadata */}
        <RunMetaPanel run={selectedRun} activeProfiles={activeProfiles} />

        {/* Input / Output */}
        <IOPanel input={selectedRun.inputMessage} output={selectedRun.outputResponse} />

        {/* Per-profile score breakdown — each profile gets its own card */}
        {selectedScore && (
          <ProfileBreakdownSections
            run={selectedRun}
            profiles={profiles}
            breakdown={selectedScore.breakdown}
            runResults={runResults}
            defs={defs}
            onSubmitHumanReview={submitHumanReview}
          />
        )}
      </div>
    </div>
  )
}

// ─── Sub-panels ────────────────────────────────────────────────────────────────

interface RunMetaPanelProps {
  run: EvalRun
  activeProfiles: EvalProfile[]
}

function RunMetaPanel({ run, activeProfiles }: Readonly<RunMetaPanelProps>) {
  const hasProfiles = activeProfiles.length > 0
  return (
    <div className="grid grid-cols-3 gap-3">
      <MetaTile icon={<Clock size={12} />} label="Latency">
        {run.latencyMs.toLocaleString()} ms
      </MetaTile>
      <MetaTile icon={<Cpu size={12} />} label="Tokens">
        {run.inputTokens}↑ {run.outputTokens}↓
      </MetaTile>
      <MetaTile icon={<MessageSquare size={12} />} label="Tool calls">
        {run.toolCallCount}
      </MetaTile>

      {/* Profile badges — one per active profile */}
      <div className="col-span-3 flex items-start gap-2 px-3 py-2 rounded border border-border-subtle/50 bg-surface-raised flex-wrap">
        <ShieldCheck
          size={12}
          className={clsx('mt-0.5 shrink-0', hasProfiles ? 'text-accent-blue' : 'text-text-muted')}
        />
        <span className="text-2xs text-text-muted mt-0.5 shrink-0">Evaluated under</span>
        {hasProfiles ? (
          <div className="flex items-center gap-1.5 flex-wrap">
            {activeProfiles.map((p) => (
              <span
                key={p.id}
                className="flex items-center gap-1 px-2 py-0.5 rounded bg-accent-blue/15 text-accent-blue text-2xs font-semibold border border-accent-blue/20"
              >
                <ShieldCheck size={8} />
                {p.name}
              </span>
            ))}
          </div>
        ) : (
          <span className="text-xs font-semibold text-text-muted">
            No profile (all active evals)
          </span>
        )}
      </div>

      <div className="col-span-3 px-3 py-2 rounded border border-border-subtle/50 bg-surface-raised">
        <div className="text-2xs text-text-muted mb-1">Model</div>
        <div className="text-xs text-text-primary font-mono truncate">{run.model}</div>
      </div>
      <div className="col-span-3 px-3 py-2 rounded border border-border-subtle/50 bg-surface-raised">
        <div className="text-2xs text-text-muted mb-1">Session / Query</div>
        <div className="text-2xs font-mono text-text-secondary break-all">
          {run.sessionId} · {run.queryId}
        </div>
      </div>
    </div>
  )
}

interface MetaTileProps {
  icon: React.ReactNode
  label: string
  children: React.ReactNode
}

function MetaTile({ icon, label, children }: Readonly<MetaTileProps>) {
  return (
    <div className="flex flex-col gap-1 px-3 py-2 rounded border border-border-subtle/50 bg-surface-raised">
      <div className="flex items-center gap-1 text-2xs text-text-muted">
        {icon}
        {label}
      </div>
      <div className="text-xs font-semibold text-text-primary">{children}</div>
    </div>
  )
}

interface IOPanelProps {
  input: string
  output: string
}

function IOPanel({ input, output }: Readonly<IOPanelProps>) {
  const [expanded, setExpanded] = useState(false)
  const preview = 300

  return (
    <div className="space-y-2">
      <h3 className="text-xs font-semibold text-text-secondary uppercase tracking-wide">
        Input / Output
      </h3>
      <div className="rounded border border-border-subtle bg-surface-raised overflow-hidden">
        <div className="px-3 py-2 border-b border-border-subtle/50">
          <div className="text-2xs text-text-muted mb-1">Input</div>
          <p className="text-xs text-text-primary whitespace-pre-wrap break-words leading-relaxed">
            {expanded ? input : input.slice(0, preview)}
            {!expanded && input.length > preview && <span className="text-text-muted">…</span>}
          </p>
        </div>
        <div className="px-3 py-2">
          <div className="text-2xs text-text-muted mb-1">Output</div>
          <p className="text-xs text-text-primary whitespace-pre-wrap break-words leading-relaxed">
            {expanded ? output : output.slice(0, preview)}
            {!expanded && output.length > preview && <span className="text-text-muted">…</span>}
          </p>
        </div>
        {(input.length > preview || output.length > preview) && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="w-full px-3 py-1.5 text-2xs text-accent-blue  hover:text-accent-blue  border-t border-border-subtle/50 transition-colors"
          >
            {expanded ? 'Show less' : 'Show full content'}
          </button>
        )}
      </div>
    </div>
  )
}

// ─── Profile Breakdown Sections ────────────────────────────────────────────────

interface ProfileBreakdownSectionsProps {
  run: EvalRun
  profiles: EvalProfile[]
  breakdown: ScoreBreakdown[]
  runResults: EvalResult[]
  defs: EvalDefinition[]
  onSubmitHumanReview: (
    resultId: string,
    score: number,
    comment?: string,
    profileId?: string
  ) => Promise<void>
}

function ProfileBreakdownSections({
  run,
  profiles,
  breakdown,
  runResults,
  defs,
  onSubmitHumanReview,
}: Readonly<ProfileBreakdownSectionsProps>) {
  const defMap = new Map(defs.map((d) => [d.id, d]))

  let activeProfileIds: string[]
  if (run.profileIds?.length) {
    activeProfileIds = run.profileIds
  } else if (run.profileId) {
    activeProfileIds = [run.profileId]
  } else {
    activeProfileIds = []
  }

  // No profile — flat list, same as before
  if (activeProfileIds.length === 0) {
    return (
      <div className="space-y-2">
        <h3 className="text-xs font-semibold text-text-secondary uppercase tracking-wide">
          Score Breakdown
        </h3>
        {breakdown.map((b) => {
          const result = runResults.find((r) => r.evalId === b.evalId)
          return (
            <EvalBreakdownRow
              key={b.evalId}
              breakdown={b}
              result={result}
              defName={defMap.get(b.evalId)?.name ?? b.evalName}
              onSubmitHumanReview={onSubmitHumanReview}
            />
          )
        })}
      </div>
    )
  }

  // Build per-profile sections
  const accountedEvalIds = new Set<string>()
  // Track which evalIds have already been shown in a previous profile (for "shared" indicator)
  const evalIdsSeenInEarlierProfiles = new Set<string>()
  const profileSections: Array<{
    profile: EvalProfile
    items: ScoreBreakdown[]
    compositeScore: number
    passed: boolean
    passedCount: number
    sharedEvalIds: Set<string>
  }> = []

  for (const profileId of activeProfileIds) {
    const profile = profiles.find((p) => p.id === profileId)
    if (!profile) continue
    const profileEvalIdSet = new Set(profile.evals.map((e) => e.evalId))
    const items = breakdown.filter((b) => profileEvalIdSet.has(b.evalId))
    // Which of this profile's evals were already shown in an earlier profile section?
    const sharedEvalIds = new Set(
      items.map((b) => b.evalId).filter((id) => evalIdsSeenInEarlierProfiles.has(id))
    )
    items.forEach((b) => {
      accountedEvalIds.add(b.evalId)
      evalIdsSeenInEarlierProfiles.add(b.evalId)
    })
    // Compute composite using effective (human-overridden) scores
    const totalWeight = items.reduce((s, b) => s + b.weight, 0)
    const compositeScore =
      totalWeight > 0
        ? items.reduce((s, b) => {
            const result = runResults.find((r) => r.evalId === b.evalId)
            const override = getEffectiveOverride(result, profile.id)
            const effectiveScore = override ? override.score : b.score
            return s + effectiveScore * b.weight
          }, 0) / totalWeight
        : 0
    const passedCount = items.filter((b) => {
      const result = runResults.find((r) => r.evalId === b.evalId)
      const override = getEffectiveOverride(result, profile.id)
      return override ? override.score >= 0.5 : b.passed
    }).length
    const passed = compositeScore >= (profile.passThreshold ?? 0.7)
    profileSections.push({ profile, items, compositeScore, passed, passedCount, sharedEvalIds })
  }

  // Evals not belonging to any active profile
  const uncategorized = breakdown.filter((b) => !accountedEvalIds.has(b.evalId))

  return (
    <div className="space-y-3">
      <h3 className="text-xs font-semibold text-text-secondary uppercase tracking-wide">
        Score Breakdown by Profile
      </h3>
      {profileSections.map(
        ({ profile, items, compositeScore, passed, passedCount, sharedEvalIds }) => (
          <ProfileSection
            key={profile.id}
            profile={profile}
            items={items}
            compositeScore={compositeScore}
            passed={passed}
            passedCount={passedCount}
            sharedEvalIds={sharedEvalIds}
            runResults={runResults}
            defMap={defMap}
            onSubmitHumanReview={onSubmitHumanReview}
          />
        )
      )}
      {uncategorized.length > 0 && (
        <UncategorizedSection
          items={uncategorized}
          runResults={runResults}
          defMap={defMap}
          onSubmitHumanReview={onSubmitHumanReview}
        />
      )}
    </div>
  )
}

// ─── Profile Section Card ──────────────────────────────────────────────────────

interface ProfileSectionProps {
  profile: EvalProfile
  items: ScoreBreakdown[]
  compositeScore: number
  passed: boolean
  passedCount: number
  sharedEvalIds: Set<string>
  runResults: EvalResult[]
  defMap: Map<string, EvalDefinition>
  onSubmitHumanReview: (
    resultId: string,
    score: number,
    comment?: string,
    profileId?: string
  ) => Promise<void>
}

function ProfileSection({
  profile,
  items,
  compositeScore,
  passed,
  passedCount,
  sharedEvalIds,
  runResults,
  defMap,
  onSubmitHumanReview,
}: Readonly<ProfileSectionProps>) {
  const [open, setOpen] = useState(true)
  const pct = Math.round(compositeScore * 100)

  return (
    <div
      className={clsx(
        'rounded-lg border overflow-hidden',
        passed ? 'border-accent-green/25' : 'border-accent-red/25'
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={clsx(
          'w-full flex items-center gap-3 px-4 py-3 text-left transition-colors',
          passed
            ? 'bg-accent-green/5 hover:bg-accent-green/8'
            : 'bg-accent-red/5 hover:bg-accent-red/8'
        )}
      >
        <ShieldCheck
          size={15}
          className={clsx('shrink-0', passed ? 'text-accent-green' : 'text-accent-red')}
        />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-text-primary">{profile.name}</span>
            <span
              className={clsx(
                'text-2xs font-bold px-1.5 py-0.5 rounded-full',
                passed ? 'bg-accent-green/15 text-accent-green' : 'bg-accent-red/15 text-accent-red'
              )}
            >
              {passed ? 'PASS' : 'FAIL'}
            </span>
          </div>
          <div className="flex items-center gap-2 mt-1.5">
            <div className="flex-1 h-1.5 rounded-full bg-surface-overlay overflow-hidden">
              <div
                className={clsx(
                  'h-full rounded-full transition-all',
                  passed ? 'bg-accent-green' : 'bg-accent-red'
                )}
                style={{ width: `${pct}%` }}
              />
            </div>
            <span
              className={clsx(
                'text-xs font-bold tabular-nums shrink-0 w-8 text-right',
                passed ? 'text-accent-green' : 'text-accent-red'
              )}
            >
              {pct}%
            </span>
            <span className="text-2xs text-text-muted shrink-0">
              {passedCount}/{items.length} evals passed
            </span>
          </div>
        </div>
        <div className="shrink-0 text-text-muted">
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </div>
      </button>

      {open && (
        <div className="divide-y divide-border-subtle/30">
          {items.length === 0 ? (
            <div className="px-4 py-3 text-2xs text-text-muted italic">
              No evals from this profile ran in this session.
            </div>
          ) : (
            items.map((b) => {
              const result = runResults.find((r) => r.evalId === b.evalId)
              return (
                <EvalBreakdownRow
                  key={b.evalId}
                  breakdown={b}
                  result={result}
                  defName={defMap.get(b.evalId)?.name ?? b.evalName}
                  isShared={sharedEvalIds.has(b.evalId)}
                  profileId={profile.id}
                  onSubmitHumanReview={onSubmitHumanReview}
                />
              )
            })
          )}
        </div>
      )}
    </div>
  )
}

// ─── Uncategorized Section ─────────────────────────────────────────────────────

interface UncategorizedSectionProps {
  items: ScoreBreakdown[]
  runResults: EvalResult[]
  defMap: Map<string, EvalDefinition>
  onSubmitHumanReview: (
    resultId: string,
    score: number,
    comment?: string,
    profileId?: string
  ) => Promise<void>
}

function UncategorizedSection({
  items,
  runResults,
  defMap,
  onSubmitHumanReview,
}: Readonly<UncategorizedSectionProps>) {
  const [open, setOpen] = useState(false)
  return (
    <div className="rounded-lg border border-border-subtle/50 overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-3 px-4 py-3 text-left bg-surface-raised hover:bg-surface-overlay transition-colors"
      >
        <Layers size={13} className="text-text-muted shrink-0" />
        <span className="flex-1 text-xs font-semibold text-text-secondary">
          Other evals ({items.length})
        </span>
        <span className="text-2xs text-text-muted mr-2">Not assigned to any active profile</span>
        {open ? (
          <ChevronDown size={13} className="text-text-muted shrink-0" />
        ) : (
          <ChevronRight size={13} className="text-text-muted shrink-0" />
        )}
      </button>
      {open && (
        <div className="divide-y divide-border-subtle/30">
          {items.map((b) => {
            const result = runResults.find((r) => r.evalId === b.evalId)
            return (
              <EvalBreakdownRow
                key={b.evalId}
                breakdown={b}
                result={result}
                defName={defMap.get(b.evalId)?.name ?? b.evalName}
                onSubmitHumanReview={onSubmitHumanReview}
              />
            )
          })}
        </div>
      )}
    </div>
  )
}

// ─── Eval Breakdown Row ────────────────────────────────────────────────────────

interface EvalBreakdownRowProps {
  breakdown: ScoreBreakdown
  result: EvalResult | undefined
  defName: string
  isShared?: boolean
  profileId?: string
  onSubmitHumanReview: (
    resultId: string,
    score: number,
    comment?: string,
    profileId?: string
  ) => Promise<void>
}

function EvalBreakdownRow({
  breakdown,
  result,
  defName,
  isShared = false,
  profileId,
  onSubmitHumanReview,
}: Readonly<EvalBreakdownRowProps>) {
  const [open, setOpen] = useState(false)
  // Prefer profile-scoped override, fall back to legacy global override
  const override = getEffectiveOverride(result, profileId)
  const effectivePassed = override ? override.score >= 0.5 : breakdown.passed
  const effectiveScore = override ? override.score : breakdown.score
  const pct = Math.round(effectiveScore * 100)
  const isCritical = breakdown.priority === 'critical'
  // Bind the profileId so the form calls the store with the right scope
  const handleReview = (resultId: string, score: number, comment?: string) =>
    onSubmitHumanReview(resultId, score, comment, profileId)

  return (
    <div className={override ? 'bg-accent-orange/5' : ''}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center gap-3 px-4 py-2.5 text-left hover:bg-surface-overlay/60 transition-colors"
      >
        {/* Pass/fail icon */}
        {effectivePassed ? (
          <CheckCircle2 size={13} className="text-accent-green shrink-0 mt-0.5" />
        ) : (
          <XCircle size={13} className="text-accent-red shrink-0 mt-0.5" />
        )}

        {/* Name + score bar */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-xs text-text-primary truncate">{defName}</span>
            {isCritical && (
              <span className="shrink-0 text-2xs font-bold px-1 py-0 rounded bg-accent-red/15 text-accent-red uppercase tracking-wide">
                critical
              </span>
            )}
            {isShared && (
              <span
                className="shrink-0 flex items-center gap-0.5 text-2xs text-text-muted border border-border-subtle rounded px-1 py-0"
                title="This eval is also in another active profile. Its execution and review are shared."
              >
                shared
              </span>
            )}
            {override && (
              <span className="shrink-0 flex items-center gap-0.5 text-2xs text-accent-orange">
                <UserCheck size={9} /> reviewed
              </span>
            )}
            {result?.regressionDetected && (
              <AlertTriangle size={10} className="text-accent-orange shrink-0" />
            )}
          </div>
          {/* Thin score bar */}
          <div className="h-1 rounded-full bg-surface-overlay overflow-hidden mt-1.5">
            <div
              className={clsx(
                'h-full rounded-full transition-all',
                effectivePassed ? 'bg-accent-green/60' : 'bg-accent-red/60'
              )}
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>

        {/* Score % + weight */}
        <div className="shrink-0 text-right min-w-[3rem]">
          {override ? (
            <div className="flex items-baseline gap-1 justify-end">
              <span className="flex items-center gap-0.5 text-xs font-bold text-accent-orange">
                <UserCheck size={9} />
                {pct}%
              </span>
              <span className="text-2xs text-text-muted line-through">
                {Math.round(breakdown.score * 100)}%
              </span>
            </div>
          ) : (
            <span
              className={clsx(
                'text-xs font-bold tabular-nums',
                effectivePassed ? 'text-accent-green' : 'text-accent-red'
              )}
            >
              {pct}%
            </span>
          )}
          <div className="text-2xs text-text-muted">w={breakdown.weight.toFixed(1)}</div>
        </div>

        {open ? (
          <ChevronDown size={11} className="text-text-muted shrink-0" />
        ) : (
          <ChevronRight size={11} className="text-text-muted shrink-0" />
        )}
      </button>

      {/* Expanded detail + human review */}
      {open && (
        <div className="px-4 pb-4 pt-2 space-y-3 border-t border-border-subtle/30 bg-surface-raised/40">
          {result ? (
            <>
              {/* When this eval appears in multiple active profiles, show a clear note */}
              {isShared && (
                <div className="flex items-center gap-1.5 px-2.5 py-2 rounded bg-border-subtle/30 border border-border-subtle/50">
                  <Layers size={11} className="text-text-muted shrink-0" />
                  <p className="text-2xs text-text-muted">
                    This eval runs once per query and is shared with another active profile. The
                    score and any human review are the same in both.
                  </p>
                </div>
              )}
              {/* Human override card */}
              {override && (
                <div className="rounded-lg border border-accent-orange/30 bg-accent-orange/8 px-3 py-2.5 space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-1.5 text-2xs font-semibold text-accent-orange  uppercase tracking-wide">
                      <UserCheck size={11} />
                      Human Override
                    </div>
                    <span className="text-2xs text-text-muted">
                      {new Date(override.reviewedAt).toLocaleString()}
                    </span>
                  </div>
                  <div className="flex items-stretch gap-3">
                    <div className="flex-1 rounded bg-surface-base border border-accent-orange/20 px-2.5 py-2">
                      <div className="text-2xs text-accent-orange  font-medium uppercase tracking-wide mb-0.5">
                        Human Score
                      </div>
                      <div
                        className={clsx(
                          'text-lg font-bold tabular-nums leading-none',
                          override.score >= 0.5 ? 'text-accent-green' : 'text-accent-red'
                        )}
                      >
                        {(override.score * 100).toFixed(0)}%
                      </div>
                    </div>
                    <div className="flex-1 rounded bg-surface-base border border-border-subtle/50 px-2.5 py-2 opacity-60">
                      <div className="text-2xs text-text-muted font-medium uppercase tracking-wide mb-0.5">
                        AI Original
                      </div>
                      <div
                        className={clsx(
                          'text-lg font-bold tabular-nums leading-none line-through',
                          result.passed ? 'text-accent-green' : 'text-accent-red'
                        )}
                      >
                        {(result.score * 100).toFixed(0)}%
                      </div>
                    </div>
                  </div>
                  {override.reviewerNote && (
                    <p className="text-xs text-text-primary leading-relaxed border-t border-accent-orange/20 pt-1.5">
                      &ldquo;{override.reviewerNote}&rdquo;
                    </p>
                  )}
                </div>
              )}

              {result.reasoning && (
                <div>
                  <div className="text-2xs text-text-muted mb-1">Reasoning</div>
                  <p className="text-xs text-text-primary leading-relaxed">{result.reasoning}</p>
                </div>
              )}
              {result.detail && !result.reasoning && (
                <div>
                  <div className="text-2xs text-text-muted mb-1">Detail</div>
                  <p className="text-xs text-text-primary leading-relaxed">{result.detail}</p>
                </div>
              )}
              {result.matchedRule && (
                <div>
                  <div className="text-2xs text-text-muted mb-1">Matched rule</div>
                  <code className="text-2xs font-mono text-accent-blue">{result.matchedRule}</code>
                </div>
              )}
              {result.errorMessage && (
                <div>
                  <div className="text-2xs text-text-muted mb-1">Error</div>
                  <p className="text-xs text-accent-red">{result.errorMessage}</p>
                </div>
              )}
              <HumanReviewForm
                resultId={result.id}
                existingOverride={override}
                onSubmit={handleReview}
              />
            </>
          ) : (
            <p className="text-2xs text-text-muted italic">No detailed result record found.</p>
          )}
        </div>
      )}
    </div>
  )
}
interface HumanReviewFormProps {
  resultId: string
  existingOverride?: HumanOverride
  onSubmit: (resultId: string, score: number, comment?: string) => Promise<void>
}

function HumanReviewForm({ resultId, existingOverride, onSubmit }: Readonly<HumanReviewFormProps>) {
  const uid = useId()
  const scoreId = `${uid}-score`
  const commentId = `${uid}-comment`
  const [score, setScore] = useState(existingOverride?.score ?? 1)
  const [comment, setComment] = useState(existingOverride?.reviewerNote ?? '')
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  const isUpdate = Boolean(existingOverride)

  const handleSubmit = async () => {
    setSaving(true)
    await onSubmit(resultId, score, comment.trim() || undefined)
    setSaving(false)
    setSaved(true)
    setTimeout(() => setSaved(false), 2500)
  }

  // Three-state label: saved confirmation → update label → fresh submit label
  const getButtonLabel = () => {
    if (saved) return '✓ Saved'
    return isUpdate ? 'Update Review' : 'Submit review'
  }

  return (
    <div className="space-y-2 pt-1 border-t border-border-subtle/50">
      <div className="flex items-center justify-between">
        <div className="text-2xs font-medium text-text-muted uppercase tracking-wide">
          {isUpdate ? 'Update Review' : 'Human Review'}
        </div>
        {isUpdate && (
          <span className="text-2xs text-accent-orange  flex items-center gap-1">
            <UserCheck size={10} /> Overriding AI score
          </span>
        )}
      </div>
      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => setScore(1)}
          className={clsx(
            'flex items-center gap-1 px-2 py-1 rounded text-2xs transition-colors',
            score === 1
              ? 'bg-accent-green/15 text-accent-green border border-accent-green/30'
              : 'text-text-muted hover:text-text-secondary border border-transparent'
          )}
        >
          <ThumbsUp size={11} />
          Pass
        </button>
        <button
          type="button"
          onClick={() => setScore(0)}
          className={clsx(
            'flex items-center gap-1 px-2 py-1 rounded text-2xs transition-colors',
            score === 0
              ? 'bg-accent-red/15 text-accent-red border border-accent-red/30'
              : 'text-text-muted hover:text-text-secondary border border-transparent'
          )}
        >
          <ThumbsDown size={11} />
          Fail
        </button>
        <div className="flex items-center gap-1.5 ml-auto">
          <label htmlFor={scoreId} className="text-2xs text-text-muted">
            Score
          </label>
          <input
            id={scoreId}
            type="number"
            min={0}
            max={1}
            step={0.01}
            value={score}
            onChange={(e) => setScore(Number.parseFloat(e.target.value))}
            className="w-16 px-2 py-1 rounded border border-border-default bg-surface-base text-xs text-text-primary focus:outline-none focus:border-accent-blue"
          />
        </div>
      </div>
      <div>
        <label htmlFor={commentId} className="sr-only">
          Reviewer note
        </label>
        <textarea
          id={commentId}
          rows={2}
          placeholder="Reviewer note (optional)…"
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          className="w-full px-2.5 py-1.5 rounded border border-border-default bg-surface-base text-xs text-text-primary placeholder:text-text-muted resize-none focus:outline-none focus:border-accent-blue"
        />
      </div>
      <button
        type="button"
        disabled={saving}
        onClick={() => {
          handleSubmit().catch(() => {})
        }}
        className={clsx(
          'flex items-center gap-1.5 px-3 py-1.5 rounded text-white text-2xs font-medium transition-colors disabled:opacity-50',
          isUpdate
            ? 'bg-accent-orange hover:bg-accent-orange/90'
            : 'bg-accent-blue hover:bg-accent-hover'
        )}
      >
        {saving && <Loader2 size={11} className="animate-spin" />}
        {getButtonLabel()}
      </button>
    </div>
  )
}
