import { useState } from 'react'
import { Plus, Server, Globe, Cpu, Trash2, ChevronDown, ChevronRight, Key } from 'lucide-react'
import { useMcpStore } from '../../store/mcpStore'
import { McpSecretInput } from './McpSecretInput'
import { PlaintextCredentialWarning } from './PlaintextCredentialWarning'
import type { McpServerConfig, McpSecretEntryWithValue } from '@shared/types'

type NewServerDraft = {
  name: string
  transport: 'stdio' | 'sse'
  command: string
  args: string
  url: string
  isGlobal: boolean
}

const EMPTY_DRAFT: NewServerDraft = {
  name: '',
  transport: 'stdio',
  command: '',
  args: '',
  url: '',
  isGlobal: true,
}

export function McpSettings() {
  const { servers, addServer, removeServer, updateServer, setSecretKeys, secretKeyMap } =
    useMcpStore()
  const [draft, setDraft] = useState<NewServerDraft>(EMPTY_DRAFT)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [secretDrafts, setSecretDrafts] = useState<Record<string, McpSecretEntryWithValue[]>>({})
  const [saving, setSaving] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const allServers = [...servers].sort((a, b) => {
    // Global first, then alphabetical
    if (a.isGlobal !== b.isGlobal) return a.isGlobal ? -1 : 1
    return a.name.localeCompare(b.name)
  })

  const handleAdd = async () => {
    setError(null)
    if (!draft.name.trim()) return setError('Name is required')
    if (draft.transport === 'stdio' && !draft.command.trim())
      return setError('Command is required for stdio transport')
    if (draft.transport === 'sse' && !draft.url.trim())
      return setError('URL is required for SSE transport')

    try {
      const result = await window.api.invoke('mcp:add', {
        name: draft.name.trim(),
        transport: draft.transport,
        command: draft.transport === 'stdio' ? draft.command.trim() : undefined,
        args:
          draft.transport === 'stdio'
            ? draft.args
                .split(/\s+/)
                .map((a) => a.trim())
                .filter(Boolean)
            : undefined,
        url: draft.transport === 'sse' ? draft.url.trim() : undefined,
        isGlobal: draft.isGlobal,
        isEnabled: true,
      })
      if (result.ok) {
        addServer(result.data)
        setDraft(EMPTY_DRAFT)
      } else {
        setError(result.error ?? 'Failed to add server')
      }
    } catch (e) {
      setError(String(e))
    }
  }

  const handleRemove = async (id: string) => {
    try {
      await window.api.invoke('mcp:remove', { id })
    } catch (_) {}
    removeServer(id)
  }

  const handleToggle = async (server: McpServerConfig) => {
    try {
      const result = await window.api.invoke('mcp:toggle', {
        id: server.id,
        enabled: !server.isEnabled,
      })
      if (result.ok) updateServer(server.id, { isEnabled: !server.isEnabled })
    } catch (_) {}
  }

  const loadSecretKeys = async (serverId: string) => {
    try {
      const result = await window.api.invoke('mcp:list-secret-keys', { serverId })
      if (result.ok) setSecretKeys(serverId, result.data)
    } catch (_) {}
  }

  const toggleExpand = async (id: string) => {
    if (expandedId === id) {
      setExpandedId(null)
      return
    }
    setExpandedId(id)
    await loadSecretKeys(id)
    // Init draft secrets list if not already
    if (!secretDrafts[id]) {
      setSecretDrafts((prev) => ({ ...prev, [id]: [] }))
    }
  }

  const handleSaveSecrets = async (serverId: string) => {
    setSaving(serverId)
    try {
      const secrets = secretDrafts[serverId] ?? []
      const toSave = secrets.filter((s) => s.key.trim() && s.value.trim())
      await window.api.invoke('mcp:save-secrets', { serverId, secrets: toSave })
      await loadSecretKeys(serverId)
      // Clear draft values after save (keep keys only)
      setSecretDrafts((prev) => ({
        ...prev,
        [serverId]: (prev[serverId] ?? []).map((s) => ({ ...s, value: '' })),
      }))
    } catch (_) {}
    setSaving(null)
  }

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-semibold text-text-primary mb-0.5">MCP Servers</h3>
        <p className="text-xs text-text-muted">
          <strong className="text-text-secondary">Global</strong> servers are injected into every
          session automatically. <strong className="text-text-secondary">Session</strong> servers
          can be attached per-session via the Documents ▸ MCP tab.
        </p>
      </div>

      {/* Existing servers */}
      <div className="space-y-2">
        {allServers.length === 0 && (
          <p className="text-xs text-text-muted italic">No MCP servers configured yet.</p>
        )}
        {allServers.map((s) => (
          <div
            key={s.id}
            className="rounded-xl border border-border-default bg-surface-sunken overflow-hidden"
          >
            {/* Row */}
            <div className="flex items-center gap-3 px-3 py-2.5">
              <div
                className={`w-6 h-6 rounded-lg flex items-center justify-center shrink-0 ${
                  s.isEnabled
                    ? 'bg-accent-blue/20 text-accent-blue'
                    : 'bg-surface-overlay text-text-muted'
                }`}
              >
                {s.transport === 'sse' ? <Globe size={12} /> : <Cpu size={12} />}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5">
                  <p className="text-xs font-medium text-text-primary truncate">{s.name}</p>
                  <span
                    className={`shrink-0 text-2xs px-1.5 py-0.5 rounded-full font-medium ${
                      s.isGlobal
                        ? 'bg-accent-orange/15 text-accent-orange'
                        : 'bg-accent-blue/20 text-accent-blue'
                    }`}
                  >
                    {s.isGlobal ? 'global' : 'session'}
                  </span>
                </div>
                <p className="text-2xs text-text-muted truncate">
                  {s.transport === 'sse'
                    ? (s.url ?? '').replace(/([?&][^=\s]+)=([^&\s]{1,})/g, '$1=***')
                    : `${s.command} ${(s.args ?? []).join(' ')}`}
                </p>
              </div>
              {/* Toggle enabled */}
              <button
                onClick={() => handleToggle(s)}
                className={`text-2xs px-2 py-1 rounded-lg transition-colors ${
                  s.isEnabled
                    ? 'bg-accent-green/15 text-accent-green'
                    : 'bg-surface-overlay text-text-muted hover:text-text-secondary'
                }`}
              >
                {s.isEnabled ? 'Enabled' : 'Disabled'}
              </button>
              {/* Expand secrets */}
              <button
                onClick={() => toggleExpand(s.id)}
                className="p-1.5 text-text-muted hover:text-text-secondary transition-colors"
                title="Manage secrets"
              >
                <Key size={13} />
              </button>
              {/* Remove */}
              <button
                onClick={() => handleRemove(s.id)}
                className="p-1.5 text-text-muted hover:text-accent-red transition-colors"
                title="Remove server"
              >
                <Trash2 size={13} />
              </button>
              <button
                onClick={() => toggleExpand(s.id)}
                className="p-1 text-text-muted hover:text-text-secondary transition-colors"
              >
                {expandedId === s.id ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </button>
            </div>

            {/* Secrets panel */}
            {expandedId === s.id && (
              <div className="border-t border-border-subtle px-3 py-3 bg-surface-base space-y-3">
                <p className="text-2xs text-text-muted">
                  <strong className="text-text-secondary">ENV</strong> secrets are injected as
                  environment variables when the stdio subprocess starts.{' '}
                  <strong className="text-text-secondary">HEADER</strong> secrets are sent as HTTP
                  headers for SSE connections. Values are encrypted at rest using OS keychain.
                </p>
                <PlaintextCredentialWarning />
                {/* Saved keys */}
                {(secretKeyMap[s.id] ?? []).length > 0 && (
                  <div className="space-y-1">
                    <p className="text-2xs text-text-muted font-medium uppercase tracking-wide">
                      Saved keys
                    </p>
                    {(secretKeyMap[s.id] ?? []).map((k) => (
                      <div
                        key={k.key}
                        className="flex items-center gap-2 text-2xs text-text-muted font-mono"
                      >
                        <span className="px-1.5 py-0.5 rounded bg-surface-overlay text-2xs uppercase">
                          {k.type}
                        </span>
                        <span>{k.key}</span>
                        <span className="text-text-muted/50">••••••••</span>
                      </div>
                    ))}
                  </div>
                )}
                {/* New secrets form */}
                <div className="space-y-2">
                  {(secretDrafts[s.id] ?? []).map((sec, i) => (
                    <McpSecretInput
                      key={i}
                      secret={sec}
                      onChange={(updated) =>
                        setSecretDrafts((prev) => ({
                          ...prev,
                          [s.id]: (prev[s.id] ?? []).map((x, j) => (j === i ? updated : x)),
                        }))
                      }
                      onRemove={() =>
                        setSecretDrafts((prev) => ({
                          ...prev,
                          [s.id]: (prev[s.id] ?? []).filter((_, j) => j !== i),
                        }))
                      }
                    />
                  ))}
                  <button
                    onClick={() =>
                      setSecretDrafts((prev) => ({
                        ...prev,
                        [s.id]: [...(prev[s.id] ?? []), { key: '', type: 'env', value: '' }],
                      }))
                    }
                    className="flex items-center gap-1.5 text-2xs text-text-muted hover:text-accent-blue  transition-colors"
                  >
                    <Plus size={12} />
                    Add secret
                  </button>
                </div>
                {(secretDrafts[s.id] ?? []).some((sec) => sec.key.trim() && sec.value.trim()) && (
                  <button
                    onClick={() => handleSaveSecrets(s.id)}
                    disabled={saving === s.id}
                    className="px-3 py-1.5 rounded-lg bg-accent-blue hover:bg-accent-blue disabled:opacity-50 text-white text-xs font-medium transition-colors"
                  >
                    {saving === s.id ? 'Saving…' : 'Save secrets'}
                  </button>
                )}
              </div>
            )}
          </div>
        ))}
      </div>

      {/* Add new server form */}
      <div className="rounded-xl border border-border-default bg-surface-sunken p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Server size={13} className="text-text-muted" />
          <p className="text-xs font-medium text-text-primary">Add MCP Server</p>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1">
            <label className="text-2xs text-text-muted uppercase tracking-wide">Name</label>
            <input
              type="text"
              value={draft.name}
              onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
              placeholder="e.g. Filesystem"
              className="w-full px-2.5 py-1.5 rounded-lg bg-surface-base border border-border-default text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue"
            />
          </div>
          <div className="space-y-1">
            <label className="text-2xs text-text-muted uppercase tracking-wide">Transport</label>
            <select
              value={draft.transport}
              onChange={(e) =>
                setDraft((d) => ({ ...d, transport: e.target.value as 'stdio' | 'sse' }))
              }
              className="w-full px-2.5 py-1.5 rounded-lg bg-surface-base border border-border-default text-xs text-text-primary focus:outline-none focus:border-accent-blue"
            >
              <option value="stdio">stdio (subprocess)</option>
              <option value="sse">SSE (HTTP)</option>
            </select>
          </div>
        </div>

        {draft.transport === 'stdio' ? (
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-2xs text-text-muted uppercase tracking-wide">Command</label>
              <input
                type="text"
                value={draft.command}
                onChange={(e) => setDraft((d) => ({ ...d, command: e.target.value }))}
                placeholder="npx or /usr/bin/python3"
                className="w-full px-2.5 py-1.5 rounded-lg bg-surface-base border border-border-default text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue font-mono"
              />
            </div>
            <div className="space-y-1">
              <label className="text-2xs text-text-muted uppercase tracking-wide">
                Args (space-separated)
              </label>
              <input
                type="text"
                value={draft.args}
                onChange={(e) => setDraft((d) => ({ ...d, args: e.target.value }))}
                placeholder="-m mcp_server --port 8080"
                className="w-full px-2.5 py-1.5 rounded-lg bg-surface-base border border-border-default text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue font-mono"
              />
            </div>
          </div>
        ) : (
          <div className="space-y-1">
            <label className="text-2xs text-text-muted uppercase tracking-wide">URL</label>
            <input
              type="url"
              value={draft.url}
              onChange={(e) => setDraft((d) => ({ ...d, url: e.target.value }))}
              placeholder="https://api.example.com/mcp"
              className="w-full px-2.5 py-1.5 rounded-lg bg-surface-base border border-border-default text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue font-mono"
            />
          </div>
        )}

        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2 cursor-pointer select-none text-xs text-text-secondary">
            <input
              type="checkbox"
              checked={draft.isGlobal}
              onChange={(e) => setDraft((d) => ({ ...d, isGlobal: e.target.checked }))}
              className="w-3 h-3 accent-mira-500"
            />
            Apply to all sessions (global)
          </label>
        </div>

        {error && <p className="text-xs text-accent-red">{error}</p>}

        <button
          onClick={handleAdd}
          disabled={!draft.name.trim()}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent-blue hover:bg-accent-blue disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-medium transition-colors"
        >
          <Plus size={13} />
          Add Server
        </button>
      </div>
    </div>
  )
}
