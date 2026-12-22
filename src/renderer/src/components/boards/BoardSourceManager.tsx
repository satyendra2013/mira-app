/**
 * BoardSourceManager — dedicated UI for managing board data sources.
 * Add, test, remove, and discover schema for data sources.
 */

import { useState, useCallback, useEffect, useRef, useMemo } from 'react'
import {
  Plus,
  Trash2,
  Database,
  FileSpreadsheet,
  Server,
  CheckCircle2,
  XCircle,
  Loader2,
  RefreshCw,
  Pencil,
  FolderOpen,
  UploadCloud,
  History,
  Link2,
} from 'lucide-react'

import { useBoardStore } from '../../store/boardStore'
import type {
  BoardSource,
  BoardSourceType,
  ColumnSchema,
  CacheMode,
} from '../../../../shared/board-types'

interface BoardSourceManagerProps {
  boardId: string
  onClose?: () => void
}

const SOURCE_TYPES: { type: BoardSourceType; label: string; icon: React.ReactNode }[] = [
  { type: 'file', label: 'Local File', icon: <FileSpreadsheet size={14} /> },
  { type: 'sql', label: 'SQL Database', icon: <Database size={14} /> },
  { type: 'snowflake', label: 'Snowflake', icon: <Server size={14} /> },
  { type: 'databricks', label: 'Databricks', icon: <Server size={14} /> },
  { type: 'mcp', label: 'MCP Server', icon: <Server size={14} /> },
]

const CACHE_MODES: { value: CacheMode; label: string; desc: string }[] = [
  { value: 'full', label: 'Full Cache', desc: 'All data cached on disk' },
  { value: 'schema-only', label: 'Schema-Only', desc: 'Only column metadata cached' },
  { value: 'zero', label: 'No Cache', desc: 'Query source directly each time' },
]

interface SourceForm {
  sourceType: BoardSourceType
  alias: string
  cacheMode: CacheMode
  config: Record<string, string>
  query: string
}

const EMPTY_FORM: SourceForm = {
  sourceType: 'file',
  alias: '',
  cacheMode: 'schema-only',
  config: {},
  query: '',
}

// Config fields per source type
const SOURCE_FIELDS: Record<BoardSourceType, { key: string; label: string; type?: string }[]> = {
  file: [{ key: 'filePath', label: 'File Path' }],
  snowflake: [
    { key: 'account', label: 'Account' },
    { key: 'warehouse', label: 'Warehouse' },
    { key: 'database', label: 'Database' },
    { key: 'schema', label: 'Schema' },
    { key: 'username', label: 'Username' },
    { key: 'password', label: 'Password', type: 'password' },
  ],
  databricks: [
    { key: 'host', label: 'Host URL' },
    { key: 'httpPath', label: 'HTTP Path' },
    { key: 'token', label: 'Access Token', type: 'password' },
  ],
  sql: [
    { key: 'client', label: 'Driver (pg, mysql2, tedious)' },
    { key: 'host', label: 'Host' },
    { key: 'port', label: 'Port' },
    { key: 'database', label: 'Database' },
    { key: 'user', label: 'Username' },
    { key: 'password', label: 'Password', type: 'password' },
  ],
  mcp: [
    { key: 'serverId', label: 'MCP Server ID' },
    { key: 'toolName', label: 'Tool Name' },
    { key: 'resultPath', label: 'Result File Path (optional, for pre-fetched data)' },
  ],
}

