import { useState, useEffect } from 'react'
import { useSettingsStore } from '../../store/settingsStore'
import { BEDROCK_MODELS, AWS_REGIONS } from '@shared/constants'
import { Save, Loader2, CheckCircle2, Cpu, Globe, Zap, Terminal } from 'lucide-react'
import type { RlmSettings as RlmSettingsType, AppSettings } from '@shared/types'
import { Switch } from '../ui'

/** Section card wrapper */
function Section({
  icon,
  title,
  description,
  children,
}: {
  icon: React.ReactNode
  title: string
  description: string
  children: React.ReactNode
}) {
  return (
    <div className="rounded-xl border border-border-subtle bg-surface-base overflow-hidden">
      <div className="flex items-center gap-3 px-4 py-3 border-b border-border-subtle bg-surface-overlay/40">
        <span className="text-accent-blue">{icon}</span>
        <div>
          <p className="text-xs font-semibold text-text-primary">{title}</p>
          <p className="text-2xs text-text-muted">{description}</p>
        </div>
      </div>
      <div className="p-4 space-y-4">{children}</div>
    </div>
  )
}

function Field({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: React.ReactNode
}) {
  return (
    <div className="space-y-1.5">
      <label className="block text-xs font-semibold text-text-secondary uppercase tracking-wide">
        {label}
      </label>
      {hint && <p className="text-2xs text-text-muted">{hint}</p>}
      {children}
    </div>
  )
}

function Slider({
  min,
  max,
  step,
  value,
  onChange,
  display,
  color = 'mira',
}: {
  min: number
  max: number
  step: number
  value: number
  onChange: (v: number) => void
  display?: string
  color?: 'mira' | 'blue' | 'green'
}) {
  const pct = ((value - min) / (max - min)) * 100
  const badgeBg =
    color === 'blue'
      ? 'bg-accent-blue/15 text-accent-blue'
      : color === 'green'
        ? 'bg-accent-green/15 text-accent-green'
        : 'bg-accent-blue/20 text-accent-blue'
  return (
    <div className="flex items-center gap-3">
      <div className="relative flex-1 h-5 flex items-center">
        <div className="absolute inset-x-0 h-1.5 rounded-full bg-surface-overlay" />
        <div
          className="absolute left-0 h-1.5 rounded-full bg-accent-blue transition-all"
          style={{ width: `${pct}%` }}
        />
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(parseFloat(e.target.value))}
          className="absolute inset-0 w-full opacity-0 cursor-pointer h-full"
        />
        {/* Thumb */}
        <div
          className="absolute w-3.5 h-3.5 rounded-full bg-white shadow-md border-2 border-accent-blue pointer-events-none transition-all"
          style={{ left: `calc(${pct}% - 7px)` }}
        />
      </div>
      <span
        className={`text-2xs font-mono font-medium px-2 py-0.5 rounded-md min-w-[3rem] text-center shrink-0 ${badgeBg}`}
      >
        {display ?? value}
      </span>
    </div>
  )
}

function Toggle({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  hint?: string
}) {
  return (
    <div className="flex items-start justify-between gap-6">
      <div className="flex-1 min-w-0">
        <p className="text-sm font-medium text-text-primary">{label}</p>
        {hint && <p className="text-xs text-text-muted mt-0.5">{hint}</p>}
      </div>
      <Switch checked={checked} onChange={onChange} label={label} className="mt-0.5" />
    </div>
  )
}

