/**
 * EvalSettings — Settings > Evals tab.
 * REQ-09, REQ-10 (local-only mode), REQ-18 (worker resource controls)
 */

import { useState, useEffect, useId } from 'react'
import { clsx } from 'clsx'
import { useEvalStore } from '../../store/evalStore'
import { Loader2, Database, Shield, Cpu, Save, CheckCircle2, Trash2 } from 'lucide-react'

function getDbSizeDisplay(dbSize: number | undefined): string {
  if (!dbSize || dbSize < 1024 * 1024) return '< 0.1'
  return (dbSize / 1024 / 1024).toFixed(1)
}

function getDbSizeCardClass(critical: boolean, warning: boolean): string {
  if (critical) return 'bg-accent-red/8 border-accent-red/30'
  if (warning) return 'bg-accent-orange/8 border-accent-orange/30'
  return 'bg-surface-raised border-border-default'
}

function getDbSizeTextClass(critical: boolean, warning: boolean): string {
  if (critical) return 'text-accent-red'
  if (warning) return 'text-accent-orange'
  return 'text-text-secondary'
}

export function EvalSettings() {
  const { settings, loadSettings, saveSettings } = useEvalStore()

  const uid = useId()
  const retentionId = `${uid}-retention`
  const concurrencyId = `${uid}-concurrency`

  const [localOnly, setLocalOnly] = useState(false)
  const [evalEnabled, setEvalEnabled] = useState(false)
  const [retentionDays, setRetentionDays] = useState(90)
  const [llmConcurrency, setLlmConcurrency] = useState(2)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [cleaning, setCleaning] = useState(false)
  const [cleanResult, setCleanResult] = useState<{ deleted: number; newSizeBytes: number } | null>(
    null
  )

  // Sync local form state whenever the Zustand store's settings object updates.
  // This covers: (a) initial mount when settings are already cached from a prior
  // tab visit, (b) after loadSettings() resolves and writes to the store.
  useEffect(() => {
    setLocalOnly((settings['eval.localOnlyMode'] as boolean | undefined) ?? false)
    setEvalEnabled((settings['eval.enabled'] as boolean | undefined) ?? false)
    setRetentionDays((settings['eval.retentionDays'] as number | undefined) ?? 90)
    setLlmConcurrency((settings['eval.llmConcurrency'] as number | undefined) ?? 2)
  }, [settings])

  // Fetch fresh settings from the backend once per mount so the store stays
  // up-to-date (e.g. after an external change or first-ever load).
  useEffect(() => {
    void loadSettings()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleSave = async () => {
    setSaving(true)
    try {
      await saveSettings({
        'eval.localOnlyMode': localOnly,
        'eval.retentionDays': retentionDays,
        'eval.llmConcurrency': llmConcurrency,
      })
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
    } finally {
      setSaving(false)
    }
  }

  const handleCleanup = async () => {
    setCleaning(true)
    setCleanResult(null)
    try {
      const res = (await globalThis.window.api.invoke('eval:cleanup:now', {})) as {
        ok: boolean
        data: { deleted: number; newSizeBytes: number }
      } | null
      if (res?.ok && res.data) {
        setCleanResult(res.data)
        // Refresh settings to get updated DB size
        await loadSettings()
      }
    } finally {
      setCleaning(false)
    }
  }

  const dbSize = settings['eval.dbSizeBytes'] as number | undefined
  const dbSizeDisplay = getDbSizeDisplay(dbSize)
  const dbSizeWarning = (dbSize ?? 0) > 500 * 1024 * 1024
  const dbSizeCritical = (dbSize ?? 0) > 1024 * 1024 * 1024

  // Fill % for concurrency slider (1–4 range)
  const concurrencyFillPct = ((llmConcurrency - 1) / 3) * 100

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-semibold text-text-primary mb-1">Evaluation Framework</h3>
        <p className="text-xs text-text-muted">
          Configure how MIRA automatically evaluates agent responses.
        </p>
      </div>

      {/* ── Master enable/disable ── */}
      <label
        aria-label="Enable Automatic Evaluation"
        className="flex items-start gap-3 p-4 rounded-xl bg-surface-raised border-2 cursor-pointer transition-colors hover:bg-surface-overlay"
        style={{ borderColor: evalEnabled ? 'var(--color-mira-500)' : 'var(--border-default)' }}
      >
        <div
          className={clsx(
            'relative flex-shrink-0 mt-0.5 w-9 h-5 rounded-full transition-colors duration-200',
            evalEnabled ? 'bg-accent-blue' : 'bg-border-default'
          )}
          aria-hidden="true"
        >
          <span
            className={clsx(
              'absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform duration-200',
              evalEnabled ? 'translate-x-4' : 'translate-x-0'
            )}
          />
        </div>
        <input
          type="checkbox"
          className="sr-only"
          checked={evalEnabled}
          onChange={(e) => {
            const next = e.target.checked
            setEvalEnabled(next)
            // Persist immediately so the preference survives tab switches
            // without requiring the user to hit "Save Settings".
            void saveSettings({ 'eval.enabled': next })
          }}
        />
        <div>
          <p className="text-xs font-semibold text-text-primary">Enable Automatic Evaluation</p>
          <p className="text-2xs text-text-muted mt-0.5 leading-relaxed">
            When enabled, every agent response is automatically captured and evaluated against your
            active eval profiles. Turn this off to stop all new captures — existing results are
            unaffected.
          </p>
        </div>
      </label>
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <Shield size={13} className="text-text-muted" />
          <span className="text-xs font-semibold text-text-secondary uppercase tracking-wider">
            Privacy
          </span>
        </div>
        <label className="flex items-start gap-3 p-3 rounded-lg bg-surface-raised border border-border-default cursor-pointer hover:bg-surface-overlay transition-colors">
          {/* Toggle track */}
          <div
            className={clsx(
              'relative flex-shrink-0 mt-0.5 w-9 h-5 rounded-full transition-colors duration-200',
              localOnly ? 'bg-accent-green' : 'bg-border-default'
            )}
            aria-hidden="true"
          >
            <span
              className={clsx(
                'absolute top-0.5 left-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform duration-200',
                localOnly ? 'translate-x-4' : 'translate-x-0'
              )}
            />
          </div>
          <input
            type="checkbox"
            className="sr-only"
            checked={localOnly}
            onChange={(e) => setLocalOnly(e.target.checked)}
          />
          <div>
            <p className="text-xs font-medium text-text-primary">Local-Only Mode</p>
            <p className="text-2xs text-text-muted mt-0.5 leading-relaxed">
              When enabled, all LLM judge evals are disabled. Only rule-based and metric evals run.
              No agent response content leaves your device.
            </p>
          </div>
        </label>
      </div>

      {/* ── Data Retention ── */}
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <Database size={13} className="text-text-muted" />
          <span className="text-xs font-semibold text-text-secondary uppercase tracking-wider">
            Data Retention
          </span>
        </div>
        <div>
          <label htmlFor={retentionId} className="block text-xs text-text-secondary mb-1.5">
            Keep eval results for
          </label>
          <div className="relative inline-block">
            <select
              id={retentionId}
              value={retentionDays}
              onChange={(e) => setRetentionDays(Number(e.target.value))}
              className="appearance-none bg-surface-raised border border-border-default rounded px-3 py-1.5 text-sm text-text-primary pr-8 focus:outline-none focus:border-accent-blue"
            >
              <option value={7}>7 days</option>
              <option value={30}>30 days</option>
              <option value={90}>90 days (default)</option>
              <option value={180}>180 days</option>
              <option value={99999}>Forever</option>
            </select>
            <span className="absolute right-2 top-1/2 -translate-y-1/2 pointer-events-none text-text-muted">
              ▾
            </span>
          </div>
          <p className="text-2xs text-text-muted mt-1.5">
            Older runs are deleted automatically during idle cleanup.
          </p>
        </div>

        {/* DB size — read-only, auto-managed */}
        <div
          className={clsx(
            'flex items-center justify-between p-3 rounded-lg border',
            getDbSizeCardClass(dbSizeCritical, dbSizeWarning)
          )}
        >
          <div>
            <p className="text-xs font-medium text-text-primary">Database size</p>
            <p className="text-2xs text-text-muted mt-0.5">
              evals.db on disk &middot; grows automatically, cannot be set manually
            </p>
          </div>
          <div className="text-right shrink-0">
            <span
              className={clsx(
                'text-sm font-mono font-medium',
                getDbSizeTextClass(dbSizeCritical, dbSizeWarning)
              )}
            >
              {cleanResult ? (cleanResult.newSizeBytes / 1024 / 1024).toFixed(1) : dbSizeDisplay} MB
            </span>
            {cleanResult && (
              <p className="text-2xs text-accent-green mt-0.5">
                ✓ {cleanResult.deleted} {cleanResult.deleted === 1 ? 'run' : 'runs'} removed
              </p>
            )}
          </div>
        </div>

        {dbSizeCritical && (
          <p className="text-xs text-accent-red">
            ⚠ Database exceeds 1 GB. Reduce retention period and run cleanup.
          </p>
        )}
        {dbSizeWarning && !dbSizeCritical && (
          <p className="text-xs text-accent-orange">
            Database is above 500 MB. Consider reducing retention period.
          </p>
        )}

        {/* Run cleanup now */}
        <div className="flex items-center gap-3 p-3 rounded-lg bg-surface-raised border border-border-default">
          <div className="flex-1">
            <p className="text-xs font-medium text-text-primary">Run cleanup now</p>
            <p className="text-2xs text-text-muted mt-0.5">
              Deletes runs older than the retention period and compacts the database.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              void handleCleanup()
            }}
            disabled={cleaning}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-surface-overlay border border-border-default text-xs text-text-secondary hover:text-text-primary hover:bg-surface-raised disabled:opacity-50 transition-colors shrink-0"
          >
            {cleaning ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
            {cleaning ? 'Cleaning…' : 'Clean up'}
          </button>
        </div>
      </div>

      {/* ── Worker Resources ── */}
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <Cpu size={13} className="text-text-muted" />
          <span className="text-xs font-semibold text-text-secondary uppercase tracking-wider">
            Worker Resources
          </span>
        </div>
        <div>
          <label htmlFor={concurrencyId} className="block text-xs text-text-secondary mb-2">
            Max concurrent LLM judge evals:{' '}
            <strong className="text-text-primary">{llmConcurrency}</strong>
          </label>
          <input
            id={concurrencyId}
            type="range"
            min={1}
            max={4}
            step={1}
            value={llmConcurrency}
            onChange={(e) => setLlmConcurrency(Number(e.target.value))}
            className="w-44 h-1.5 rounded-full appearance-none cursor-pointer [&::-webkit-slider-thumb]:w-[14px] [&::-webkit-slider-thumb]:h-[14px] [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-accent-blue [&::-webkit-slider-thumb]:shadow [&::-moz-range-thumb]:w-[14px] [&::-moz-range-thumb]:h-[14px] [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-accent-blue [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:cursor-pointer"
            style={{
              background: `linear-gradient(to right, var(--accent-blue) 0%, var(--accent-blue) ${concurrencyFillPct}%, var(--border-default) ${concurrencyFillPct}%, var(--border-default) 100%)`,
            }}
          />
          <div className="flex justify-between w-44 mt-1">
            {[1, 2, 3, 4].map((n) => (
              <span
                key={n}
                className={clsx(
                  'text-2xs',
                  n === llmConcurrency ? 'text-accent-blue font-medium' : 'text-text-muted'
                )}
              >
                {n}
              </span>
            ))}
          </div>
          <p className="text-2xs text-text-muted mt-1.5">
            Higher = more parallelism but more CPU and AWS API usage. Battery saver auto-reduces to
            1. Changes apply immediately without restart.
          </p>
        </div>
      </div>

      {/* ── Save ── */}
      {(() => {
        let saveIcon = <Save size={14} />
        if (saving) saveIcon = <Loader2 size={14} className="animate-spin" />
        else if (saved) saveIcon = <CheckCircle2 size={14} />
        let saveLabel = 'Save Settings'
        if (saving) saveLabel = 'Saving…'
        else if (saved) saveLabel = 'Saved!'
        return (
          <button
            type="button"
            onClick={() => {
              void handleSave()
            }}
            disabled={saving}
            className={`flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-medium transition-all shadow-sm ${
              saved
                ? 'bg-accent-green text-white shadow-accent-green/30'
                : 'bg-accent-blue hover:bg-accent-blue text-white shadow-accent-blue/30 disabled:opacity-50'
            }`}
          >
            {saveIcon}
            {saveLabel}
          </button>
        )
      })()}
    </div>
  )
}
