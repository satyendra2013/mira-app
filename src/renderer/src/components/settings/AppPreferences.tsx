import { useSettingsStore } from '../../store/settingsStore'
import { Loader2, Save, CheckCircle2, Moon, Sun, Monitor, SlidersHorizontal } from 'lucide-react'
import { useState } from 'react'
import type { AppSettings, Theme, FontSize, LogLevel } from '@shared/types'
import { Switch } from '../ui'

function Toggle({
  label,
  checked,
  onChange,
  hint,
}: {
  label: string
  checked: boolean
  onChange: (v: boolean) => void
  hint?: string
}) {
  return (
    <div className="flex items-start justify-between gap-6 py-3 border-b border-border-subtle last:border-0">
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-text-primary">{label}</p>
        {hint && <p className="text-xs text-text-muted mt-0.5">{hint}</p>}
      </div>
      <Switch checked={checked} onChange={onChange} label={label} className="mt-0.5" />
    </div>
  )
}

/** Card-style selector for themes / font sizes */
function CardSelector<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T
  onChange: (v: T) => void
  options: { value: T; label: string; icon?: React.ReactNode; hint?: string }[]
}) {
  return (
    <div className="flex gap-2">
      {options.map((opt) => {
        const isActive = value === opt.value
        return (
          <button
            key={opt.value}
            onClick={() => onChange(opt.value)}
            className={`flex-1 flex flex-col items-center gap-1.5 px-3 py-3 rounded-xl border text-center transition-all ${
              isActive
                ? 'border-accent-blue bg-accent-blue/10 shadow-sm shadow-accent-blue/20'
                : 'border-border-subtle bg-surface-base hover:bg-surface-overlay hover:border-border-default'
            }`}
          >
            {opt.icon && (
              <span className={isActive ? 'text-accent-blue' : 'text-text-muted'}>{opt.icon}</span>
            )}
            <span
              className={`text-2xs font-semibold ${isActive ? 'text-accent-blue' : 'text-text-secondary'}`}
            >
              {opt.label}
            </span>
            {opt.hint && <span className="text-2xs text-text-muted">{opt.hint}</span>}
          </button>
        )
      })}
    </div>
  )
}