export function RlmSettings() {
  const { settings, setSettings } = useSettingsStore()
  const rlm = settings?.rlm
  const [local, setLocal] = useState<RlmSettingsType>({
    pythonPath: 'python3',
    rlmPath: '',
    provider: 'bedrock',
    modelId: 'eu.anthropic.claude-sonnet-4-20250514-v1:0',
    awsRegion: 'eu-west-1',
    maxIterations: 20,
    temperature: 1.0,
    maxTokens: 8096,
    verboseMode: false,
    ...rlm,
  })
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    if (rlm) setLocal((p) => ({ ...p, ...rlm }))
  }, [rlm])

  const handleSave = async () => {
    setSaving(true)
    try {
      const result = await window.api.invoke('settings:save', {
        ...(settings ?? {}),
        rlm: local,
      } as AppSettings)
      if (result.ok) {
        setSettings(result.data)
        setSaved(true)
        setTimeout(() => setSaved(false), 2200)
      }
    } finally {
      setSaving(false)
    }
  }

  const set = <K extends keyof RlmSettingsType>(key: K, val: RlmSettingsType[K]) =>
    setLocal((p) => ({ ...p, [key]: val }))

  return (
    <div className="space-y-5">
      {/* Page header */}
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-xl bg-accent-blue/15 flex items-center justify-center shrink-0">
          <Cpu size={16} className="text-accent-blue" />
        </div>
        <div>
          <h3 className="text-lg font-semibold text-text-primary">RLM Engine</h3>
          <p className="text-xs text-text-muted mt-0.5">
            Configure the Python reasoning engine. Changes take effect after saving and restarting
            the bridge.
          </p>
        </div>
      </div>

      {/* Runtime section */}
      <Section
        icon={<Terminal size={13} />}
        title="Runtime"
        description="Python environment for the RLM bridge"
      >
        <Field label="Python executable" hint="Path to your Python 3.11+ binary.">
          <input
            value={local.pythonPath}
            onChange={(e) => set('pythonPath', e.target.value)}
            placeholder="python3"
            className="input-base font-mono text-xs"
          />
        </Field>
      </Section>

      {/* Model section */}
      <Section
        icon={<Cpu size={13} />}
        title="Model Configuration"
        description="Bedrock model and region"
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label="Model" hint="Bedrock model for reasoning.">
            <select
              value={local.modelId}
              onChange={(e) => set('modelId', e.target.value)}
              className="input-base"
            >
              {BEDROCK_MODELS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
              {!BEDROCK_MODELS.find((m) => m.id === local.modelId) && (
                <option value={local.modelId}>{local.modelId}</option>
              )}
            </select>
          </Field>
          <Field label="AWS Region" hint="Must match model access.">
            <select
              value={local.awsRegion}
              onChange={(e) => set('awsRegion', e.target.value)}
              className="input-base"
            >
              {AWS_REGIONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </Section>

      {/* Generation params section */}
      <Section
        icon={<Zap size={13} />}
        title="Generation Parameters"
        description="Control sampling behaviour and output length"
      >
        <Field label="Max iterations" hint="Maximum REPL loop iterations per query (1 – 50).">
          <Slider
            min={1}
            max={50}
            step={1}
            value={local.maxIterations}
            onChange={(v) => set('maxIterations', v)}
          />
        </Field>

        <Field label="Temperature" hint="0 = deterministic · 1 = default creativity.">
          <Slider
            min={0}
            max={1}
            step={0.01}
            value={local.temperature}
            onChange={(v) => set('temperature', Math.round(v * 100) / 100)}
            display={local.temperature.toFixed(2)}
            color="blue"
          />
        </Field>

        <Field label="Max output tokens" hint="Maximum tokens per LLM response (512 – 32 768).">
          <Slider
            min={512}
            max={32768}
            step={256}
            value={local.maxTokens}
            onChange={(v) => set('maxTokens', v)}
            display={
              local.maxTokens >= 1000
                ? `${(local.maxTokens / 1000).toFixed(1)}k`
                : String(local.maxTokens)
            }
            color="green"
          />
        </Field>
      </Section>

      {/* Verbose */}
      <Section icon={<Globe size={13} />} title="Debugging" description="Logging and diagnostics">
        <Toggle
          label="Verbose mode"
          hint="Stream all RLM iteration output to the console for debugging."
          checked={local.verboseMode}
          onChange={(v) => set('verboseMode', v)}
        />
      </Section>

      {/* Concurrency */}
      <Section
        icon={<Zap size={13} />}
        title="Concurrency"
        description="Control multi-session behaviour and background notifications"
      >
        <Field
          label="Max concurrent sessions"
          hint="How many sessions can run queries at the same time (1 – 5)."
        >
          <Slider
            min={1}
            max={5}
            step={1}
            value={local.maxConcurrentSessions ?? 3}
            onChange={(v) => set('maxConcurrentSessions', v)}
            display={String(local.maxConcurrentSessions ?? 3)}
            color="blue"
          />
        </Field>

        <Toggle
          label="Background completion notifications"
          hint="Show a toast when a session finishes while you're viewing a different one."
          checked={local.backgroundNotifications !== false}
          onChange={(v) => set('backgroundNotifications', v)}
        />

        <Toggle
          label="Auto-focus on completion"
          hint="Automatically switch to the session that just finished."
          checked={local.autoFocusOnCompletion ?? false}
          onChange={(v) => set('autoFocusOnCompletion', v)}
        />
      </Section>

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
          {saving ? 'Saving…' : saved ? 'Saved!' : 'Save & restart bridge'}
        </button>
        {!saved && (
          <p className="text-2xs text-text-muted">Bridge restarts automatically on save.</p>
        )}
      </div>
    </div>
  )
}
