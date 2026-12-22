/**
 * NativeAgentSettings — Settings tab for the Native Agent Engine (NAE).
 *
 * Follows the exact same layout and component conventions as RlmSettings.tsx.
 * Provider / model / budget / multi-agent configuration lives here.
 */

import { useState, useEffect } from 'react'
import { useSettingsStore } from '../../store/settingsStore'
import { Save, Loader2, CheckCircle2, Bot, Cpu, Layers, Zap, Globe } from 'lucide-react'
import type { NaeSettings, AppSettings } from '@shared/types'
import {
  NAE_PROVIDERS,
  NAE_DEFAULT_PROVIDER,
  NAE_DEFAULT_MODEL_ID,
  NAE_DEFAULT_CONTEXT_BUDGET,
  NAE_DEFAULT_MAX_OUTPUT_TOKENS,
  NAE_DEFAULT_COMPACTION_WARN_THRESHOLD,
  NAE_DEFAULT_MAX_SUB_AGENTS,
  NAE_DEFAULT_SUB_AGENT_PARALLELISM,
  NAE_DEFAULT_MCP_TOOL_TIMEOUT,
} from '@shared/constants'

// ─── Helper components (scoped to this file, same as RlmSettings) ─────────────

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
  let badgeBg: string
  if (color === 'blue') {
    badgeBg = 'bg-accent-blue/15 text-accent-blue'
  } else if (color === 'green') {
    badgeBg = 'bg-accent-green/15 text-accent-green'
  } else {
    badgeBg = 'bg-accent-blue/20 text-accent-blue'
  }
  return (
    <div className="flex items-center gap-3">
      <div className="relative flex-1 h-5 flex items-center">
        <div className="absolute inset-x-0 h-1.5 rounded-full bg-surface-overlay" />
        <div
          className="absolute left-0 h-1.5 rounded-full bg-accent-blue"
          style={{ width: `${pct}%` }}
        />
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(Number(e.target.value))}
          className="relative w-full h-5 appearance-none bg-transparent cursor-pointer range-thumb"
        />
      </div>
      <span className={`text-2xs font-mono font-semibold px-2 py-0.5 rounded ${badgeBg}`}>
        {display ?? value}
      </span>
    </div>
  )
}

// ─── Provider → default model suggestions ─────────────────────────────────────

