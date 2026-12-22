import { useState, useEffect } from 'react'
import {
  Plus,
  Trash2,
  Eye,
  EyeOff,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Key,
  Coins,
  ChevronDown,
  ChevronUp,
  Zap,
} from 'lucide-react'
import { useCredentialStore } from '../../store/credentialStore'
import { PlaintextCredentialWarning } from './PlaintextCredentialWarning'
import { useNativeAgentStore } from '../../store/nativeAgentStore'

interface TokenForm {
  label: string
  envVar: string
  value: string
  description: string
}

const EMPTY_FORM: TokenForm = { label: '', envVar: '', value: '', description: '' }

function labelToEnvVar(label: string): string {
  return label
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
}

/** Pastel accent colours cycling per token */
const TOKEN_COLORS = [
  'bg-accent-blue/15 text-accent-blue border-accent-blue/20',
  'bg-accent-blue/10 text-accent-blue border-accent-blue/20',
  'bg-accent-green/10 text-accent-green border-accent-green/20',
  'bg-accent-orange/10 text-accent-orange border-accent-orange/20',
  'bg-accent-purple/10 text-accent-purple border-accent-purple/20',
]

/** Common tokens users need — shown as quick-fill chips */
const QUICK_TOKENS: Array<{
  label: string
  envVar: string
  placeholder: string
  engine: string
  engineColor: string
}> = [
  {
    label: 'OpenAI API Key',
    envVar: 'OPENAI_API_KEY',
    placeholder: 'sk-…',
    engine: 'NAE · OpenAI',
    engineColor: 'text-accent-green',
  },
  {
    label: 'Anthropic API Key',
    envVar: 'ANTHROPIC_API_KEY',
    placeholder: 'sk-ant-…',
    engine: 'NAE · Anthropic',
    engineColor: 'text-accent-orange',
  },
  {
    label: 'Ollama Base URL',
    envVar: 'OLLAMA_BASE_URL',
    placeholder: 'http://localhost:11434',
    engine: 'NAE · Ollama',
    engineColor: 'text-accent-purple',
  },
]

