/**
 * ABCompareTab — A/B evaluation comparison tab.
 *
 * User journey:
 *   1. Pick compare mode: Time Range | Profile
 *   2. Fill Config A + Config B selectors
 *   3. Click "Run Comparison" → spinner
 *   4. Results appear:
 *       a. Score distribution histograms (SVG, side-by-side, one per config)
 *       b. Mean ± 1σ overlap range bar (SVG, full-width)
 *       c. Stat summary table (mean / stddev / pass rate / median / sample size + Δ)
 *       d. Statistical conclusion (p-value, Cohen's d, recommendation pill)
 *
 * No external chart library. All SVG is hand-rolled, consistent with
 * the Sparkline pattern in EvalDashboard.tsx.
 */

import { useState } from 'react'
import { clsx } from 'clsx'
import { GitCompare, Loader2, AlertTriangle, Info } from 'lucide-react'
import { useEvalStore } from '../../store/evalStore'
import type {
  ABConfig,
  ABConfigMode,
  ABResult,
  ABStats,
  ABRecommendation,
} from '../../../../shared/eval-types'

// ─── Main component ───────────────────────────────────────────────────────────

export function ABCompareTab() {
  const { profiles, abResult, abLoading, runABComparison, clearABResult } = useEvalStore()

  const [mode, setMode] = useState<ABConfigMode>('time_range')

  // time_range inputs
  const [aDateFrom, setADateFrom] = useState('')
  const [aDateTo, setADateTo] = useState('')
  const [bDateFrom, setBDateFrom] = useState('')
  const [bDateTo, setBDateTo] = useState('')

  // profile inputs
  const [aProfileId, setAProfileId] = useState('')
  const [bProfileId, setBProfileId] = useState('')

  const canCompare =
    mode === 'time_range'
      ? Boolean(aDateFrom || aDateTo) && Boolean(bDateFrom || bDateTo)
      : Boolean(aProfileId) && Boolean(bProfileId) && aProfileId !== bProfileId

  const handleCompare = async () => {
    const profileA = profiles.find((p) => p.id === aProfileId)
    const profileB = profiles.find((p) => p.id === bProfileId)

    const config: ABConfig = {
      mode,
      ...(mode === 'time_range'
        ? {
            aDateFrom: aDateFrom || undefined,
            aDateTo: aDateTo ? `${aDateTo}T23:59:59` : undefined,
            bDateFrom: bDateFrom || undefined,
            bDateTo: bDateTo ? `${bDateTo}T23:59:59` : undefined,
          }
        : { aProfileId, bProfileId }),
      aLabel:
        mode === 'time_range'
          ? `${aDateFrom || '—'} → ${aDateTo || '—'}`
          : (profileA?.name ?? 'Config A'),
      bLabel:
        mode === 'time_range'
          ? `${bDateFrom || '—'} → ${bDateTo || '—'}`
          : (profileB?.name ?? 'Config B'),
    }
    await runABComparison(config)
  }

  const handleModeChange = (m: ABConfigMode) => {
    setMode(m)
    clearABResult()
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto px-5 py-4 gap-5">
      {/* ── Header ── */}
      <div className="flex items-start gap-2">
        <GitCompare size={15} className="text-accent-blue shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <h3 className="text-xs font-semibold text-text-primary">A/B Comparison</h3>
          <p className="text-2xs text-text-muted mt-0.5">
            Compare two agent configurations using Mann-Whitney U + Cohen&apos;s d significance
            testing
          </p>
        </div>
        {abResult && (
          <button
            type="button"
            onClick={clearABResult}
            className="shrink-0 text-2xs text-text-muted hover:text-text-secondary underline transition-colors"
          >
            Reset
          </button>
        )}
      </div>

      {/* ── Mode selector ── */}
      <div className="flex flex-col gap-1.5">
        <span className="text-2xs font-medium text-text-muted uppercase tracking-wide">
          Compare by
        </span>
        <div className="flex rounded overflow-hidden border border-border-subtle w-fit">
          {(['time_range', 'profile'] as ABConfigMode[]).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => handleModeChange(m)}
              className={clsx(
                'px-3 py-1.5 text-2xs font-medium transition-colors',
                mode === m
                  ? 'bg-accent-blue text-white'
                  : 'text-text-muted hover:text-text-primary hover:bg-surface-overlay'
              )}
            >
              {m === 'time_range' ? 'Time Range' : 'Profile'}
            </button>
          ))}
        </div>
      </div>

      {/* ── Config input panels ── */}
      <div className="grid grid-cols-2 gap-4">
        <ConfigPanel label="Config A" labelColor="#6366f1">
          {mode === 'time_range' ? (
            <DateRangeInputs
              from={aDateFrom}
              to={aDateTo}
              onFromChange={setADateFrom}
              onToChange={setADateTo}
              prefix="config-a"
            />
          ) : (
            <ProfileSelect
              value={aProfileId}
              profiles={profiles}
              excludeId={bProfileId}
              onChange={setAProfileId}
            />
          )}
        </ConfigPanel>

        <ConfigPanel label="Config B" labelColor="#22c55e">
          {mode === 'time_range' ? (
            <DateRangeInputs
              from={bDateFrom}
              to={bDateTo}
              onFromChange={setBDateFrom}
              onToChange={setBDateTo}
              prefix="config-b"
            />
          ) : (
            <ProfileSelect
              value={bProfileId}
              profiles={profiles}
              excludeId={aProfileId}
              onChange={setBProfileId}
            />
          )}
        </ConfigPanel>
      </div>

      {/* ── Compare button ── */}
      <button
        type="button"
        onClick={() => void handleCompare()}
        disabled={!canCompare || abLoading}
        className={clsx(
          'flex items-center justify-center gap-2 px-4 py-2 rounded text-2xs font-semibold transition-colors w-fit',
          canCompare && !abLoading
            ? 'bg-accent-blue hover:bg-accent-hover text-white'
            : 'bg-surface-overlay text-text-muted cursor-not-allowed'
        )}
      >
        {abLoading ? (
          <>
            <Loader2 size={12} className="animate-spin" />
            Comparing…
          </>
        ) : (
          <>
            <GitCompare size={12} />
            Run Comparison
          </>
        )}
      </button>

      {/* ── Results ── */}
      {abResult && !abLoading && <ResultsSection result={abResult} />}

      {/* ── Empty state — shows a labelled preview of the results layout ── */}
      {!abResult && !abLoading && <CompareEmptyState />}
    </div>
  )
}