export function BoardSourceManager({
  boardId,
  onClose,
}: Readonly<BoardSourceManagerProps>): JSX.Element {
  const {
    sources,
    boards,
    addSource,
    removeSource,
    updateSource,
    testSource,
    discoverSchema,
    loadSources,
  } = useBoardStore()
  const boardSources = sources[boardId] ?? []

  // Aggregate sources from all OTHER boards (deduplicated by sourceType::alias)
  const previousSources = useMemo((): Array<{ source: BoardSource; boardName: string }> => {
    const currentAliases = new Set(boardSources.map((s) => `${s.sourceType}::${s.alias}`))
    const seen = new Set<string>()
    const result: Array<{ source: BoardSource; boardName: string }> = []
    for (const board of boards) {
      if (board.id === boardId) continue
      for (const src of sources[board.id] ?? []) {
        const key = `${src.sourceType}::${src.alias}`
        if (!seen.has(key) && !currentAliases.has(key)) {
          seen.add(key)
          result.push({ source: src, boardName: board.name })
        }
      }
    }
    return result
  }, [boards, sources, boardId, boardSources])

  // Load sources for all boards so previousSources is populated
  useEffect(() => {
    void Promise.all(boards.filter((b) => b.id !== boardId).map((b) => loadSources(b.id)))
  }, [boards, boardId, loadSources])

  const [showAdd, setShowAdd] = useState(false)
  const [form, setForm] = useState<SourceForm>({ ...EMPTY_FORM })
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editConfig, setEditConfig] = useState<Record<string, string>>({})
  const [editQuery, setEditQuery] = useState('')
  const [testResults, setTestResults] = useState<
    Record<string, { ok: boolean; error?: string; schema?: ColumnSchema[] }>
  >({})
  const [testing, setTesting] = useState<string | null>(null)
  const [expandedSchema, setExpandedSchema] = useState<Record<string, boolean>>({})
  const [adding, setAdding] = useState(false)
  const [mcpServers, setMcpServers] = useState<{ id: string; name: string }[]>([])
  const [fileDragOver, setFileDragOver] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Load MCP server list for dropdown
  useEffect(() => {
    globalThis.api
      .invoke('mcp:list')
      .then((result: { ok: boolean; data?: { id: string; name: string }[] }) => {
        if (result.ok && result.data) setMcpServers(result.data)
      })
      .catch(() => {})
  }, [])

  const handleAdd = useCallback(async () => {
    if (!form.alias.trim()) return
    setAdding(true)
    await addSource({
      boardId,
      sourceType: form.sourceType,
      alias: form.alias.trim(),
      config: form.config,
      query: form.query,
      cacheMode: form.cacheMode,
    })
    setForm({ ...EMPTY_FORM })
    setShowAdd(false)
    setAdding(false)
    await loadSources(boardId)
  }, [form, boardId, addSource, loadSources])

  const handleTest = useCallback(
    async (source: BoardSource) => {
      setTesting(source.id)
      const result = await testSource(source.id, boardId)
      if (result) {
        setTestResults((prev) => ({ ...prev, [source.id]: result }))
      }
      setTesting(null)
    },
    [testSource, boardId]
  )

  const handleDiscover = useCallback(
    async (source: BoardSource) => {
      setTesting(source.id)
      const schema = await discoverSchema(source.id, boardId)
      if (schema.length > 0) {
        setTestResults((prev) => ({
          ...prev,
          [source.id]: { ok: true, schema },
        }))
      }
      setTesting(null)
    },
    [discoverSchema, boardId]
  )

  const handleRemove = useCallback(
    async (sourceId: string) => {
      await removeSource(sourceId, boardId)
      await loadSources(boardId)
    },
    [removeSource, boardId, loadSources]
  )

  const handleStartEdit = useCallback((source: BoardSource) => {
    setEditingId(source.id)
    setEditConfig(
      Object.fromEntries(Object.entries(source.config).map(([k, v]) => [k, String(v ?? '')]))
    )
    setEditQuery(source.query)
  }, [])

  const handleSaveEdit = useCallback(
    async (sourceId: string) => {
      await updateSource(sourceId, boardId, { config: editConfig, query: editQuery })
      setEditingId(null)
    },
    [updateSource, boardId, editConfig, editQuery]
  )

  return (
    <div className="flex flex-col h-full bg-surface-raised border-l border-border-subtle">
      {/* Header */}
      <div className="px-4 py-3 border-b border-border-subtle flex items-center justify-between">
        <h3 className="text-sm font-semibold text-text-primary">Data Sources</h3>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowAdd(!showAdd)}
            className="flex items-center gap-1 px-2 py-1 rounded bg-accent-blue text-white text-xs font-medium hover:bg-accent-hover transition-colors"
          >
            <Plus size={12} /> Add Source
          </button>
          {onClose && (
            <button
              onClick={onClose}
              className="text-xs text-text-muted hover:text-text-primary transition-colors"
            >
              Close
            </button>
          )}
        </div>
      </div>

      {/* Add Source Form */}
      {showAdd && (
        <div className="px-4 py-3 border-b border-border-subtle space-y-3 bg-surface-overlay/50">
          <div className="flex items-center gap-2">
            {SOURCE_TYPES.map((st) => (
              <button
                key={st.type}
                onClick={() => setForm((f) => ({ ...f, sourceType: st.type, config: {} }))}
                className={`flex items-center gap-1 px-2 py-1 rounded text-xs transition-colors ${
                  form.sourceType === st.type
                    ? 'bg-accent-blue/15 text-accent-blue font-medium'
                    : 'text-text-muted hover:text-text-primary'
                }`}
              >
                {st.icon} {st.label}
              </button>
            ))}
          </div>

          <input
            value={form.alias}
            onChange={(e) => setForm((f) => ({ ...f, alias: e.target.value }))}
            placeholder="Source alias (e.g., weekly_sales)"
            className="w-full text-xs bg-surface-overlay border border-border-subtle rounded px-2 py-1.5 text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue"
          />

          {SOURCE_FIELDS[form.sourceType].map((field) => {
            // ── File browse zone (replaces plain path text input) ──
            if (form.sourceType === 'file' && field.key === 'filePath') {
              const chosenPath = form.config['filePath'] || ''
              const fileName = chosenPath ? (chosenPath.split('/').pop() ?? chosenPath) : ''
              const pickFile = (): void => {
                fileInputRef.current?.click()
              }
              return (
                <div key={field.key} className="space-y-1.5">
                  {/* Hidden native file input */}
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".csv,.json,.parquet,.tsv"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      if (!file) return
                      const path = globalThis.api.getPathForFile(file)
                      const name = file.name
                        .replaceAll(/\.[^.]+$/g, '')
                        .replaceAll(/[^a-zA-Z0-9]/g, '_')
                      setForm((f) => ({
                        ...f,
                        config: { ...f.config, filePath: path },
                        alias: f.alias || name,
                      }))
                    }}
                  />

                  {chosenPath ? (
                    /* File selected — show pill */
                    <div className="flex items-center gap-2 px-3 py-2 rounded-lg border border-accent-blue/30 bg-accent-blue/5">
                      <FileSpreadsheet size={14} className="text-accent-blue shrink-0" />
                      <span
                        className="text-xs font-medium text-text-primary truncate flex-1"
                        title={chosenPath}
                      >
                        {fileName}
                      </span>
                      <button
                        onClick={pickFile}
                        className="text-2xs text-accent-blue hover:underline shrink-0"
                      >
                        Change
                      </button>
                    </div>
                  ) : (
                    /* Drop / browse zone */
                    <button
                      type="button"
                      onClick={pickFile}
                      onDragOver={(e) => {
                        e.preventDefault()
                        setFileDragOver(true)
                      }}
                      onDragLeave={() => setFileDragOver(false)}
                      onDrop={(e) => {
                        e.preventDefault()
                        setFileDragOver(false)
                        const file = e.dataTransfer.files?.[0]
                        if (!file) return
                        const path = globalThis.api.getPathForFile(file)
                        const name = file.name
                          .replaceAll(/\.[^.]+$/g, '')
                          .replaceAll(/[^a-zA-Z0-9]/g, '_')
                        setForm((f) => ({
                          ...f,
                          config: { ...f.config, filePath: path },
                          alias: f.alias || name,
                        }))
                      }}
                      className={`w-full flex flex-col items-center gap-2 py-5 rounded-xl border-2 border-dashed transition-colors ${
                        fileDragOver
                          ? 'border-accent-blue bg-accent-blue/5'
                          : 'border-border-subtle hover:border-accent-blue/50 hover:bg-surface-overlay'
                      }`}
                    >
                      <UploadCloud size={20} className="text-text-muted" />
                      <div className="text-center">
                        <p className="text-xs font-medium text-text-primary">
                          Drop file here or <span className="text-accent-blue">browse</span>
                        </p>
                        <p className="text-2xs text-text-muted mt-0.5">CSV, JSON, TSV, Parquet</p>
                      </div>
                      <div className="flex items-center gap-1.5 px-3 py-1 rounded-lg bg-surface-overlay border border-border-subtle">
                        <FolderOpen size={12} className="text-text-muted" />
                        <span className="text-2xs text-text-secondary">Choose file…</span>
                      </div>
                    </button>
                  )}
                </div>
              )
            }

            // ── MCP server dropdown ──
            if (field.key === 'serverId' && form.sourceType === 'mcp' && mcpServers.length > 0) {
              return (
                <select
                  key={field.key}
                  value={form.config[field.key] || ''}
                  onChange={(e) =>
                    setForm((f) => ({
                      ...f,
                      config: { ...f.config, [field.key]: e.target.value },
                    }))
                  }
                  className="w-full text-xs bg-surface-overlay border border-border-subtle rounded px-2 py-1.5 text-text-primary focus:outline-none focus:border-accent-blue"
                >
                  <option value="">Select MCP Server...</option>
                  {mcpServers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name || s.id}
                    </option>
                  ))}
                </select>
              )
            }

            // ── Default text input ──
            return (
              <input
                key={field.key}
                type={field.type || 'text'}
                value={form.config[field.key] || ''}
                onChange={(e) =>
                  setForm((f) => ({
                    ...f,
                    config: { ...f.config, [field.key]: e.target.value },
                  }))
                }
                placeholder={field.label}
                className="w-full text-xs bg-surface-overlay border border-border-subtle rounded px-2 py-1.5 text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue"
              />
            )
          })}

          {form.sourceType !== 'file' && (
            <textarea
              value={form.query}
              onChange={(e) => setForm((f) => ({ ...f, query: e.target.value }))}
              placeholder="SQL query or tool spec..."
              rows={2}
              className="w-full text-xs bg-surface-overlay border border-border-subtle rounded px-2 py-1.5 text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue font-mono resize-none"
            />
          )}

          <div className="flex items-center gap-2">
            <span className="text-2xs text-text-muted">Cache:</span>
            {CACHE_MODES.map((cm) => (
              <button
                key={cm.value}
                onClick={() => setForm((f) => ({ ...f, cacheMode: cm.value }))}
                className={`px-2 py-0.5 rounded text-2xs transition-colors ${
                  form.cacheMode === cm.value
                    ? 'bg-accent-blue/15 text-accent-blue font-medium'
                    : 'text-text-muted hover:text-text-primary'
                }`}
                title={cm.desc}
              >
                {cm.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 pt-1">
            <button
              onClick={handleAdd}
              disabled={!form.alias.trim() || adding}
              className="px-3 py-1 rounded bg-accent-blue text-white text-xs font-medium hover:bg-accent-hover disabled:opacity-50 transition-colors"
            >
              {adding ? 'Adding...' : 'Add Source'}
            </button>
            <button
              onClick={() => {
                setShowAdd(false)
                setForm({ ...EMPTY_FORM })
              }}
              className="px-3 py-1 rounded text-xs text-text-muted hover:text-text-primary transition-colors"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Source List */}
      <div className="flex-1 overflow-auto">
        {boardSources.length === 0 ? (
          <div className="flex flex-col h-full">
            {/* Previously used sources from other boards */}
            {previousSources.length > 0 && (
              <div className="px-4 pt-4 pb-3 border-b border-border-subtle space-y-3">
                <div className="flex items-center gap-2">
                  <History size={12} className="text-text-muted" />
                  <p className="text-2xs font-medium uppercase tracking-wider text-text-muted">
                    Previously connected sources
                  </p>
                </div>
                <div className="space-y-2">
                  {previousSources.slice(0, 8).map(({ source, boardName }) => {
                    const srcDef = SOURCE_TYPES.find((s) => s.type === source.sourceType)
                    return (
                      <button
                        key={source.id}
                        className="w-full flex items-center gap-3 rounded-xl border border-border-subtle bg-surface-base px-3 py-2.5 text-left transition-all hover:border-accent-blue/40 hover:bg-surface-overlay group"
                        onClick={async () => {
                          await addSource({
                            boardId,
                            sourceType: source.sourceType,
                            alias: source.alias,
                            config: source.config,
                            copySecretsFrom: source.id,
                            query: source.query,
                            cacheMode: source.cacheMode,
                          })
                          await loadSources(boardId)
                        }}
                      >
                        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-surface-overlay group-hover:bg-accent-blue/10 transition-colors text-text-muted group-hover:text-accent-blue">
                          {srcDef?.icon ?? <Database size={14} />}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-medium text-text-primary">
                              {source.alias}
                            </span>
                            <span className="rounded-full bg-surface-overlay px-1.5 py-0.5 text-2xs text-text-muted capitalize">
                              {source.sourceType}
                            </span>
                          </div>
                          <p className="text-2xs text-text-muted truncate mt-0.5">
                            From <span className="text-text-secondary">{boardName}</span>
                          </p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
                          <Link2 size={11} className="text-accent-blue" />
                          <span className="text-2xs text-accent-blue font-medium">Reuse</span>
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
            {/* Empty state */}
            <div className="flex-1 flex items-center justify-center">
              <div className="text-center space-y-2 px-6">
                <Database size={24} className="text-text-muted/30 mx-auto" />
                <p className="text-xs text-text-muted">No data sources connected.</p>
                <p className="text-2xs text-text-muted">
                  {previousSources.length > 0
                    ? 'Reuse a previous source above or add a new one.'
                    : 'Add a source to start building panels.'}
                </p>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="divide-y divide-border-subtle">
              {boardSources.map((source) => {
                const testResult = testResults[source.id]
                // Use tested schema if available, otherwise fall back to the persisted schemaHint
                // so file sources (including parquet) show columns immediately after ingest.
                const displaySchema =
                  testResult?.schema ??
                  (source.schemaHint && source.schemaHint.length > 0
                    ? source.schemaHint
                    : undefined)
                return (
                  <div key={source.id} className="px-4 py-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        {SOURCE_TYPES.find((s) => s.type === source.sourceType)?.icon}
                        <span className="text-xs font-medium text-text-primary">
                          {source.alias}
                        </span>
                        <span className="text-2xs text-text-muted capitalize">
                          {source.sourceType}
                        </span>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => handleTest(source)}
                          disabled={testing === source.id}
                          className="p-1 rounded text-text-muted hover:text-accent-blue transition-colors"
                          title="Test connection"
                        >
                          {testing === source.id ? (
                            <Loader2 size={12} className="animate-spin" />
                          ) : (
                            <RefreshCw size={12} />
                          )}
                        </button>
                        <button
                          onClick={() => handleStartEdit(source)}
                          className="p-1 rounded text-text-muted hover:text-accent-blue transition-colors"
                          title="Edit source"
                        >
                          <Pencil size={12} />
                        </button>
                        <button
                          onClick={() => handleRemove(source.id)}
                          className="p-1 rounded text-text-muted hover:text-accent-red transition-colors"
                          title="Remove source"
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>

                    {/* Inline edit form */}
                    {editingId === source.id && (
                      <div className="space-y-2 pt-1">
                        {SOURCE_FIELDS[source.sourceType].map((field) => (
                          <input
                            key={field.key}
                            type={field.type || 'text'}
                            value={editConfig[field.key] || ''}
                            onChange={(e) =>
                              setEditConfig((c) => ({ ...c, [field.key]: e.target.value }))
                            }
                            placeholder={
                              field.type === 'password'
                                ? `${field.label} (leave blank to keep current)`
                                : field.label
                            }
                            className="w-full text-xs bg-surface-overlay border border-border-subtle rounded px-2 py-1.5 text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue"
                          />
                        ))}
                        {source.sourceType !== 'file' && (
                          <textarea
                            value={editQuery}
                            onChange={(e) => setEditQuery(e.target.value)}
                            placeholder="SQL query or tool spec..."
                            rows={2}
                            className="w-full text-xs bg-surface-overlay border border-border-subtle rounded px-2 py-1.5 text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue font-mono resize-none"
                          />
                        )}
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => handleSaveEdit(source.id)}
                            className="px-2 py-1 rounded bg-accent-blue text-white text-2xs font-medium hover:bg-accent-hover transition-colors"
                          >
                            Save
                          </button>
                          <button
                            onClick={() => setEditingId(null)}
                            className="px-2 py-1 rounded text-2xs text-text-muted hover:text-text-primary transition-colors"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Test result / schema */}
                    {testResult && (
                      <div className="text-2xs">
                        {testResult.ok ? (
                          <span className="flex items-center gap-1 text-accent-green">
                            <CheckCircle2 size={10} /> Connected
                            {displaySchema && ` · ${displaySchema.length} columns`}
                          </span>
                        ) : (
                          <span className="flex items-center gap-1 text-accent-red">
                            <XCircle size={10} /> {testResult.error}
                          </span>
                        )}
                      </div>
                    )}
                    {/* Show column count from schemaHint even before user clicks Test */}
                    {!testResult && displaySchema && (
                      <div className="text-2xs">
                        <span className="flex items-center gap-1 text-text-muted">
                          {displaySchema.length} columns cached
                        </span>
                      </div>
                    )}

                    {/* Schema preview */}
                    {displaySchema && displaySchema.length > 0 && (
                      <div className="space-y-1 mt-1">
                        <div className="flex flex-wrap gap-1">
                          {(expandedSchema[source.id]
                            ? displaySchema
                            : displaySchema.slice(0, 10)
                          ).map((col) => (
                            <span
                              key={col.name}
                              className="px-1.5 py-0.5 rounded bg-surface-overlay text-2xs text-text-muted"
                            >
                              {col.name}{' '}
                              <span className="text-accent-blue font-mono">{col.type}</span>
                            </span>
                          ))}
                        </div>
                        {displaySchema.length > 10 && (
                          <button
                            onClick={() =>
                              setExpandedSchema((prev) => ({
                                ...prev,
                                [source.id]: !prev[source.id],
                              }))
                            }
                            className="text-2xs text-accent-blue hover:text-accent-blue transition-colors"
                          >
                            {expandedSchema[source.id]
                              ? '▲ Show less'
                              : `▼ Show all ${displaySchema.length} columns`}
                          </button>
                        )}
                      </div>
                    )}

                    {/* Discover schema button — only if no schema at all */}
                    {!displaySchema && (
                      <button
                        onClick={() => handleDiscover(source)}
                        disabled={testing === source.id}
                        className="text-2xs text-accent-blue hover:text-accent-blue transition-colors"
                      >
                        Discover schema →
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
            {/* Previously used sources from other boards — shown below existing list */}
            {previousSources.length > 0 && (
              <div className="px-4 pt-4 pb-4 border-t border-border-subtle space-y-3">
                <div className="flex items-center gap-2">
                  <History size={12} className="text-text-muted" />
                  <p className="text-2xs font-medium uppercase tracking-wider text-text-muted">
                    Previously connected in other boards
                  </p>
                </div>
                <div className="space-y-2">
                  {previousSources.slice(0, 6).map(({ source, boardName }) => {
                    const srcDef = SOURCE_TYPES.find((s) => s.type === source.sourceType)
                    return (
                      <button
                        key={source.id}
                        className="w-full flex items-center gap-3 rounded-xl border border-border-subtle bg-surface-base px-3 py-2.5 text-left transition-all hover:border-accent-blue/40 hover:bg-surface-overlay group"
                        onClick={async () => {
                          await addSource({
                            boardId,
                            sourceType: source.sourceType,
                            alias: source.alias,
                            config: source.config,
                            copySecretsFrom: source.id,
                            query: source.query,
                            cacheMode: source.cacheMode,
                          })
                          await loadSources(boardId)
                        }}
                      >
                        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-surface-overlay group-hover:bg-accent-blue/10 transition-colors text-text-muted group-hover:text-accent-blue">
                          {srcDef?.icon ?? <Database size={13} />}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-medium text-text-primary">
                              {source.alias}
                            </span>
                            <span className="rounded-full bg-surface-overlay px-1.5 py-0.5 text-2xs text-text-muted capitalize">
                              {source.sourceType}
                            </span>
                          </div>
                          <p className="text-2xs text-text-muted truncate mt-0.5">
                            From <span className="text-text-secondary">{boardName}</span>
                          </p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
                          <Link2 size={11} className="text-accent-blue" />
                          <span className="text-2xs text-accent-blue font-medium">Reuse</span>
                        </div>
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