/** Pill group for log level */
function PillGroup<T extends string>({
  value,
  onChange,
  options,
}: {
  value: T
  onChange: (v: T) => void
  options: { value: T; label: string; color?: string }[]
}) {
  return (
    <div className="flex gap-1.5 flex-wrap">
      {options.map((opt) => {
        const isActive = value === opt.value
        return (
          <button
            key={opt.value}
            onClick={() => onChange(opt.value)}
            className={`px-3 py-1 rounded-lg text-2xs font-medium transition-colors ${
              isActive
                ? (opt.color ?? 'bg-accent-blue text-white')
                : 'bg-surface-overlay text-text-secondary hover:bg-surface-raised hover:text-text-primary border border-border-subtle'
            }`}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}

function SectionCard({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border-subtle bg-surface-base overflow-hidden">
      <div className="px-4 py-2.5 border-b border-border-subtle bg-surface-overlay/40">
        <p className="text-2xs font-semibold text-text-secondary uppercase tracking-wider">
          {title}
        </p>
      </div>
      <div className="p-4">{children}</div>
    </div>
  )
}

export function AppPreferences() {
  const { settings, setSettings } = useSettingsStore()
  const prefs = settings?.preferences
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  const [local, setLocal] = useState({
    sendOnEnter: prefs?.sendOnEnter ?? true,
    showIterations: prefs?.showIterations ?? true,
    logLevel: (prefs?.logLevel ?? 'info') as LogLevel,
    autoScroll: prefs?.autoScroll ?? true,
    compactMode: prefs?.compactMode ?? false,
  })

  const set = <K extends keyof typeof local>(k: K, v: (typeof local)[K]) =>
    setLocal((p) => ({ ...p, [k]: v }))

  const applyTheme = async (v: Theme) => {
    if (!settings) return
    const updated: AppSettings = {
      ...settings,
      preferences: { ...settings.preferences, theme: v },
    }
    setSettings(updated)
    await window.api.invoke('settings:save', updated).catch(() => {})
  }

  const applyFontSize = async (v: FontSize) => {
    if (!settings) return
    const updated: AppSettings = {
      ...settings,
      preferences: { ...settings.preferences, fontSize: v },
    }
    setSettings(updated)
    await window.api.invoke('settings:save', updated).catch(() => {})
  }

  const handleSave = async () => {
    if (!settings) return
    setSaving(true)
    try {
      const updated: AppSettings = {
        ...settings,
        preferences: { ...settings.preferences, ...local },
      }
      const result = await window.api.invoke('settings:save', updated)
      if (result.ok) {
        setSettings(result.data)
        setSaved(true)
        setTimeout(() => setSaved(false), 2200)
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-xl bg-accent-purple/10 flex items-center justify-center shrink-0">
          <SlidersHorizontal size={16} className="text-accent-purple" />
        </div>
        <div>
          <h3 className="text-lg font-semibold text-text-primary">Preferences</h3>
          <p className="text-xs text-text-muted mt-0.5">
            Customize the appearance and behaviour of MIRA. Theme and font size apply instantly.
          </p>
        </div>
      </div>

      {/* Appearance */}
      <SectionCard title="Appearance">
        <div className="space-y-4">
          <div className="space-y-2">
            <p className="text-xs font-medium text-text-primary">Theme</p>
            <CardSelector<Theme>
              value={(prefs?.theme ?? 'system') as Theme}
              onChange={(v) => void applyTheme(v)}
              options={[
                {
                  value: 'dark',
                  label: 'Dark',
                  icon: <Moon size={14} />,
                  hint: 'Easy on the eyes',
                },
                {
                  value: 'light',
                  label: 'Light',
                  icon: <Sun size={14} />,
                  hint: 'Bright & clean',
                },
                {
                  value: 'system',
                  label: 'System',
                  icon: <Monitor size={14} />,
                  hint: 'Follows OS',
                },
              ]}
            />
          </div>

          <div className="space-y-2">
            <p className="text-xs font-medium text-text-primary">Font size</p>
            <CardSelector<FontSize>
              value={(prefs?.fontSize ?? 'medium') as FontSize}
              onChange={(v) => void applyFontSize(v)}
              options={[
                { value: 'small', label: 'Small', hint: '13 px' },
                { value: 'medium', label: 'Medium', hint: '15 px' },
                { value: 'large', label: 'Large', hint: '17 px' },
              ]}
            />
          </div>
        </div>
      </SectionCard>

      {/* Behaviour */}
      <SectionCard title="Behaviour">
        <Toggle
          label="Send on Enter"
          hint="Press Enter to send a message. Use Shift+Enter for a new line."
          checked={local.sendOnEnter}
          onChange={(v) => set('sendOnEnter', v)}
        />
        <Toggle
          label="Show reasoning steps"
          hint="Display RLM iteration steps as collapsible panels in the chat."
          checked={local.showIterations}
          onChange={(v) => set('showIterations', v)}
        />
        <Toggle
          label="Auto-scroll to latest"
          hint="Automatically scroll to new messages as they arrive."
          checked={local.autoScroll}
          onChange={(v) => set('autoScroll', v)}
        />
        <Toggle
          label="Compact mode"
          hint="Reduce padding and spacing in the message list."
          checked={local.compactMode}
          onChange={(v) => set('compactMode', v)}
        />
      </SectionCard>

      {/* Log level */}
      <SectionCard title="Diagnostics">
        <div className="space-y-2.5">
          <p className="text-xs font-medium text-text-primary">Log level</p>
          <PillGroup<LogLevel>
            value={local.logLevel}
            onChange={(v) => set('logLevel', v)}
            options={[
              {
                value: 'error',
                label: 'Error',
                color: 'bg-accent-red/15 text-accent-red border border-accent-red/30',
              },
              {
                value: 'warn',
                label: 'Warn',
                color: 'bg-accent-orange/15 text-accent-orange border border-accent-orange/30',
              },
              {
                value: 'info',
                label: 'Info',
                color: 'bg-accent-blue/15 text-accent-blue border border-accent-blue/30',
              },
              {
                value: 'debug',
                label: 'Debug',
                color: 'bg-accent-green/15 text-accent-green border border-accent-green/30',
              },
            ]}
          />
          <p className="text-2xs text-text-muted">
            Controls the verbosity of application logs. &lsquo;Info&rsquo; is recommended for normal
            use.
          </p>
        </div>
      </SectionCard>

      {/* Save */}
      <div className="flex items-center gap-3 pt-1">
        <button
          onClick={handleSave}
          disabled={saving}
          className={`flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-medium transition-all shadow-sm ${
            saved
              ? 'bg-accent-green text-white shadow-accent-green/30'
              : 'bg-accent-blue hover:bg-accent-blue text-white shadow-accent-blue/30 disabled:opacity-50'
          }`}
        >
          {saving ? (
            <Loader2 size={14} className="animate-spin" />
          ) : saved ? (
            <CheckCircle2 size={14} />
          ) : (
            <Save size={14} />
          )}
          {saving ? 'Saving…' : saved ? 'Saved!' : 'Save preferences'}
        </button>
        {!saved && (
          <p className="text-2xs text-text-muted">
            Theme & font size are applied instantly without saving.
          </p>
        )}
      </div>
    </div>
  )
}
