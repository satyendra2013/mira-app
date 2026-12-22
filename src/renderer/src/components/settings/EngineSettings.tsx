/**
 * EngineSettings — Unified inference-engine selection + configuration.
 *
 * Layout
 * ──────
 *  1. Hero picker  — two cards (RLM | NAE).  Clicking a card saves the choice
 *                    immediately (optimistic).  Live engine status lives inside
 *                    each card so the user can see what's running at a glance.
 *
 *  2. Config panel — shows ONLY the config for the active engine.
 *                    RLM → model / region / iterations / temperature / …
 *                    NAE → provider / model / context budget / multi-agent / …
 *
 * This replaces the old "RLM Engine" and "Native Agent" tabs which were two
 * disconnected UIs with no obvious "choose one" moment.
 */

import { useState, useEffect } from 'react'
import {
  Cpu,
  Bot,
  Check,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Save,
  Zap,
  Globe,
  Layers,
} from 'lucide-react'
import { useSettingsStore } from '../../store/settingsStore'
import { useRLMStore } from '../../store/rlmStore'
import { useNativeAgentStore } from '../../store/nativeAgentStore'
import type {
  RlmSettings as RlmSettingsType,
  NaeSettings,
  AppSettings,
  NativeAgentStatusInfo,
} from '@shared/types'
import {
  AWS_REGIONS,
  NAE_PROVIDERS,
  NAE_DEFAULT_PROVIDER,
  NAE_DEFAULT_MODEL_ID,
  NAE_DEFAULT_CONTEXT_BUDGET,
  NAE_DEFAULT_MAX_OUTPUT_TOKENS,
  NAE_DEFAULT_COMPACTION_WARN_THRESHOLD,
  NAE_DEFAULT_MAX_SUB_AGENTS,
  NAE_DEFAULT_SUB_AGENT_PARALLELISM,
  NAE_DEFAULT_MCP_TOOL_TIMEOUT,
  RLM_PROVIDERS,
  RLM_PROVIDER_MODELS,
} from '@shared/constants'
import { Switch } from '../ui'

// ─── Shared UI primitives ─────────────────────────────────────────────────────