export function ApiTokens() {
  const { tokens, setTokens } = useCredentialStore()
  const isNaeEnabled = useNativeAgentStore((s) => s.isEnabled)

  const [form, setForm] = useState<TokenForm>(EMPTY_FORM)
  const [showValue, setShowValue] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false)

  useEffect(() => {
    if (form.label) {
      setForm((p) => ({ ...p, envVar: labelToEnvVar(p.label) }))
    }
  }, [form.label])

  // Auto-open form when the vault is empty so the CTA is immediately visible
  useEffect(() => {
    if (tokens.length === 0) setFormOpen(true)
  }, [tokens.length])

  const loadTokens = async () => {
    try {
      const result = await window.api.invoke('credentials:list-tokens')
      if (result.ok) setTokens(result.data)
    } catch (_) {}
  }

  const handleAdd = async () => {
    if (!form.label.trim() || !form.value.trim()) return
    setSaving(true)
    setSaveError(null)
    try {
      const result = await window.api.invoke('credentials:save-token', {
        label: form.label.trim(),
        envVar: form.envVar.trim() || labelToEnvVar(form.label.trim()),
        description: form.description.trim(),
        value: form.value.trim(),
      })
      if (result.ok) {
        setSaved(true)
        setForm(EMPTY_FORM)
        setShowValue(false)
        setFormOpen(false)
        await loadTokens()
        setTimeout(() => setSaved(false), 2500)
      } else {
        setSaveError(result.error ?? 'Save failed')
      }
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : 'Unknown error')
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (id: string) => {
    setDeletingId(id)
    try {
      await window.api.invoke('credentials:delete-token', { id })
      await loadTokens()
    } finally {
      setDeletingId(null)
    }
  }

  /** Pre-fill the form from a quick-fill chip and open it */
  const applyQuickToken = (qt: (typeof QUICK_TOKENS)[number]) => {
    setForm({ label: qt.label, envVar: qt.envVar, value: '', description: '' })
    setFormOpen(true)
    setShowValue(true)
    setSaveError(null)
  }

  const existingEnvVars = new Set(tokens.map((t) => t.envVar))

  return (
    <div className="space-y-5">
      <PlaintextCredentialWarning />
      {/* Header */}
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-xl bg-accent-orange/10 flex items-center justify-center shrink-0">
          <Coins size={16} className="text-accent-orange" />
        </div>
        <div>
          <h3 className="text-lg font-semibold text-text-primary">API Tokens</h3>
          <p className="text-xs text-text-muted mt-0.5">
            Stored securely in your OS keychain. Injected as environment variables each time an
            engine starts.
          </p>
        </div>
      </div>

      {/* Which key do I need? */}
      <div className="rounded-xl border border-border-subtle bg-surface-base overflow-hidden">
        <div className="flex items-center gap-2 px-4 py-2.5 border-b border-border-subtle bg-surface-overlay/40">
          <Zap size={12} className="text-accent-blue" />
          <p className="text-2xs font-semibold text-text-secondary uppercase tracking-wider">
            Which key do I need?
          </p>
        </div>
        <div className="p-4 space-y-2 text-2xs">
          <div className="flex items-start gap-2">
            <span className="w-1.5 h-1.5 rounded-full bg-accent-blue shrink-0 mt-1.5" />
            <span className="text-text-muted">
              <span className="font-medium text-text-primary">RLM Engine</span> and{' '}
              <span className="font-medium text-text-primary">Native Agent · Bedrock</span> both use
              AWS Bedrock — set credentials in the{' '}
              <span className="text-accent-blue">AWS Credentials</span> tab. No token needed here.
            </span>
          </div>
          <div className="flex items-start gap-2">
            <span className="w-1.5 h-1.5 rounded-full bg-accent-blue shrink-0 mt-1.5" />
            <span className="text-text-muted">
              <span className="font-medium text-text-primary">Native Agent · OpenAI</span> → add{' '}
              <code className="text-accent-green font-mono text-2xs">OPENAI_API_KEY</code>
            </span>
          </div>
          <div className="flex items-start gap-2">
            <span className="w-1.5 h-1.5 rounded-full bg-accent-blue shrink-0 mt-1.5" />
            <span className="text-text-muted">
              <span className="font-medium text-text-primary">Native Agent · Anthropic</span> → add{' '}
              <code className="text-accent-orange font-mono text-2xs">ANTHROPIC_API_KEY</code>
            </span>
          </div>
          <div className="flex items-start gap-2">
            <span className="w-1.5 h-1.5 rounded-full bg-accent-blue shrink-0 mt-1.5" />
            <span className="text-text-muted">
              <span className="font-medium text-text-primary">Native Agent · Ollama</span> → no key
              needed (local); optionally set{' '}
              <code className="text-accent-purple font-mono text-2xs">OLLAMA_BASE_URL</code>
            </span>
          </div>
        </div>
      </div>

      {/* Quick-fill chips */}
      <div>
        <p className="text-2xs font-semibold text-text-muted uppercase tracking-wider mb-2">
          Quick add
        </p>
        <div className="flex flex-wrap gap-2">
          {QUICK_TOKENS.map((qt) => {
            const already = existingEnvVars.has(qt.envVar)
            return (
              <button
                key={qt.envVar}
                onClick={() => !already && applyQuickToken(qt)}
                disabled={already}
                title={already ? `${qt.envVar} already saved` : `Pre-fill form for ${qt.label}`}
                className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-2xs font-medium transition-all ${
                  already
                    ? 'border-border-subtle text-text-muted opacity-40 cursor-not-allowed'
                    : 'border-border-subtle bg-surface-base hover:bg-surface-overlay hover:border-accent-blue/40 text-text-secondary cursor-pointer'
                }`}
              >
                {already ? (
                  <CheckCircle2 size={10} className="text-accent-green" />
                ) : (
                  <Plus size={10} className="text-accent-blue" />
                )}
                <span className="font-mono">{qt.envVar}</span>
                <span className={`text-2xs ${already ? 'text-text-muted' : qt.engineColor}`}>
                  {already ? '✓ added' : qt.engine}
                </span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Token list */}
      {tokens.length > 0 && (
        <div className="space-y-2">
          {tokens.map((token, idx) => {
            const colorClass = TOKEN_COLORS[idx % TOKEN_COLORS.length]
            return (
              <div
                key={token.id}
                className="flex items-center gap-3 px-4 py-3 rounded-xl border border-border-subtle bg-surface-base hover:bg-surface-raised transition-colors group"
              >
                <div
                  className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 border ${colorClass}`}
                >
                  <Key size={11} />
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-semibold text-text-primary truncate">{token.label}</p>
                  <p className="text-2xs font-mono text-accent-blue mt-0.5 truncate">
                    ${token.envVar}
                  </p>
                  {token.description && (
                    <p className="text-2xs text-text-muted mt-0.5 truncate">{token.description}</p>
                  )}
                </div>
                <button
                  onClick={() => handleDelete(token.id)}
                  disabled={deletingId === token.id}
                  className="opacity-0 group-hover:opacity-100 p-1.5 rounded-lg text-text-muted hover:text-accent-red hover:bg-accent-red/10 transition-all disabled:opacity-40"
                  title="Delete token"
                >
                  {deletingId === token.id ? (
                    <Loader2 size={13} className="animate-spin" />
                  ) : (
                    <Trash2 size={13} />
                  )}
                </button>
              </div>
            )
          })}
        </div>
      )}

      {/* Add token — collapsible */}
      <div className="rounded-xl border border-border-subtle overflow-hidden">
        <button
          onClick={() => {
            setFormOpen((p) => !p)
            setSaveError(null)
          }}
          className="w-full flex items-center gap-2.5 px-4 py-3 bg-surface-overlay/50 hover:bg-surface-overlay text-left transition-colors"
        >
          <Plus size={13} className="text-accent-blue shrink-0" />
          <span className="text-xs font-semibold text-text-primary flex-1">
            {tokens.length === 0 ? 'Add your first token' : 'Add another token'}
          </span>
          {saved && !formOpen && (
            <span className="flex items-center gap-1 text-2xs text-accent-green font-medium">
              <CheckCircle2 size={11} />
              Token added!
            </span>
          )}
          {formOpen ? (
            <ChevronUp size={13} className="text-text-muted shrink-0" />
          ) : (
            <ChevronDown size={13} className="text-text-muted shrink-0" />
          )}
        </button>

        {formOpen && (
          <div className="p-4 space-y-3 bg-surface-sunken border-t border-border-subtle">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-text-secondary uppercase tracking-wide">
                  Label <span className="text-accent-red">*</span>
                </label>
                <input
                  value={form.label}
                  onChange={(e) => setForm((p) => ({ ...p, label: e.target.value }))}
                  placeholder="OpenAI API Key"
                  className="input-base text-xs"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-semibold text-text-secondary uppercase tracking-wide">
                  Env var name
                </label>
                <input
                  value={form.envVar}
                  onChange={(e) => setForm((p) => ({ ...p, envVar: e.target.value.toUpperCase() }))}
                  placeholder="OPENAI_API_KEY"
                  className="input-base text-xs font-mono"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-text-secondary uppercase tracking-wide">
                Value <span className="text-accent-red">*</span>
              </label>
              <div className="relative">
                <input
                  type={showValue ? 'text' : 'password'}
                  value={form.value}
                  onChange={(e) => setForm((p) => ({ ...p, value: e.target.value }))}
                  placeholder={
                    QUICK_TOKENS.find((q) => q.envVar === form.envVar)?.placeholder ??
                    'Paste your key…'
                  }
                  className="input-base text-xs font-mono pr-9"
                  autoComplete="off"
                />
                <button
                  type="button"
                  onClick={() => setShowValue((p) => !p)}
                  tabIndex={-1}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-secondary transition-colors"
                >
                  {showValue ? <EyeOff size={13} /> : <Eye size={13} />}
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-text-secondary uppercase tracking-wide">
                Description
                <span className="font-normal normal-case text-text-muted ml-1">(optional)</span>
              </label>
              <input
                value={form.description}
                onChange={(e) => setForm((p) => ({ ...p, description: e.target.value }))}
                placeholder="e.g. Used by NAE for OpenAI calls"
                className="input-base text-xs"
              />
            </div>

            {saveError && (
              <div className="flex items-center gap-2 text-xs text-accent-red">
                <AlertCircle size={12} />
                {saveError}
              </div>
            )}

            <p className="text-2xs text-text-muted">
              Stored in your OS keychain and injected the next time the engine starts.
              {isNaeEnabled
                ? ' To apply immediately: go to Engine → switch to RLM, then back to NAE.'
                : ''}
            </p>

            <div className="flex items-center gap-3 pt-1">
              <button
                onClick={handleAdd}
                disabled={saving || !form.label.trim() || !form.value.trim()}
                className="flex items-center gap-2 px-4 py-2 rounded-xl bg-accent-blue hover:bg-accent-blue disabled:opacity-50 text-white text-xs font-semibold transition-colors"
              >
                {saving ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : saved ? (
                  <CheckCircle2 size={13} />
                ) : (
                  <Plus size={13} />
                )}
                {saving ? 'Saving…' : saved ? 'Saved!' : 'Add token'}
              </button>
              <button
                onClick={() => {
                  setFormOpen(false)
                  setForm(EMPTY_FORM)
                  setSaveError(null)
                }}
                className="px-3 py-2 text-xs text-text-muted hover:text-text-secondary transition-colors"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