// ─── Config panel wrapper ─────────────────────────────────────────────────────

interface ConfigPanelProps {
  label: string
  labelColor: string
  children: React.ReactNode
}

function ConfigPanel({ label, labelColor, children }: Readonly<ConfigPanelProps>) {
  return (
    <div className="flex flex-col gap-2 p-3 rounded border border-border-subtle bg-surface-raised">
      <div className="flex items-center gap-1.5">
        <div className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: labelColor }} />
        <span className="text-2xs font-semibold text-text-primary">{label}</span>
      </div>
      {children}
    </div>
  )
}

// ─── Date range inputs ────────────────────────────────────────────────────────

/** Returns "YYYY-MM-DD" string for a given offset from today (0 = today, -7 = 7 days ago). */
function offsetDate(daysFromToday: number): string {
  const d = new Date()
  d.setDate(d.getDate() + daysFromToday)
  return d.toISOString().slice(0, 10)
}

const DATE_PRESETS = [
  { label: 'Today', from: () => offsetDate(0), to: () => offsetDate(0) },
  { label: 'Last 7d', from: () => offsetDate(-6), to: () => offsetDate(0) },
  { label: 'Last 30d', from: () => offsetDate(-29), to: () => offsetDate(0) },
  { label: 'Last 90d', from: () => offsetDate(-89), to: () => offsetDate(0) },
] as const

interface DateRangeInputsProps {
  from: string
  to: string
  onFromChange: (v: string) => void
  onToChange: (v: string) => void
  prefix: string // used for htmlFor/id pairing
}

function DateRangeInputs({
  from,
  to,
  onFromChange,
  onToChange,
  prefix,
}: Readonly<DateRangeInputsProps>) {
  // colorScheme: 'dark' is critical in Electron dark-theme apps — without it,
  // the native date-picker calendar popup renders with dark text on dark background
  // making it appear broken even though it is working.
  const inputStyle: React.CSSProperties = { colorScheme: 'dark' }
  const inputCls =
    'w-full px-2 py-1.5 text-2xs bg-surface-base border border-border-subtle rounded ' +
    'focus:outline-none focus:border-accent-blue text-text-primary'

  return (
    <div className="flex flex-col gap-2">
      {/* Quick preset buttons */}
      <div className="flex flex-wrap gap-1">
        {DATE_PRESETS.map((p) => {
          const active = from === p.from() && to === p.to()
          return (
            <button
              key={p.label}
              type="button"
              onClick={() => {
                onFromChange(p.from())
                onToChange(p.to())
              }}
              className={clsx(
                'px-2 py-0.5 text-2xs rounded border transition-colors',
                active
                  ? 'bg-accent-blue/20 border-accent-blue/50 text-accent-blue font-medium'
                  : 'border-border-subtle text-text-muted hover:text-text-primary hover:border-border-default'
              )}
            >
              {p.label}
            </button>
          )
        })}
      </div>

      {/* Manual date inputs */}
      <div className="flex items-center gap-1.5">
        <div className="flex flex-col gap-0.5 flex-1">
          <label
            htmlFor={`${prefix}-from`}
            className="text-2xs text-text-muted uppercase tracking-wide"
          >
            From
          </label>
          <input
            id={`${prefix}-from`}
            type="date"
            value={from}
            onChange={(e) => onFromChange(e.target.value)}
            className={inputCls}
            style={inputStyle}
          />
        </div>
        <span className="text-2xs text-text-muted mt-3 shrink-0">→</span>
        <div className="flex flex-col gap-0.5 flex-1">
          <label
            htmlFor={`${prefix}-to`}
            className="text-2xs text-text-muted uppercase tracking-wide"
          >
            To
          </label>
          <input
            id={`${prefix}-to`}
            type="date"
            value={to}
            onChange={(e) => onToChange(e.target.value)}
            className={inputCls}
            style={inputStyle}
          />
        </div>
      </div>

      {/* Selected range hint */}
      {from && to && (
        <p className="text-2xs text-text-muted">
          {from} → {to}
        </p>
      )}
    </div>
  )
}

// ─── Profile select ───────────────────────────────────────────────────────────

interface ProfileSelectProps {
  value: string
  profiles: Array<{ id: string; name: string }>
  excludeId: string
  onChange: (v: string) => void
}