function Section({
  icon,
  title,
  description,
  children,
}: Readonly<{
  icon: React.ReactNode
  title: string
  description: string
  children: React.ReactNode
}>) {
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
}: Readonly<{
  label: string
  hint?: string
  children: React.ReactNode
}>) {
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
}: Readonly<{
  min: number
  max: number
  step: number
  value: number
  onChange: (v: number) => void
  display?: string
  color?: 'mira' | 'blue' | 'green'
}>) {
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
          onChange={(e) => onChange(Number(e.target.value))}
          className="absolute inset-0 w-full opacity-0 cursor-pointer h-full"
        />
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
}: Readonly<{
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  hint?: string
}>) {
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

// ─── Status pill (inside each engine card) ────────────────────────────────────

type AnyStatus =
  | 'not-started'
  | 'starting'
  | 'ready'
  | 'busy'
  | 'error'
  | 'restarting'
  | 'crashed-max-retries'

function StatusPill({ status, isActive }: Readonly<{ status: AnyStatus; isActive: boolean }>) {
  // Inactive engine that is running → show Standby, not Ready.
  // This avoids the false impression that both engines are actively serving queries.
  if (!isActive && status === 'ready') {
    return (
      <span className="flex items-center gap-1 text-2xs font-medium text-text-muted">
        <span className="w-1.5 h-1.5 rounded-full bg-border-default inline-block" />
        Standby
      </span>
    )
  }
  switch (status) {
    case 'ready':
      return (
        <span className="flex items-center gap-1 text-2xs font-medium text-accent-green">
          <span className="w-1.5 h-1.5 rounded-full bg-accent-green inline-block" />
          Ready
        </span>
      )
    case 'starting':
      return (
        <span className="flex items-center gap-1 text-2xs font-medium text-accent-orange">
          <Loader2 size={10} className="animate-spin" />
          Starting…
        </span>
      )
    case 'busy':
      return (
        <span className="flex items-center gap-1 text-2xs font-medium text-accent-blue">
          <Loader2 size={10} className="animate-spin" />
          Busy
        </span>
      )
    case 'restarting':
      return (
        <span className="flex items-center gap-1 text-2xs font-medium text-accent-orange">
          <Loader2 size={10} className="animate-spin" />
          Restarting…
        </span>
      )
    case 'error':
    case 'crashed-max-retries':
      return (
        <span className="flex items-center gap-1 text-2xs font-medium text-accent-red">
          <AlertCircle size={10} />
          Error
        </span>
      )
    default:
      return (
        <span className="flex items-center gap-1 text-2xs font-medium text-text-muted">
          <span className="w-1.5 h-1.5 rounded-full bg-border-default inline-block" />
          Not started
        </span>
      )
  }
}

// ─── Engine Card ─────────────────────────────────────────────────────────────

function EngineCard({
  engine,
  isActive,
  statusInfo,
  onSelect,
  disabled,
}: Readonly<{
  engine: 'rlm' | 'nae'
  isActive: boolean
  statusInfo: { status: AnyStatus; model?: string }
  onSelect: (e: 'rlm' | 'nae') => void
  disabled?: boolean
}>) {
  const isRlm = engine === 'rlm'

  return (
    <button
      onClick={() => onSelect(engine)}
      disabled={isActive || disabled}
      className={`relative flex flex-col gap-3 p-4 rounded-xl border-2 text-left transition-all duration-200 ${
        isActive
          ? isRlm
            ? 'border-accent-blue bg-accent-blue/10 shadow-sm shadow-accent-blue/20 cursor-default'
            : 'border-accent-blue bg-accent-blue/10 shadow-sm shadow-accent-blue/20 cursor-default'
          : 'border-border-subtle bg-surface-base hover:border-accent-blue/40 hover:bg-surface-overlay'
      } ${disabled && !isActive ? 'opacity-60 cursor-wait' : ''}`}
    >
      {/* Active checkmark badge */}
      {isActive && (
        <span
          className={`absolute top-3 right-3 w-5 h-5 rounded-full flex items-center justify-center ${
            isRlm ? 'bg-accent-blue' : 'bg-accent-blue'
          }`}
        >
          <Check size={11} className="text-white" />
        </span>
      )}

      {/* Icon + name */}
      <div className="flex items-center gap-2.5">
        <div
          className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
            isActive
              ? isRlm
                ? 'bg-accent-blue/20 text-accent-blue'
                : 'bg-accent-blue/20 text-accent-blue'
              : 'bg-surface-overlay text-text-muted'
          }`}
        >
          {isRlm ? <Cpu size={18} /> : <Bot size={18} />}
        </div>
        <div>
          <p
            className={`text-sm font-semibold ${isActive ? 'text-text-primary' : 'text-text-secondary'}`}
          >
            {isRlm ? 'RLM Engine' : 'Native Agent'}
          </p>
          <p className="text-2xs text-text-muted mt-0.5">
            {isRlm
              ? 'Bedrock · Anthropic · OpenAI · Ollama'
              : 'OpenAI · Anthropic · Ollama · Bedrock'}
          </p>
        </div>
      </div>

      {/* Status */}
      <StatusPill status={statusInfo.status} isActive={isActive} />

      {/* Model hint (only when active + model known) */}
      {isActive && statusInfo.model && (
        <p className="text-2xs text-text-muted truncate -mt-1">
          {statusInfo.model
            .split('.')
            .pop()
            ?.replace(/-v\d.*/, '')}
        </p>
      )}

      {/* "Click to activate" hint when inactive */}
      {!isActive && !disabled && (
        <p
          className={`text-2xs ${isRlm ? 'text-accent-blue/70 dark:text-accent-blue/60' : 'text-accent-blue/70 dark:text-accent-blue/60'}`}
        >
          Click to activate →
        </p>
      )}

      {/* RLM cost/complexity notice — always visible on the RLM card */}
      {isRlm && (
        <p className="flex items-start gap-1.5 text-2xs leading-relaxed text-accent-orange border-t border-border-subtle pt-2 mt-0.5">
          <Zap size={12} className="shrink-0 mt-px" />
          Designed for deep multi-hop reasoning. May use more tokens per query than a standard
          agent.
        </p>
      )}
    </button>
  )
}

// ─── Default NAE settings factory ────────────────────────────────────────────

function makeDefaultNae(): NaeSettings {
  return {
    enabled: false,
    provider: NAE_DEFAULT_PROVIDER,
    modelId: NAE_DEFAULT_MODEL_ID,
    contextBudgetCeiling: NAE_DEFAULT_CONTEXT_BUDGET,
    maxOutputTokens: NAE_DEFAULT_MAX_OUTPUT_TOKENS,
    compactionWarnThreshold: NAE_DEFAULT_COMPACTION_WARN_THRESHOLD,
    maxSubAgents: NAE_DEFAULT_MAX_SUB_AGENTS,
    subAgentParallelism: NAE_DEFAULT_SUB_AGENT_PARALLELISM,
    mcpToolTimeout: NAE_DEFAULT_MCP_TOOL_TIMEOUT,
  }
}

// ─── Provider → model suggestions ─────────────────────────────────────────────

const PROVIDER_MODELS: Record<string, { id: string; label: string }[]> = {
  openai: [
    { id: 'gpt-4o', label: 'GPT-4o' },
    { id: 'gpt-4o-mini', label: 'GPT-4o Mini' },
    { id: 'gpt-4-turbo', label: 'GPT-4 Turbo' },
    { id: 'gpt-3.5-turbo', label: 'GPT-3.5 Turbo' },
  ],
  anthropic: [
    { id: 'claude-3-5-sonnet-20241022', label: 'Claude 3.5 Sonnet' },
    { id: 'claude-3-5-haiku-20241022', label: 'Claude 3.5 Haiku (fast)' },
    { id: 'claude-3-opus-20240229', label: 'Claude 3 Opus' },
  ],
  ollama: [
    { id: 'llama3.2', label: 'Llama 3.2' },
    { id: 'llama3.1', label: 'Llama 3.1' },
    { id: 'mistral', label: 'Mistral' },
    { id: 'qwen2.5-coder', label: 'Qwen 2.5 Coder' },
  ],
  bedrock: [
    { id: 'eu.anthropic.claude-sonnet-4-20250514-v1:0', label: 'Claude Sonnet 4 (EU)' },
    { id: 'us.anthropic.claude-sonnet-4-20250514-v1:0', label: 'Claude Sonnet 4 (US)' },
    { id: 'eu.anthropic.claude-3-5-sonnet-20241022-v2:0', label: 'Claude 3.5 Sonnet v2 (EU)' },
  ],
}

// ─── RLM Config Panel ─────────────────────────────────────────────────────────

function RlmConfigPanel() {
  const { settings, setSettings } = useSettingsStore()
  const rlm = settings?.rlm

  const [local, setLocal] = useState<RlmSettingsType>({
    pythonPath: 'python3',
    rlmPath: '',
    provider: 'bedrock',
    modelId: 'eu.anthropic.claude-sonnet-4-20250514-v1:0',
    awsRegion: 'eu-west-1',
    baseUrl: '',
    maxIterations: 20,
    temperature: 1,
    maxTokens: 8096,
    verboseMode: false,
    ...rlm,
  })
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    if (rlm) setLocal((p) => ({ ...p, ...rlm }))
  }, [rlm])

  const set = <K extends keyof RlmSettingsType>(key: K, val: RlmSettingsType[K]) =>
    setLocal((p) => ({ ...p, [key]: val }))

  const handleSave = async () => {
    setSaving(true)
    try {
      const result = await globalThis.api.invoke('settings:save', {
        ...(settings as AppSettings),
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

  const provider = local.provider || 'bedrock'
  const modelSuggestions = RLM_PROVIDER_MODELS[provider] ?? []
  const isBedrock = provider === 'bedrock'
  const isOllama = provider === 'ollama'
  const needsApiKey = provider === 'anthropic' || provider === 'openai'

  const providerLabels: Record<string, string> = {
    bedrock: 'AWS Bedrock',
    anthropic: 'Anthropic',
    openai: 'OpenAI',
    ollama: 'Ollama (local)',
  }

  return (
    <div className="space-y-4">
      {/* Disclaimer */}
      <div className="flex items-start gap-3 p-4 rounded-xl bg-accent-orange/10 border-2 border-accent-orange/40 shadow-sm shadow-accent-orange/10">
        <AlertCircle size={16} className="text-accent-orange  shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p className="text-xs font-semibold text-accent-orange">Model Compatibility Notice</p>
          <p className="text-2xs text-accent-orange/80  leading-relaxed">
            RLM Engine is designed and tested to work reliably with{' '}
            <strong className="text-accent-orange">Claude</strong> and{' '}
            <strong className="text-accent-orange">GPT</strong> series models. Other models may
            produce inconsistent results or fail to follow the reasoning loop correctly.
          </p>
        </div>
      </div>

      {/* Provider & Model */}
      <Section
        icon={<Cpu size={13} />}
        title="Provider & Model"
        description="LLM provider and model for the reasoning loop"
      >
        <Field
          label="Provider"
          hint="Select your LLM provider. All credentials are loaded from saved keys."
        >
          <div className="grid grid-cols-2 gap-2 mb-3">
            {RLM_PROVIDERS.map((p) => (
              <button
                key={p}
                onClick={() => {
                  set('provider', p)
                  // Set a sensible default model when switching providers
                  const firstModel = RLM_PROVIDER_MODELS[p]?.[0]?.id
                  if (
                    firstModel &&
                    local.modelId &&
                    !RLM_PROVIDER_MODELS[p]?.some((m) => m.id === local.modelId)
                  ) {
                    set('modelId', firstModel)
                  }
                }}
                className={`px-3 py-2 rounded-lg border text-xs font-medium transition-all text-left ${
                  provider === p
                    ? 'border-accent-blue bg-accent-blue/15 text-accent-blue'
                    : 'border-border-subtle text-text-muted hover:text-text-primary hover:border-accent-blue/30 bg-surface-overlay'
                }`}
              >
                <span className="block font-semibold">{providerLabels[p] ?? p}</span>
                <span className="block text-2xs mt-0.5 opacity-70">
                  {p === 'bedrock'
                    ? 'AWS credentials'
                    : p === 'ollama'
                      ? 'No key needed'
                      : 'API key from tokens'}
                </span>
              </button>
            ))}
          </div>
        </Field>

        <Field
          label="Model ID"
          hint={
            modelSuggestions.length > 0
              ? 'Choose from suggestions or type a custom ID'
              : 'Enter the exact model ID'
          }
        >
          {modelSuggestions.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mb-2">
              {modelSuggestions.map((m) => (
                <button
                  key={m.id}
                  onClick={() => set('modelId', m.id)}
                  className={`px-2 py-0.5 rounded-full text-2xs border transition-colors ${
                    local.modelId === m.id
                      ? 'bg-accent-blue/20 border-accent-blue/50 text-accent-blue'
                      : 'border-border-subtle text-text-muted hover:text-text-primary hover:border-accent-blue/30'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          )}
          <input
            value={local.modelId}
            onChange={(e) => set('modelId', e.target.value)}
            className="w-full px-3 py-2 rounded-lg border border-border-subtle bg-surface-overlay text-sm text-text-primary font-mono placeholder-text-muted focus:outline-none focus:ring-1 focus:ring-accent-blue"
          />
        </Field>

        {/* AWS Region — Bedrock only */}
        {isBedrock && (
          <Field label="AWS Region" hint="Must match your Bedrock model access region.">
            <select
              value={local.awsRegion}
              onChange={(e) => set('awsRegion', e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-border-subtle bg-surface-overlay text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-blue"
            >
              {AWS_REGIONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </Field>
        )}

        {/* Base URL — Ollama or custom endpoint */}
        {(isOllama || local.baseUrl) && (
          <Field
            label="Base URL"
            hint={
              isOllama
                ? 'Default: http://localhost:11434'
                : 'Leave blank for the provider default endpoint'
            }
          >
            <input
              value={local.baseUrl ?? ''}
              onChange={(e) => set('baseUrl', e.target.value || undefined)}
              placeholder={isOllama ? 'http://localhost:11434' : 'https://api.openai.com/v1'}
              className="w-full px-3 py-2 rounded-lg border border-border-subtle bg-surface-overlay text-sm text-text-primary font-mono placeholder-text-muted focus:outline-none focus:ring-1 focus:ring-accent-blue"
            />
          </Field>
        )}

        {/* Credential hint per provider */}
        {isBedrock && (
          <div className="flex items-start gap-2.5 p-3 rounded-lg bg-accent-blue/8 border border-accent-blue/20 text-2xs text-text-muted">
            <AlertCircle size={11} className="text-accent-blue shrink-0 mt-0.5" />
            <span>
              Bedrock uses your saved <strong className="text-text-primary">AWS Credentials</strong>
              . Go to the <span className="font-medium text-accent-blue">Bedrock / AWS</span> tab to
              configure them.
            </span>
          </div>
        )}
        {needsApiKey && (
          <div className="flex items-start gap-2.5 p-3 rounded-lg bg-accent-blue/8 border border-accent-blue/20 text-2xs text-text-muted">
            <AlertCircle size={11} className="text-accent-blue shrink-0 mt-0.5" />
            <span>
              Add your{' '}
              <strong className="text-text-primary">
                {provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY'}
              </strong>{' '}
              in the <span className="font-medium text-accent-blue">API Tokens</span> tab. RLM picks
              it up automatically on save.
            </span>
          </div>
        )}
        {isOllama && (
          <div className="flex items-start gap-2.5 p-3 rounded-lg bg-accent-green/8 border border-accent-green/20 text-2xs text-text-muted">
            <CheckCircle2 size={11} className="text-accent-green shrink-0 mt-0.5" />
            <span>
              Ollama runs locally — no API key required. Make sure Ollama is running before sending
              queries.
            </span>
          </div>
        )}
      </Section>

      {/* Generation */}
      <Section
        icon={<Zap size={13} />}
        title="Generation Parameters"
        description="Sampling behaviour and output length"
      >
        <Field label="Max iterations" hint="Maximum REPL loop iterations per query (1–50).">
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
        <Field label="Max output tokens" hint="Maximum tokens per LLM response.">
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

      {/* Concurrency + Behaviour */}
      <Section
        icon={<Globe size={13} />}
        title="Concurrency & Behaviour"
        description="Multi-session control and debug logging"
      >
        <Field
          label="Max concurrent sessions"
          hint="How many sessions can run queries at the same time (1–5)."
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
          hint="Show a toast when a session finishes while you're elsewhere."
          checked={local.backgroundNotifications !== false}
          onChange={(v) => set('backgroundNotifications', v)}
        />
        <Toggle
          label="Auto-focus on completion"
          hint="Automatically switch to the session that just finished."
          checked={local.autoFocusOnCompletion ?? false}
          onChange={(v) => set('autoFocusOnCompletion', v)}
        />
        <Toggle
          label="Verbose mode"
          hint="Stream all RLM iteration output to the console for debugging."
          checked={local.verboseMode}
          onChange={(v) => set('verboseMode', v)}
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

// ─── NAE Config Panel ─────────────────────────────────────────────────────────

function NaeConfigPanel() {
  const { settings, setSettings } = useSettingsStore()
  const [local, setLocal] = useState<NaeSettings>(() => settings?.nae ?? makeDefaultNae())
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    if (settings?.nae) setLocal(settings.nae)
  }, [settings?.nae])

  function update<K extends keyof NaeSettings>(key: K, value: NaeSettings[K]) {
    setLocal((prev) => ({ ...prev, [key]: value }))
  }

  async function handleSave() {
    if (!settings) return
    setSaving(true)
    try {
      const updated: AppSettings = { ...settings, nae: local }
      const result = await globalThis.api.invoke('settings:save', updated)
      if (result.ok) {
        setSettings(result.data)
        setSaved(true)
        setTimeout(() => setSaved(false), 2000)
      }
    } finally {
      setSaving(false)
    }
  }

  const modelSuggestions = PROVIDER_MODELS[local.provider] ?? []
  const isOllama = local.provider === 'ollama'
  const isBedrock = local.provider === 'bedrock'
  const needsApiKey = local.provider === 'anthropic' || local.provider === 'openai'

  const providerLabels: Record<string, string> = {
    bedrock: 'AWS Bedrock',
    anthropic: 'Anthropic',
    openai: 'OpenAI',
    ollama: 'Ollama (local)',
  }

  return (
    <div className="space-y-4">
      {/* Provider & Model */}
      <Section
        icon={<Cpu size={15} />}
        title="Provider & Model"
        description="LLM provider and model for the agent loop"
      >
        <Field
          label="Provider"
          hint="Select your LLM provider. All credentials are loaded from saved keys."
        >
          <div className="grid grid-cols-2 gap-2 mb-3">
            {NAE_PROVIDERS.map((p) => (
              <button
                key={p}
                onClick={() => {
                  update('provider', p as NaeSettings['provider'])
                  const firstModel = PROVIDER_MODELS[p]?.[0]?.id
                  if (firstModel && !PROVIDER_MODELS[p]?.some((m) => m.id === local.modelId)) {
                    update('modelId', firstModel)
                  }
                }}
                className={`px-3 py-2 rounded-lg border text-xs font-medium transition-all text-left ${
                  local.provider === p
                    ? 'border-accent-blue bg-accent-blue/15 text-accent-blue'
                    : 'border-border-subtle text-text-muted hover:text-text-primary hover:border-accent-blue/30 bg-surface-overlay'
                }`}
              >
                <span className="block font-semibold">{providerLabels[p] ?? p}</span>
                <span className="block text-2xs mt-0.5 opacity-70">
                  {p === 'bedrock'
                    ? 'AWS credentials'
                    : p === 'ollama'
                      ? 'No key needed'
                      : 'API key from tokens'}
                </span>
              </button>
            ))}
          </div>
        </Field>

        <Field
          label="Model ID"
          hint={
            modelSuggestions.length > 0
              ? 'Choose from suggestions or type a custom ID'
              : 'Enter the exact model ID for your provider'
          }
        >
          {modelSuggestions.length > 0 && (
            <div className="flex flex-wrap gap-1.5 mb-2">
              {modelSuggestions.map((m) => (
                <button
                  key={m.id}
                  onClick={() => update('modelId', m.id)}
                  className={`px-2 py-0.5 rounded-full text-2xs border transition-colors ${
                    local.modelId === m.id
                      ? 'bg-accent-blue/20 border-accent-blue/50 text-accent-blue'
                      : 'border-border-subtle text-text-muted hover:text-text-primary hover:border-accent-blue/30'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
          )}
          <input
            value={local.modelId}
            onChange={(e) => update('modelId', e.target.value)}
            placeholder={NAE_DEFAULT_MODEL_ID}
            className="w-full px-3 py-2 rounded-lg border border-border-subtle bg-surface-overlay text-sm text-text-primary placeholder-text-muted focus:outline-none focus:ring-1 focus:ring-accent-blue"
          />
        </Field>

        {(isOllama || local.baseUrl) && (
          <Field
            label="Base URL"
            hint={
              isOllama ? 'Default: http://localhost:11434' : 'Leave blank for the default endpoint'
            }
          >
            <input
              value={local.baseUrl ?? ''}
              onChange={(e) => update('baseUrl', e.target.value || undefined)}
              placeholder={isOllama ? 'http://localhost:11434' : 'https://api.openai.com/v1'}
              className="w-full px-3 py-2 rounded-lg border border-border-subtle bg-surface-overlay text-sm text-text-primary placeholder-text-muted focus:outline-none focus:ring-1 focus:ring-accent-blue"
            />
          </Field>
        )}

        {isBedrock && (
          <Field label="AWS Region" hint="Must match your Bedrock model access region.">
            <select
              value={local.awsRegion ?? 'eu-west-1'}
              onChange={(e) => update('awsRegion', e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-border-subtle bg-surface-overlay text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-blue"
            >
              {AWS_REGIONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </Field>
        )}

        {isBedrock && (
          <div className="flex items-start gap-2.5 p-3 rounded-lg bg-accent-blue/8 border border-accent-blue/20 text-2xs text-text-muted">
            <AlertCircle size={11} className="text-accent-blue shrink-0 mt-0.5" />
            <span>
              Bedrock uses your saved <strong className="text-text-primary">AWS Credentials</strong>
              . Go to the <span className="font-medium text-accent-blue">Bedrock / AWS</span> tab to
              configure them.
            </span>
          </div>
        )}
        {needsApiKey && (
          <div className="flex items-start gap-2.5 p-3 rounded-lg bg-accent-blue/8 border border-accent-blue/20 text-2xs text-text-muted">
            <AlertCircle size={11} className="text-accent-blue shrink-0 mt-0.5" />
            <span>
              Add your{' '}
              <strong className="text-text-primary">
                {local.provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY'}
              </strong>{' '}
              in the <span className="font-medium text-accent-blue">API Tokens</span> tab. NAE picks
              it up automatically on save.
            </span>
          </div>
        )}
        {isOllama && (
          <div className="flex items-start gap-2.5 p-3 rounded-lg bg-accent-green/8 border border-accent-green/20 text-2xs text-text-muted">
            <CheckCircle2 size={11} className="text-accent-green shrink-0 mt-0.5" />
            <span>
              Ollama runs locally — no API key required. Make sure Ollama is running before sending
              queries.
            </span>
          </div>
        )}
      </Section>

      {/* Context Budget */}
      <Section
        icon={<Zap size={15} />}
        title="Context Budget"
        description="Token limits for the agent's sliding context window"
      >
        <Field
          label="Context Budget Ceiling"
          hint="Maximum context tokens. Compaction triggers at the warn threshold."
        >
          <Slider
            min={20_000}
            max={200_000}
            step={5_000}
            value={local.contextBudgetCeiling}
            onChange={(v) => update('contextBudgetCeiling', v)}
            display={local.contextBudgetCeiling.toLocaleString()}
            color="blue"
          />
        </Field>
        <Field label="Max Output Tokens" hint="Reserved tokens for the model's response.">
          <Slider
            min={1_000}
            max={32_000}
            step={500}
            value={local.maxOutputTokens}
            onChange={(v) => update('maxOutputTokens', v)}
            display={local.maxOutputTokens.toLocaleString()}
            color="green"
          />
        </Field>
        <Field
          label="Compaction Warn Threshold"
          hint="Fraction of budget used before auto-compaction kicks in (e.g. 0.75 = 75%)."
        >
          <Slider
            min={0.5}
            max={0.95}
            step={0.05}
            value={local.compactionWarnThreshold}
            onChange={(v) => update('compactionWarnThreshold', v)}
            display={`${Math.round(local.compactionWarnThreshold * 100)}%`}
          />
        </Field>
      </Section>

      {/* Multi-Agent */}
      <Section
        icon={<Layers size={15} />}
        title="Multi-Agent Mode"
        description="Sub-agent spawning for complex parallel tasks"
      >
        <Field label="Max Sub-Agents" hint="Maximum sub-agents that can be spawned per task.">
          <Slider
            min={1}
            max={8}
            step={1}
            value={local.maxSubAgents}
            onChange={(v) => update('maxSubAgents', v)}
            color="blue"
          />
        </Field>
        <Field label="Sub-Agent Parallelism" hint="How many sub-agents run concurrently.">
          <Slider
            min={1}
            max={4}
            step={1}
            value={local.subAgentParallelism}
            onChange={(v) => update('subAgentParallelism', v)}
            color="green"
          />
        </Field>
        <Field
          label="MCP Tool Timeout (seconds)"
          hint="Max time to wait for a single MCP tool call before marking the server unavailable."
        >
          <Slider
            min={5}
            max={60}
            step={5}
            value={local.mcpToolTimeout}
            onChange={(v) => update('mcpToolTimeout', v)}
            display={`${local.mcpToolTimeout}s`}
          />
        </Field>
      </Section>

      {/* Save */}
      <div className="pt-1">
        <button
          onClick={handleSave}
          disabled={saving}
          className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl bg-accent-blue hover:bg-accent-blue text-white text-sm font-medium transition-colors disabled:opacity-60"
        >
          {saving && <Loader2 size={14} className="animate-spin" />}
          {!saving && saved && <CheckCircle2 size={14} />}
          {!saving && !saved && <Save size={14} />}
          {saving ? 'Saving…' : saved ? 'Saved!' : 'Save NAE Settings'}
        </button>
        <p className="mt-2 text-center text-2xs text-text-muted">
          {saved
            ? '✓ Settings saved — reconnecting with new configuration…'
            : 'Changes apply immediately — no restart needed.'}
        </p>
      </div>
    </div>
  )
}

// ─── Main export ──────────────────────────────────────────────────────────────

export function EngineSettings() {
  const { settings, setSettings } = useSettingsStore()
  const rlmStatusInfo = useRLMStore((s) => s.statusInfo)
  const naeStatusInfo = useNativeAgentStore((s) => s.statusInfo)

  const activeEngine: 'rlm' | 'nae' = settings?.nae?.enabled ? 'nae' : 'rlm'
  const [selecting, setSelecting] = useState(false)

  async function handleSelectEngine(engine: 'rlm' | 'nae') {
    if (!settings) return
    if ((engine === 'nae') === !!settings.nae?.enabled) return // no change needed
    setSelecting(true)
    try {
      const nae = settings.nae ?? makeDefaultNae()
      const updated: AppSettings = {
        ...settings,
        nae: { ...nae, enabled: engine === 'nae' },
      }
      const result = await globalThis.api.invoke('settings:save', updated)
      if (result.ok) {
        setSettings(result.data)
        // Sync renderer store immediately so StatusBar + chat routing
        // switch without requiring an app restart.
        const naeStore = useNativeAgentStore.getState()
        if (engine === 'nae') {
          naeStore.setEnabled(true)
          // Optimistically show 'starting' so the status pill is informative
          // while the main process boots the bridge.
          const startingInfo: NativeAgentStatusInfo = { status: 'starting' }
          naeStore.setStatusInfo(startingInfo)
        } else {
          naeStore.setEnabled(false)
          const offInfo: NativeAgentStatusInfo = { status: 'not-started' }
          naeStore.setStatusInfo(offInfo)
        }
      }
    } finally {
      setSelecting(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* ── Page header ── */}
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-xl bg-accent-blue/15 flex items-center justify-center shrink-0">
          <Zap size={16} className="text-accent-blue" />
        </div>
        <div>
          <h3 className="text-lg font-semibold text-text-primary">Inference Engine</h3>
          <p className="text-xs text-text-muted mt-0.5">
            Choose one engine to power all chat sessions. Your selection takes effect immediately.
          </p>
        </div>
      </div>

      {/* ── Engine picker ── */}
      <div className="grid grid-cols-2 gap-3">
        <EngineCard
          engine="rlm"
          isActive={activeEngine === 'rlm'}
          statusInfo={rlmStatusInfo}
          onSelect={handleSelectEngine}
          disabled={selecting}
        />
        <EngineCard
          engine="nae"
          isActive={activeEngine === 'nae'}
          statusInfo={naeStatusInfo}
          onSelect={handleSelectEngine}
          disabled={selecting}
        />
      </div>

      {/* Switching indicator */}
      {selecting && (
        <div className="flex items-center gap-2 text-2xs text-text-muted">
          <Loader2 size={12} className="animate-spin" />
          Switching engine…
        </div>
      )}

      {/* Active engine banner */}
      <div
        className={`flex items-center gap-2 px-3 py-2 rounded-lg text-2xs font-medium ${
          activeEngine === 'rlm'
            ? 'bg-accent-blue/10 text-accent-blue border border-accent-blue/20'
            : 'bg-accent-blue/10 text-accent-blue border border-accent-blue/20'
        }`}
      >
        {activeEngine === 'rlm' ? <Cpu size={12} /> : <Bot size={12} />}
        <span>
          {activeEngine === 'rlm' ? 'RLM Engine' : 'Native Agent Engine'} is your active engine. All
          new sessions will use it by default.
        </span>
      </div>

      {/* ── Configuration panel ── */}
      <div className="border-t border-border-subtle pt-5">
        <p className="text-2xs font-semibold text-text-muted uppercase tracking-wider mb-4">
          Configure — {activeEngine === 'rlm' ? 'RLM Engine' : 'Native Agent Engine'}
        </p>
        {activeEngine === 'rlm' ? <RlmConfigPanel /> : <NaeConfigPanel />}
      </div>
    </div>
  )
}
