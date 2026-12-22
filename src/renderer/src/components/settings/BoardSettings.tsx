/**
 * BoardSettings — Settings > Boards tab.
 * Data privacy, cache policy, disk limits, and enterprise controls.
 */

import { useState, useEffect, useId } from 'react'
import { Save, CheckCircle2, Loader2, HardDrive, Shield, Database } from 'lucide-react'
import { clsx } from 'clsx'
import type { BoardSettings as BoardSettingsType, CacheMode } from '../../../../shared/board-types'
import { Switch } from '../ui'

const CACHE_MODES: { value: CacheMode; label: string; desc: string }[] = [
  {
    value: 'full',
    label: 'Full Cache',
    desc: 'All data cached on disk (fastest, non-sensitive data only)',
  },
  {
    value: 'schema-only',
    label: 'Schema-Only',
    desc: 'Only column names & types stored; results in memory only',
  },
  { value: 'zero', label: 'No Cache', desc: 'Query source directly every time (maximum privacy)' },
]

const DEFAULT_SETTINGS: BoardSettingsType = {
  defaultCacheMode: 'schema-only',
  encryptCache: false,
  autoPurgeDays: 7,
  maxCacheSizeMB: 2048,
  allowQADataSnapshots: false,
  disableFullCacheExternal: false,
  disableExport: false,
}

export function BoardSettings(): JSX.Element {
  const uid = useId()
  const [settings, setSettings] = useState<BoardSettingsType>(DEFAULT_SETTINGS)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    void (async () => {
      try {
        const result = await window.api.invoke('board:settings:get')
        if (result?.ok && result.data) {
          setSettings({ ...DEFAULT_SETTINGS, ...result.data })
        }
      } catch {
        // Use defaults
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  const handleSave = async (): Promise<void> => {
    setSaving(true)
    try {
      await window.api.invoke('board:settings:save', settings)
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
    } finally {
      setSaving(false)
    }
  }

  const update = <K extends keyof BoardSettingsType>(key: K, value: BoardSettingsType[K]): void => {
    setSettings((prev) => ({ ...prev, [key]: value }))
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-5 w-5 animate-spin text-text-muted" />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h3 className="text-lg font-semibold text-text-primary">Board Data Privacy</h3>
        <p className="text-2xs text-text-muted mt-1">
          Configure how MIRA handles board data caching, storage, and privacy.
        </p>
      </div>

      {/* Default Cache Mode */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Database size={14} className="text-text-muted" />
          <h4 className="text-sm font-semibold text-text-primary">Default Cache Mode</h4>
        </div>
        <p className="text-2xs text-text-muted">
          Applied to all new data sources. Per-source overrides available in Board Editor.
        </p>
        <div className="space-y-2">
          {CACHE_MODES.map((mode) => (
            <label
              key={mode.value}
              className={clsx(
                'flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-all',
                settings.defaultCacheMode === mode.value
                  ? 'border-accent/50 bg-accent/5'
                  : 'border-border-subtle bg-surface-raised hover:border-border-default'
              )}
            >
              <input
                type="radio"
                name={`${uid}-cache-mode`}
                checked={settings.defaultCacheMode === mode.value}
                onChange={() => update('defaultCacheMode', mode.value)}
                className="mt-0.5 accent-blue-500"
              />
              <div>
                <div className="text-xs font-medium text-text-primary">{mode.label}</div>
                <div className="text-2xs text-text-muted mt-0.5">{mode.desc}</div>
              </div>
            </label>
          ))}
        </div>
      </section>

      {/* Storage & Encryption */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <HardDrive size={14} className="text-text-muted" />
          <h4 className="text-sm font-semibold text-text-primary">Storage & Encryption</h4>
        </div>

        <Toggle
          label="Encrypt cache at rest (Coming soon)"
          description="Not yet available — the board cache is currently stored unencrypted"
          checked={false}
          onChange={() => {}}
          disabled
        />

        <div className="flex items-center gap-4">
          <div className="flex-1">
            <label className="text-2xs text-text-secondary">Auto-purge after inactivity</label>
            <div className="flex items-center gap-2 mt-1">
              <input
                type="number"
                min={0}
                max={365}
                value={settings.autoPurgeDays}
                onChange={(e) =>
                  update('autoPurgeDays', Math.max(0, parseInt(e.target.value) || 0))
                }
                className="w-20 text-xs bg-surface-overlay border border-border-subtle rounded px-2 py-1.5 text-text-primary focus:outline-none focus:border-accent-blue"
              />
              <span className="text-2xs text-text-muted">days (0 = never)</span>
            </div>
          </div>
          <div className="flex-1">
            <label className="text-2xs text-text-secondary">Max disk cache size</label>
            <div className="flex items-center gap-2 mt-1">
              <input
                type="number"
                min={100}
                max={20480}
                step={100}
                value={settings.maxCacheSizeMB}
                onChange={(e) =>
                  update('maxCacheSizeMB', Math.max(100, parseInt(e.target.value) || 2048))
                }
                className="w-20 text-xs bg-surface-overlay border border-border-subtle rounded px-2 py-1.5 text-text-primary focus:outline-none focus:border-accent-blue"
              />
              <span className="text-2xs text-text-muted">MB</span>
            </div>
          </div>
        </div>
      </section>

      {/* Privacy Controls */}
      <section className="space-y-3">
        <div className="flex items-center gap-2">
          <Shield size={14} className="text-text-muted" />
          <h4 className="text-sm font-semibold text-text-primary">Privacy Controls</h4>
        </div>

        <Toggle
          label="Allow Q&A data snapshots in history"
          description="When disabled, Q&A answers are saved as text only — no raw data slices"
          checked={settings.allowQADataSnapshots}
          onChange={(v) => update('allowQADataSnapshots', v)}
        />

        <Toggle
          label="Disable full cache for external sources"
          description="Only allow Schema-Only or No Cache for Snowflake, Databricks, SQL, and MCP sources"
          checked={settings.disableFullCacheExternal}
          onChange={(v) => update('disableFullCacheExternal', v)}
        />

        <Toggle
          label="Disable data export from boards"
          description="Prevents exporting board data (spec export still allowed)"
          checked={settings.disableExport}
          onChange={(v) => update('disableExport', v)}
        />
      </section>

      {/* Save */}
      <div className="flex justify-end pt-2">
        <button
          onClick={handleSave}
          disabled={saving}
          className={clsx(
            'flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-medium transition-all',
            saved
              ? 'bg-accent-green/15 text-accent-green border border-accent-green/30'
              : 'bg-accent-blue text-white hover:bg-accent-blue'
          )}
        >
          {saving ? (
            <Loader2 size={13} className="animate-spin" />
          ) : saved ? (
            <CheckCircle2 size={13} />
          ) : (
            <Save size={13} />
          )}
          {saved ? 'Saved' : 'Save Settings'}
        </button>
      </div>
    </div>
  )
}

// ─── Toggle helper ────────────────────────────────────────────────────────────

function Toggle({
  label,
  description,
  checked,
  onChange,
  disabled = false,
}: {
  label: string
  description: string
  checked: boolean
  onChange: (value: boolean) => void
  disabled?: boolean
}): JSX.Element {
  return (
    <div
      className={clsx(
        'flex items-center justify-between gap-6 py-3 border-b border-border-subtle last:border-0',
        disabled && 'opacity-60'
      )}
    >
      <div className="min-w-0">
        <div className="text-sm font-medium text-text-primary">{label}</div>
        <div className="text-xs text-text-muted mt-0.5">{description}</div>
      </div>
      <Switch checked={checked} onChange={onChange} disabled={disabled} label={label} />
    </div>
  )
}