function ProfileSelect({ value, profiles, excludeId, onChange }: Readonly<ProfileSelectProps>) {
  return (
    <select
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className="w-full px-2 py-1.5 text-2xs bg-surface-base border border-border-subtle rounded focus:outline-none focus:border-accent-blue text-text-primary cursor-pointer"
    >
      <option value="">Select profile…</option>
      {profiles
        .filter((p) => p.id !== excludeId)
        .map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
    </select>
  )
}

// ─── Results section ──────────────────────────────────────────────────────────

function ResultsSection({ result }: Readonly<{ result: ABResult }>) {
  const { configA: a, configB: b } = result

  const noData = a.sampleSize === 0 || b.sampleSize === 0

  return (
    <div className="flex flex-col gap-5">
      {/* Insufficient data warning */}
      {result.insufficientData &&
        !noData &&
        (() => {
          const aSuffix = a.sampleSize === 1 ? '' : 's'
          const bSuffix = b.sampleSize === 1 ? '' : 's'
          const insufficientLabel =
            a.sampleSize < 20
              ? `Config A has only ${a.sampleSize} run${aSuffix}`
              : `Config B has only ${b.sampleSize} run${bSuffix}`
          return (
            <div className="flex items-start gap-2 px-3 py-2 rounded border border-accent-orange/30 bg-accent-orange/10 text-2xs text-accent-orange">
              <AlertTriangle size={12} className="shrink-0 mt-0.5" />
              <span>
                {insufficientLabel} — fewer than 20 runs. Results are indicative only, not
                statistically reliable.
              </span>
            </div>
          )
        })()}

      {/* No data at all */}
      {noData ? (
        <div className="flex items-center gap-2 px-3 py-2.5 rounded border border-border-subtle bg-surface-raised text-2xs text-text-muted">
          <Info size={12} className="shrink-0" />
          <span>
            No eval runs found for{' '}
            <span className="font-medium text-text-secondary">
              {a.sampleSize === 0 ? a.label : b.label}
            </span>
            {'. Adjust the date range or profile selection.'}
          </span>
        </div>
      ) : (
        <>
          {/* ── Score distribution histograms ── */}
          <div className="flex flex-col gap-2">
            <div>
              <span className="text-2xs font-semibold text-text-primary">Score Distribution</span>
              <p className="text-2xs text-text-muted mt-0.5">
                How often each score bucket (0–100%) was achieved. Taller bars = more runs landed in
                that range. Ideally both configs should peak toward 100%.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-0 bg-surface-raised rounded border border-border-subtle/50 overflow-hidden">
              <ScoreHistogram
                buckets={a.histogramBuckets}
                color="#6366f1"
                label={a.label}
                sampleSize={a.sampleSize}
                mean={a.mean}
              />
              <div className="border-l border-border-subtle/50">
                <ScoreHistogram
                  buckets={b.histogramBuckets}
                  color="#22c55e"
                  label={b.label}
                  sampleSize={b.sampleSize}
                  mean={b.mean}
                />
              </div>
            </div>
          </div>

          {/* ── Mean ± 1σ overlap bar ── */}
          <div className="flex flex-col gap-2">
            <div>
              <span className="text-2xs font-semibold text-text-primary">
                Mean ± 1σ Score Range
              </span>
              <p className="text-2xs text-text-muted mt-0.5">
                The vertical line is the <strong className="text-text-secondary">mean score</strong>
                . The shaded band shows ±1 standard deviation — how spread out results are.
                Overlapping bands mean similar consistency; a rightward mean = better average
                performance.
              </p>
            </div>
            <div className="px-4 py-4 bg-surface-raised rounded border border-border-subtle/50">
              <OverlapRangeBar statsA={a} statsB={b} />
            </div>
          </div>

          {/* ── Stat summary table ── */}
          <div className="flex flex-col gap-2">
            <div>
              <span className="text-2xs font-semibold text-text-primary">Summary Statistics</span>
              <p className="text-2xs text-text-muted mt-0.5">
                Side-by-side comparison of key metrics. The{' '}
                <strong className="text-text-secondary">Δ column</strong> shows Config B minus
                Config A — green means B improved, red means B regressed.
              </p>
            </div>
            <StatTable statsA={a} statsB={b} />
          </div>

          {/* ── Statistical conclusion ── */}
          <ConclusionBlock result={result} />
        </>
      )}
    </div>
  )
}

// ─── Score distribution histogram ────────────────────────────────────────────

interface ScoreHistogramProps {
  buckets: number[] // 10 values: counts for 0-10%, 10-20%, …, 90-100%
  color: string
  label: string
  sampleSize: number
  mean: number // 0–1, drawn as a vertical mean line
}

function ScoreHistogram({
  buckets,
  color,
  label,
  sampleSize,
  mean,
}: Readonly<ScoreHistogramProps>) {
  const [hoveredBar, setHoveredBar] = useState<number | null>(null)

  // Full-width: SVG viewBox stretches to container; use % widths via explicit numbers
  const W = 320
  const H = 140
  const PAD = { top: 10, right: 16, bottom: 32, left: 36 }
  const plotH = H - PAD.top - PAD.bottom
  const plotW = W - PAD.left - PAD.right
  const barCount = buckets.length // 10
  const gap = 3
  const barW = Math.floor((plotW - (barCount - 1) * gap) / barCount)
  const maxCount = Math.max(...buckets, 1)
  const truncatedLabel = label.length > 26 ? `${label.slice(0, 24)}…` : label

  // x position of mean line (mean is 0–1 mapped across plotW)
  const meanX = PAD.left + mean * plotW
  const meanPct = `${(mean * 100).toFixed(1)}%`

  // Tooltip data for hovered bar
  const tooltip = (() => {
    if (hoveredBar === null) return null
    const count = buckets[hoveredBar]
    const pct = sampleSize > 0 ? ((count / sampleSize) * 100).toFixed(0) : '0'
    const rangeStart = hoveredBar * 10
    const rangeEnd = rangeStart + 10
    const barCx = PAD.left + hoveredBar * (barW + gap) + barW / 2
    const barTopY = PAD.top + plotH - Math.max((count / maxCount) * plotH, count > 0 ? 2 : 0)
    // Tooltip box dimensions
    const TW = 72
    const TH = 36
    const TX = Math.min(Math.max(barCx - TW / 2, PAD.left), W - PAD.right - TW)
    const TY = barTopY - TH - 6
    return { count, pct, rangeStart, rangeEnd, TX, TY, TW, TH, barCx }
  })()

  return (
    <div className="flex flex-col gap-1 p-4">
      {/* Config label */}
      <div className="flex items-center justify-between mb-1">
        <div className="flex items-center gap-1.5">
          <div className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: color }} />
          <span className="text-2xs font-semibold text-text-primary" title={label}>
            {truncatedLabel}
          </span>
        </div>
        <span className="text-2xs text-text-muted">
          {sampleSize} {sampleSize === 1 ? 'run' : 'runs'}
        </span>
      </div>

      <svg width="100%" viewBox={`0 0 ${W} ${H}`} style={{ overflow: 'visible' }}>
        {/* y-axis line */}
        <line
          x1={PAD.left}
          y1={PAD.top}
          x2={PAD.left}
          y2={PAD.top + plotH}
          strokeWidth={0.5}
          className="stroke-border-default"
        />
        {/* x-axis baseline */}
        <line
          x1={PAD.left}
          y1={PAD.top + plotH}
          x2={W - PAD.right}
          y2={PAD.top + plotH}
          strokeWidth={0.5}
          className="stroke-border-default"
        />

        {/* y-axis count labels: 0, max/2, max */}
        {(['bottom', 'mid', 'top'] as const).map((pos) => {
          let val: number
          if (pos === 'bottom') val = 0
          else if (pos === 'mid') val = Math.round(maxCount / 2)
          else val = maxCount
          const yPos = PAD.top + plotH - (val / maxCount) * plotH
          return (
            <g key={`y-${pos}`}>
              <line
                x1={PAD.left - 3}
                y1={yPos}
                x2={PAD.left}
                y2={yPos}
                strokeWidth={0.5}
                className="stroke-border-default"
              />
              <text
                x={PAD.left - 5}
                y={yPos + 3}
                fontSize={7}
                textAnchor="end"
                className="fill-text-muted"
              >
                {val}
              </text>
            </g>
          )
        })}

        {/* Bars */}
        {buckets.map((count, i) => {
          const minBarH = count > 0 ? 2 : 0
          const barH = Math.max((count / maxCount) * plotH, minBarH)
          const x = PAD.left + i * (barW + gap)
          const y = PAD.top + plotH - barH
          const showXLabel = i === 0 || i === 4 || i === 9
          let xLabel = ''
          if (i === 0) xLabel = '0%'
          else if (i === 4) xLabel = '50%'
          else xLabel = '100%'
          const bucketKey = `bucket-${i * 10}-${i * 10 + 10}`
          const isHovered = hoveredBar === i
          return (
            <g
              key={bucketKey}
              onMouseEnter={() => setHoveredBar(i)}
              onMouseLeave={() => setHoveredBar(null)}
              style={{ cursor: 'default' }}
            >
              {/* Invisible hit area — full column height for easy hover */}
              <rect x={x} y={PAD.top} width={barW} height={plotH} fill="transparent" />
              {/* Actual bar */}
              <rect
                x={x}
                y={y}
                width={barW}
                height={barH}
                fill={color}
                fillOpacity={isHovered ? 1 : 0.7}
                rx={1.5}
                style={{ transition: 'fill-opacity 0.1s' }}
              />
              {/* Hover highlight ring */}
              {isHovered && (
                <rect
                  x={x - 1}
                  y={y - 1}
                  width={barW + 2}
                  height={barH + 1}
                  fill="none"
                  stroke={color}
                  strokeWidth={1.5}
                  rx={2}
                  opacity={0.8}
                />
              )}
              {showXLabel && (
                <text
                  x={x + barW / 2}
                  y={H - 14}
                  fontSize={7.5}
                  textAnchor="middle"
                  className="fill-text-muted"
                >
                  {xLabel}
                </text>
              )}
            </g>
          )
        })}

        {/* Mean line */}
        <line
          x1={meanX}
          y1={PAD.top - 2}
          x2={meanX}
          y2={PAD.top + plotH}
          stroke={color}
          strokeWidth={1.5}
          strokeDasharray="3 2"
          opacity={0.9}
        />
        {/* Mean label above */}
        <text
          x={meanX}
          y={PAD.top - 5}
          fontSize={7.5}
          textAnchor="middle"
          fill={color}
          fontWeight="bold"
        >
          mean {meanPct}
        </text>

        {/* x-axis title */}
        <text
          x={PAD.left + plotW / 2}
          y={H - 2}
          fontSize={7.5}
          textAnchor="middle"
          className="fill-text-muted"
        >
          Score (0% = fail → 100% = perfect)
        </text>

        {/* y-axis title */}
        <text
          x={8}
          y={PAD.top + plotH / 2}
          fontSize={7}
          textAnchor="middle"
          transform={`rotate(-90, 8, ${PAD.top + plotH / 2})`}
          className="fill-text-muted"
        >
          # runs
        </text>

        {/* Tooltip — rendered last so it's on top */}
        {tooltip !== null && (
          <g style={{ pointerEvents: 'none' }}>
            {/* Stem line from bar to tooltip */}
            <line
              x1={tooltip.barCx}
              y1={tooltip.TY + tooltip.TH}
              x2={tooltip.barCx}
              y2={tooltip.TY + tooltip.TH + 4}
              strokeWidth={1}
              className="stroke-border-muted"
            />
            {/* Box */}
            <rect
              x={tooltip.TX}
              y={tooltip.TY}
              width={tooltip.TW}
              height={tooltip.TH}
              rx={4}
              strokeWidth={1}
              className="stroke-border-default fill-surface-elevated"
            />
            {/* Range label */}
            <text
              x={tooltip.TX + tooltip.TW / 2}
              y={tooltip.TY + 11}
              fontSize={7.5}
              textAnchor="middle"
              fontWeight="500"
              className="fill-text-secondary"
            >
              {tooltip.rangeStart}%–{tooltip.rangeEnd}%
            </text>
            {/* Count */}
            <text
              x={tooltip.TX + tooltip.TW / 2}
              y={tooltip.TY + 22}
              fontSize={9}
              textAnchor="middle"
              fontWeight="bold"
              className="fill-text-primary"
            >
              {tooltip.count} {tooltip.count === 1 ? 'run' : 'runs'}
            </text>
            {/* % of total */}
            <text
              x={tooltip.TX + tooltip.TW / 2}
              y={tooltip.TY + 32}
              fontSize={7}
              textAnchor="middle"
              className="fill-text-muted"
            >
              {tooltip.pct}% of total
            </text>
          </g>
        )}
      </svg>
    </div>
  )
}