const PROVIDER_MODELS: Record<string, { id: string; label: string }[]> = {
  openai: [
    { id: 'gpt-4o', label: 'GPT-4o' },
    { id: 'gpt-4o-mini', label: 'GPT-4o Mini' },
    { id: 'gpt-4-turbo', label: 'GPT-4 Turbo' },
    { id: 'gpt-3.5-turbo', label: 'GPT-3.5 Turbo (fast)' },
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

// ─── Main component ───────────────────────────────────────────────────────────

export function NativeAgentSettings() {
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

  let saveLabel: string
  if (saving) {
    saveLabel = 'Saving…'
  } else if (saved) {
    saveLabel = 'Saved!'
  } else {
    saveLabel = 'Save NAE Settings'
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 overflow-y-auto space-y-4 pr-1">
        {/* ── Enable / Disable ─────────────────────────────────────── */}
        <Section
          icon={<Bot size={15} />}
          title="Native Agent Engine"
          description="Enable the NAE alongside RLM — switch per-session in the chat header"
        >
          <label className="flex items-center gap-3 cursor-pointer select-none">
            <button
              type="button"
              onClick={() => update('enabled', !local.enabled)}
              className={`relative w-10 h-5 rounded-full transition-colors cursor-pointer ${
                local.enabled ? 'bg-accent-blue' : 'bg-border-default'
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                  local.enabled ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
            <span className="text-sm text-text-primary">
              {local.enabled ? 'Enabled' : 'Disabled'}
            </span>
          </label>
          {local.enabled && (
            <p className="text-2xs text-accent-orange/80 bg-accent-orange/10 border border-accent-orange/20 rounded-lg px-3 py-2">
              NAE will start automatically on next launch and be available in every chat session.
            </p>
          )}
        </Section>

        {/* ── Provider & Model ──────────────────────────────────────── */}
        <Section
          icon={<Cpu size={15} />}
          title="Provider & Model"
          description="Choose the LLM provider and model for the agent loop"
        >
          <Field label="Provider">
            <select
              value={local.provider}
              onChange={(e) => update('provider', e.target.value as NaeSettings['provider'])}
              className="w-full px-3 py-2 rounded-lg border border-border-subtle bg-surface-overlay text-sm text-text-primary focus:outline-none focus:ring-1 focus:ring-accent-blue"
            >
              {NAE_PROVIDERS.map((p) => (
                <option key={p} value={p}>
                  {p.charAt(0).toUpperCase() + p.slice(1)}
                </option>
              ))}
            </select>
          </Field>

          <Field
            label="Model ID"
            hint={
              modelSuggestions.length > 0
                ? `Choose from suggestions or type a custom ID`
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

          {/* Custom base URL (Ollama / self-hosted) */}
          {(isOllama || local.baseUrl) && (
            <Field
              label="Base URL"
              hint={
                isOllama
                  ? 'Default: http://localhost:11434'
                  : 'Leave blank for the default API endpoint'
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
            <Field label="AWS Region" hint="The region where your Bedrock models are deployed">
              <input
                value={local.awsRegion ?? 'us-east-1'}
                onChange={(e) => update('awsRegion', e.target.value)}
                placeholder="us-east-1"
                className="w-full px-3 py-2 rounded-lg border border-border-subtle bg-surface-overlay text-sm text-text-primary placeholder-text-muted focus:outline-none focus:ring-1 focus:ring-accent-blue"
              />
            </Field>
          )}
        </Section>

        {/* ── Context Budget ────────────────────────────────────────── */}
        <Section
          icon={<Zap size={15} />}
          title="Context Budget"
          description="Token limits for the agent's sliding context window"
        >
          <Field
            label="Context Budget Ceiling"
            hint="Maximum context window (tokens). Compaction triggers at the warn threshold."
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

        {/* ── Multi-Agent ───────────────────────────────────────────── */}
        <Section
          icon={<Layers size={15} />}
          title="Multi-Agent Mode"
          description="Configure sub-agent spawning for complex tasks"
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
            hint="Maximum time to wait for a single MCP tool call before marking the server unavailable."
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

        {/* ── API Keys reminder ─────────────────────────────────────── */}
        <Section
          icon={<Globe size={15} />}
          title="API Keys"
          description="NAE uses tokens saved in the Tokens tab"
        >
          <p className="text-2xs text-text-muted leading-relaxed">
            Add your <strong className="text-text-primary">OPENAI_API_KEY</strong>,{' '}
            <strong className="text-text-primary">ANTHROPIC_API_KEY</strong>, or configure{' '}
            <strong className="text-text-primary">AWS credentials</strong> in their respective
            settings tabs. NAE picks them up automatically on next start.
          </p>
        </Section>
      </div>

      {/* ── Save button ───────────────────────────────────────────────── */}
      <div className="pt-3 border-t border-border-subtle">
        <button
          onClick={handleSave}
          disabled={saving}
          className="w-full flex items-center justify-center gap-2 py-2 px-4 rounded-lg bg-accent-blue hover:bg-accent-blue text-white text-sm font-medium transition-colors disabled:opacity-60"
        >
          {saving && <Loader2 size={14} className="animate-spin" />}
          {!saving && saved && <CheckCircle2 size={14} />}
          {!saving && !saved && <Save size={14} />}
          {saveLabel}{' '}
        </button>
        {local.enabled && (
          <p className="mt-2 text-center text-2xs text-text-muted">
            Restart required for changes to take effect.
          </p>
        )}
      </div>
    </div>
  )
}