// ─── Mean ± 1σ overlap range bar ─────────────────────────────────────────────

function OverlapRangeBar({ statsA, statsB }: Readonly<{ statsA: ABStats; statsB: ABStats }>) {
  const [hoveredRow, setHoveredRow] = useState<'A' | 'B' | null>(null)

  const W = 500
  const H = 110
  const PAD = { left: 36, right: 20, top: 14, bottom: 28 }
  const plotW = W - PAD.left - PAD.right

  const toX = (v: number) => PAD.left + Math.min(Math.max(v, 0), 1) * plotW

  const aLow = Math.max(0, statsA.mean - statsA.stdDev)
  const aHigh = Math.min(1, statsA.mean + statsA.stdDev)
  const bLow = Math.max(0, statsB.mean - statsB.stdDev)
  const bHigh = Math.min(1, statsB.mean + statsB.stdDev)

  const rowH = 22
  const rowGap = 14
  const aY = PAD.top
  const bY = PAD.top + rowH + rowGap

  const tickValues = [0, 0.25, 0.5, 0.75, 1]

  // Tooltip for hovered row
  const rowTooltip = (() => {
    if (hoveredRow === null) return null
    const stats = hoveredRow === 'A' ? statsA : statsB
    const rowY = hoveredRow === 'A' ? aY : bY
    const low = hoveredRow === 'A' ? aLow : bLow
    const high = hoveredRow === 'A' ? aHigh : bHigh
    const TW = 110
    const TH = 42
    const TX = Math.min(Math.max(toX(stats.mean) - TW / 2, PAD.left), W - PAD.right - TW)
    const TY = rowY - TH - 6
    return { stats, low, high, TX, TY, TW, TH, row: hoveredRow }
  })()

  return (
    <div className="flex flex-col gap-3">
      <svg
        width="100%"
        viewBox={`0 0 ${W} ${H}`}
        style={{ overflow: 'visible' }}
        onMouseLeave={() => setHoveredRow(null)}
      >
        {/* Axis line */}
        <line
          x1={PAD.left}
          y1={H - PAD.bottom}
          x2={W - PAD.right}
          y2={H - PAD.bottom}
          strokeWidth={0.5}
          className="stroke-border-default"
        />
        {/* Ticks + labels */}
        {tickValues.map((v) => (
          <g key={v}>
            <line
              x1={toX(v)}
              y1={H - PAD.bottom}
              x2={toX(v)}
              y2={H - PAD.bottom + 4}
              strokeWidth={0.5}
              className="stroke-border-default"
            />
            <text x={toX(v)} y={H - 8} fontSize={8} textAnchor="middle" className="fill-text-muted">
              {(v * 100).toFixed(0)}%
            </text>
          </g>
        ))}

        {/* ── Config A ── */}
        {/* Invisible hit area */}
        <rect
          x={PAD.left}
          y={aY - 2}
          width={plotW}
          height={rowH + 4}
          fill="transparent"
          style={{ cursor: 'default' }}
          onMouseEnter={() => setHoveredRow('A')}
        />
        <text
          x={PAD.left - 6}
          y={aY + rowH / 2 + 3}
          fontSize={8}
          textAnchor="end"
          fill="#6366f1"
          fontWeight="bold"
        >
          A
        </text>
        <rect
          x={toX(aLow)}
          y={aY}
          width={Math.max(toX(aHigh) - toX(aLow), 3)}
          height={rowH}
          fill="#6366f1"
          fillOpacity={hoveredRow === 'A' ? 0.3 : 0.18}
          rx={3}
          style={{ transition: 'fill-opacity 0.1s' }}
        />
        <line
          x1={toX(aLow)}
          y1={aY + 3}
          x2={toX(aLow)}
          y2={aY + rowH - 3}
          stroke="#6366f1"
          strokeWidth={1}
          opacity={0.5}
        />
        <line
          x1={toX(aHigh)}
          y1={aY + 3}
          x2={toX(aHigh)}
          y2={aY + rowH - 3}
          stroke="#6366f1"
          strokeWidth={1}
          opacity={0.5}
        />
        <line
          x1={toX(statsA.mean)}
          y1={aY - 2}
          x2={toX(statsA.mean)}
          y2={aY + rowH + 2}
          stroke="#6366f1"
          strokeWidth={3}
          strokeLinecap="round"
        />
        <text
          x={toX(statsA.mean)}
          y={aY - 5}
          fontSize={8}
          textAnchor="middle"
          fill="#6366f1"
          fontWeight="bold"
        >
          {(statsA.mean * 100).toFixed(1)}%
        </text>

        {/* ── Config B ── */}
        <rect
          x={PAD.left}
          y={bY - 2}
          width={plotW}
          height={rowH + 4}
          fill="transparent"
          style={{ cursor: 'default' }}
          onMouseEnter={() => setHoveredRow('B')}
        />
        <text
          x={PAD.left - 6}
          y={bY + rowH / 2 + 3}
          fontSize={8}
          textAnchor="end"
          fill="#22c55e"
          fontWeight="bold"
        >
          B
        </text>
        <rect
          x={toX(bLow)}
          y={bY}
          width={Math.max(toX(bHigh) - toX(bLow), 3)}
          height={rowH}
          fill="#22c55e"
          fillOpacity={hoveredRow === 'B' ? 0.3 : 0.18}
          rx={3}
          style={{ transition: 'fill-opacity 0.1s' }}
        />
        <line
          x1={toX(bLow)}
          y1={bY + 3}
          x2={toX(bLow)}
          y2={bY + rowH - 3}
          stroke="#22c55e"
          strokeWidth={1}
          opacity={0.5}
        />
        <line
          x1={toX(bHigh)}
          y1={bY + 3}
          x2={toX(bHigh)}
          y2={bY + rowH - 3}
          stroke="#22c55e"
          strokeWidth={1}
          opacity={0.5}
        />
        <line
          x1={toX(statsB.mean)}
          y1={bY - 2}
          x2={toX(statsB.mean)}
          y2={bY + rowH + 2}
          stroke="#22c55e"
          strokeWidth={3}
          strokeLinecap="round"
        />
        <text
          x={toX(statsB.mean)}
          y={bY - 5}
          fontSize={8}
          textAnchor="middle"
          fill="#22c55e"
          fontWeight="bold"
        >
          {(statsB.mean * 100).toFixed(1)}%
        </text>

        {/* x-axis title */}
        <text
          x={PAD.left + plotW / 2}
          y={H - 1}
          fontSize={7.5}
          textAnchor="middle"
          className="fill-text-muted"
        >
          Score (0% = fail → 100% = perfect)
        </text>

        {/* Tooltip — rendered last, on top */}
        {rowTooltip !== null && (
          <g style={{ pointerEvents: 'none' }}>
            <line
              x1={toX(rowTooltip.stats.mean)}
              y1={rowTooltip.TY + rowTooltip.TH}
              x2={toX(rowTooltip.stats.mean)}
              y2={rowTooltip.TY + rowTooltip.TH + 4}
              strokeWidth={1}
              className="stroke-border-muted"
            />
            <rect
              x={rowTooltip.TX}
              y={rowTooltip.TY}
              width={rowTooltip.TW}
              height={rowTooltip.TH}
              rx={4}
              strokeWidth={1}
              className="stroke-border-default fill-surface-elevated"
            />
            <text
              x={rowTooltip.TX + rowTooltip.TW / 2}
              y={rowTooltip.TY + 11}
              fontSize={7.5}
              textAnchor="middle"
              className="fill-text-secondary"
            >
              Config {rowTooltip.row}
            </text>
            <text
              x={rowTooltip.TX + rowTooltip.TW / 2}
              y={rowTooltip.TY + 22}
              fontSize={9}
              textAnchor="middle"
              fontWeight="bold"
              className="fill-text-primary"
            >
              Mean {(rowTooltip.stats.mean * 100).toFixed(1)}%
            </text>
            <text
              x={rowTooltip.TX + rowTooltip.TW / 2}
              y={rowTooltip.TY + 32}
              fontSize={7}
              textAnchor="middle"
              className="fill-text-muted"
            >
              ±1σ: {(rowTooltip.low * 100).toFixed(1)}% – {(rowTooltip.high * 100).toFixed(1)}%
            </text>
            <text
              x={rowTooltip.TX + rowTooltip.TW / 2}
              y={rowTooltip.TY + 40}
              fontSize={7}
              textAnchor="middle"
              className="fill-text-muted"
            >
              σ = {(rowTooltip.stats.stdDev * 100).toFixed(1)}%
            </text>
          </g>
        )}
      </svg>

      {/* Legend */}
      <div className="flex items-center gap-5 px-1">
        <div className="flex items-center gap-1.5">
          <div className="w-4 h-1 rounded" style={{ background: 'rgba(99,102,241,0.5)' }} />
          <span className="text-2xs text-text-muted">
            Shaded band = ±1 std deviation (spread of scores)
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <div className="w-0.5 h-3 rounded" style={{ background: '#6366f1' }} />
          <span className="text-2xs text-text-muted">Vertical line = mean score</span>
        </div>
        <div className="flex items-center gap-1.5 ml-auto">
          <span className="text-2xs text-text-muted">Wider band = more variable results</span>
        </div>
      </div>
    </div>
  )
}

// ─── Stat summary table ───────────────────────────────────────────────────────

function StatTable({ statsA, statsB }: Readonly<{ statsA: ABStats; statsB: ABStats }>) {
  const fmt = (v: number) => `${(v * 100).toFixed(1)}%`
  const fmtDelta = (a: number, b: number) => {
    const d = (b - a) * 100
    const sign = d > 0 ? '+' : ''
    return `${sign}${d.toFixed(1)}%`
  }
  const deltaColor = (a: number, b: number) => {
    const d = b - a
    if (Math.abs(d) < 0.005) return 'text-text-muted'
    return d > 0 ? 'text-accent-green' : 'text-accent-red'
  }

  const rows: Array<{
    label: string
    desc: string
    a: string
    b: string
    delta: string
    deltaColorClass: string
  }> = [
    {
      label: 'Mean score',
      desc: 'Average score across all runs (higher = better)',
      a: fmt(statsA.mean),
      b: fmt(statsB.mean),
      delta: fmtDelta(statsA.mean, statsB.mean),
      deltaColorClass: deltaColor(statsA.mean, statsB.mean),
    },
    {
      label: 'Std deviation',
      desc: 'How spread out scores are — lower = more consistent',
      a: fmt(statsA.stdDev),
      b: fmt(statsB.stdDev),
      delta: '—',
      deltaColorClass: 'text-text-muted',
    },
    {
      label: 'Pass rate',
      desc: '% of runs that scored ≥ 0.7 (passed the quality threshold)',
      a: fmt(statsA.passRate),
      b: fmt(statsB.passRate),
      delta: fmtDelta(statsA.passRate, statsB.passRate),
      deltaColorClass: deltaColor(statsA.passRate, statsB.passRate),
    },
    {
      label: 'Median',
      desc: 'Middle score — less affected by outliers than the mean',
      a: fmt(statsA.median),
      b: fmt(statsB.median),
      delta: fmtDelta(statsA.median, statsB.median),
      deltaColorClass: deltaColor(statsA.median, statsB.median),
    },
    {
      label: 'Sample size',
      desc: 'Number of eval runs included (≥ 20 recommended for reliable stats)',
      a: String(statsA.sampleSize),
      b: String(statsB.sampleSize),
      delta: '—',
      deltaColorClass: 'text-text-muted',
    },
  ]

  return (
    <div className="overflow-hidden rounded border border-border-subtle/50">
      <table className="w-full text-2xs">
        <thead>
          <tr className="bg-surface-raised border-b border-border-subtle/50">
            <th
              className="px-3 py-2.5 text-left font-medium text-text-muted"
              style={{ width: '40%' }}
            >
              Metric
            </th>
            <th
              className="px-3 py-2.5 text-right font-semibold"
              style={{ color: '#6366f1', width: '15%' }}
            >
              Config A
            </th>
            <th
              className="px-3 py-2.5 text-right font-semibold"
              style={{ color: '#22c55e', width: '15%' }}
            >
              Config B
            </th>
            <th
              className="px-3 py-2.5 text-right font-medium text-text-muted"
              style={{ width: '12%' }}
            >
              Δ (B−A)
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr
              key={row.label}
              className={clsx(
                'border-b border-border-subtle/30 last:border-0',
                i % 2 === 0 ? 'bg-surface-base' : 'bg-surface-raised/40'
              )}
            >
              <td className="px-3 py-2.5">
                <span className="block text-2xs font-medium text-text-primary">{row.label}</span>
                <span className="block text-2xs text-text-muted mt-0.5 leading-relaxed">
                  {row.desc}
                </span>
              </td>
              <td className="px-3 py-2.5 text-right font-mono text-xs font-semibold text-text-primary">
                {row.a}
              </td>
              <td className="px-3 py-2.5 text-right font-mono text-xs font-semibold text-text-primary">
                {row.b}
              </td>
              <td
                className={clsx(
                  'px-3 py-2.5 text-right font-mono text-xs font-bold',
                  row.deltaColorClass
                )}
              >
                {row.delta}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// ─── Statistical conclusion block ────────────────────────────────────────────

const REC_CONFIG: Record<ABRecommendation, { label: string; cls: string }> = {
  improvement: {
    label: '✓ Statistically significant improvement',
    cls: 'bg-accent-green/15 text-accent-green border-accent-green/30',
  },
  regression: {
    label: '✕ Statistically significant regression',
    cls: 'bg-accent-red/15 text-accent-red border-accent-red/30',
  },
  no_difference: {
    label: '~ No significant difference (p ≥ 0.05)',
    cls: 'bg-accent-orange/10 text-accent-orange border-accent-orange/30',
  },
  insufficient_data: {
    label: '⚠ Insufficient data — below 20-run minimum',
    cls: 'bg-surface-overlay text-text-muted border-border-subtle',
  },
}

function effectSizeLabel(val: number): string {
  const abs = Math.abs(val)
  if (abs < 0.2) return 'negligible'
  if (abs < 0.5) return 'small'
  if (abs < 0.8) return 'medium'
  return 'large'
}

// ─── Empty state — ghost preview of the results layout ───────────────────────

/** Faint ghost bars drawn at a fixed "normal distribution" shape for preview. */
function GhostHistogram({ color }: Readonly<{ color: string }>) {
  const bars = [2, 4, 9, 18, 24, 22, 14, 7, 3, 1]
  const maxVal = Math.max(...bars)
  return (
    <svg width={70} height={50} aria-hidden="true">
      {bars.map((h, i) => (
        <rect
          key={`ghost-${color}-${i}`}
          x={i * 7 + 1}
          y={44 - Math.round((h / maxVal) * 38)}
          width={5}
          height={Math.round((h / maxVal) * 38)}
          fill={color}
          fillOpacity={0.4}
          rx={1}
        />
      ))}
    </svg>
  )
}

function CompareEmptyState() {
  return (
    <div className="flex flex-col gap-4 mt-1">
      {/* ── Instruction hint ── */}
      <div className="flex flex-col items-center gap-2 py-3">
        <div className="w-9 h-9 rounded-full bg-accent-blue/10 border border-accent-blue/20 flex items-center justify-center">
          <GitCompare size={16} className="text-accent-blue opacity-60" />
        </div>
        <p className="text-2xs text-text-muted text-center max-w-[260px] leading-relaxed">
          Select two configurations above and click{' '}
          <span className="text-text-secondary font-medium">Run Comparison</span> to see:
        </p>
      </div>

      {/* ── Ghost preview of the 4 results sections ── */}
      <div className="flex flex-col gap-3 opacity-25 pointer-events-none select-none">
        {/* Score Distribution ghost */}
        <div className="flex flex-col gap-1.5">
          <div className="h-2 w-28 rounded bg-surface-overlay" />
          <div className="flex items-center justify-center gap-6 px-4 py-4 bg-surface-raised rounded border border-border-subtle/50">
            <div className="flex flex-col items-center gap-1">
              <div className="h-2 w-16 rounded bg-surface-overlay" />
              <GhostHistogram color="#6366f1" />
              <div className="h-1.5 w-10 rounded bg-surface-overlay" />
            </div>
            <div className="self-stretch w-px bg-border-subtle/50" />
            <div className="flex flex-col items-center gap-1">
              <div className="h-2 w-16 rounded bg-surface-overlay" />
              <GhostHistogram color="#22c55e" />
              <div className="h-1.5 w-10 rounded bg-surface-overlay" />
            </div>
          </div>
        </div>

        {/* Mean ± 1σ range ghost */}
        <div className="flex flex-col gap-1.5">
          <div className="h-2 w-24 rounded bg-surface-overlay" />
          <div className="px-4 py-5 bg-surface-raised rounded border border-border-subtle/50 flex flex-col gap-3">
            <div className="relative h-3 w-full rounded bg-surface-overlay/50">
              <div className="absolute left-[15%] top-0 h-full w-[40%] rounded bg-accent-purple/30" />
            </div>
            <div className="relative h-3 w-full rounded bg-surface-overlay/50">
              <div className="absolute left-[30%] top-0 h-full w-[35%] rounded bg-accent-green/30" />
            </div>
          </div>
        </div>

        {/* Summary table ghost */}
        <div className="flex flex-col gap-1.5">
          <div className="h-2 w-16 rounded bg-surface-overlay" />
          <div className="overflow-hidden rounded border border-border-subtle/50">
            {/* header */}
            <div className="flex gap-4 px-3 py-2 bg-surface-raised border-b border-border-subtle/50">
              <div className="h-1.5 w-14 rounded bg-surface-overlay" />
              <div className="ml-auto h-1.5 w-12 rounded bg-accent-purple/30" />
              <div className="h-1.5 w-12 rounded bg-accent-green/30" />
              <div className="h-1.5 w-10 rounded bg-surface-overlay" />
            </div>
            {['Mean score', 'Std deviation', 'Pass rate', 'Median', 'Sample size'].map(
              (label, i) => (
                <div
                  key={label}
                  className={clsx(
                    'flex gap-4 items-center px-3 py-1.5 border-b border-border-subtle/30 last:border-0',
                    i % 2 === 0 ? 'bg-surface-base' : 'bg-surface-raised/40'
                  )}
                >
                  <div className="h-1.5 w-16 rounded bg-surface-overlay" />
                  <div className="ml-auto h-1.5 w-10 rounded bg-surface-overlay" />
                  <div className="h-1.5 w-10 rounded bg-surface-overlay" />
                  <div className="h-1.5 w-8 rounded bg-surface-overlay" />
                </div>
              )
            )}
          </div>
        </div>

        {/* Conclusion block ghost */}
        <div className="flex flex-col gap-3 p-3.5 rounded border border-border-subtle bg-surface-raised">
          <div className="h-2 w-36 rounded bg-surface-overlay" />
          <div className="grid grid-cols-2 gap-4">
            <div className="flex flex-col gap-1.5">
              <div className="h-1.5 w-12 rounded bg-surface-overlay" />
              <div className="h-5 w-16 rounded bg-surface-overlay" />
              <div className="h-1.5 w-24 rounded bg-surface-overlay" />
            </div>
            <div className="flex flex-col gap-1.5">
              <div className="h-1.5 w-20 rounded bg-surface-overlay" />
              <div className="h-5 w-12 rounded bg-surface-overlay" />
              <div className="h-1.5 w-20 rounded bg-surface-overlay" />
            </div>
          </div>
          <div className="h-9 rounded border border-border-subtle bg-surface-overlay/40" />
        </div>
      </div>

      {/* ── Feature list below the ghost ── */}
      <div className="flex flex-col gap-1.5 mt-1">
        {[
          { dot: '#6366f1', text: 'Score distribution histograms for each config' },
          { dot: '#22c55e', text: 'Mean ± 1σ overlap range bar' },
          {
            dot: '#f59e0b',
            text: 'Side-by-side stat table (mean, pass rate, median, sample size)',
          },
          { dot: '#6b7280', text: "Statistical conclusion: p-value + Cohen's d + recommendation" },
        ].map(({ dot, text }) => (
          <div key={text} className="flex items-start gap-2">
            <div
              className="w-1.5 h-1.5 rounded-full shrink-0 mt-1"
              style={{ backgroundColor: dot }}
            />
            <span className="text-2xs text-text-muted leading-relaxed">{text}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

// ─── Statistical conclusion block ────────────────────────────────────────────

function ConclusionBlock({ result }: Readonly<{ result: ABResult }>) {
  const { recommendation, pValue, cohensD: d, insufficientData } = result
  const na = insufficientData
  const rec = REC_CONFIG[recommendation]

  // Extract display values to avoid nested ternaries in JSX
  let pValueDisplay = '—'
  let pValueLabel = 'n/a'
  let effectDisplay = 'n/a'
  let dDisplay = '—'
  if (!na) {
    pValueDisplay = pValue < 0.001 ? '<0.001' : pValue.toFixed(3)
    pValueLabel = pValue < 0.05 ? 'significant (p < 0.05)' : 'not significant (p ≥ 0.05)'
    let dirLabel = ''
    if (d < 0) dirLabel = ' (B > A)'
    else if (d > 0) dirLabel = ' (A > B)'
    effectDisplay = `${effectSizeLabel(d)} effect${dirLabel}`
    dDisplay = d.toFixed(2)
  }

  return (
    <div className="flex flex-col gap-4 p-4 rounded border border-border-subtle bg-surface-raised">
      <div>
        <span className="text-2xs font-semibold text-text-primary">Statistical Conclusion</span>
        <p className="text-2xs text-text-muted mt-0.5">
          Based on Mann-Whitney U test (non-parametric — works without assuming normal
          distributions).
        </p>
      </div>

      {/* p-value + Cohen's d side by side */}
      <div className="grid grid-cols-2 gap-4">
        <div className="flex flex-col gap-1 p-3 rounded border border-border-subtle/50 bg-surface-base">
          <span className="text-2xs font-medium text-text-muted uppercase tracking-wide">
            p-value
          </span>
          <span className="text-xl font-mono font-bold text-text-primary">{pValueDisplay}</span>
          <span
            className="text-2xs font-medium"
            style={{ color: pValue < 0.05 && !na ? '#22c55e' : '#6b7280' }}
          >
            {pValueLabel}
          </span>
          <span className="text-2xs text-text-muted mt-1 leading-relaxed">
            Probability the observed difference happened by chance. Below 0.05 = real difference,
            not random noise.
          </span>
        </div>
        <div className="flex flex-col gap-1 p-3 rounded border border-border-subtle/50 bg-surface-base">
          <span className="text-2xs font-medium text-text-muted uppercase tracking-wide">
            Effect size (Cohen&apos;s d)
          </span>
          <span className="text-xl font-mono font-bold text-text-primary">{dDisplay}</span>
          <span className="text-2xs font-medium text-text-secondary">{effectDisplay}</span>
          <span className="text-2xs text-text-muted mt-1 leading-relaxed">
            How large the practical difference is. 0.2 = small, 0.5 = medium, 0.8+ = large. Negative
            = B scored higher.
          </span>
        </div>
      </div>

      {/* Recommendation pill */}
      <div
        className={clsx(
          'flex items-center justify-center px-4 py-3 rounded border text-xs font-bold text-center',
          rec.cls
        )}
      >
        {rec.label}
      </div>
    </div>
  )
}
