import { clsx } from 'clsx'
import { useState } from 'react'
import {
  Plus,
  Search,
  Layers,
  Download,
  Upload,
  CheckCircle2,
  XCircle,
  X,
  SearchX,
  Workflow,
} from 'lucide-react'
import { AnimatePresence, motion } from 'framer-motion'

import { useWorkflowStore } from '../../store/workflowStore'
import { useSkillStore } from '../../store/skillStore'

export function WorkflowList(): JSX.Element {
  const {
    workflows,
    selectedWorkflowId,
    selectWorkflow,
    createWorkflow,
    exportWorkflow,
    importWorkflow,
  } = useWorkflowStore()
  const { skills } = useSkillStore()
  const [query, setQuery] = useState('')
  const [tagFilter, setTagFilter] = useState<string | null>(null)
  const [isCreating, setIsCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [isLoading, setIsLoading] = useState(false)
  const [hoveredId, setHoveredId] = useState<string | null>(null)
  const [importNotif, setImportNotif] = useState<{ ok: boolean; msg: string } | null>(null)

  const handleExport = async (id: string, name: string): Promise<void> => {
    const json = await exportWorkflow(id)
    if (!json) return
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${name.replace(/\s+/g, '_')}.workflow.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const showImportNotif = (ok: boolean, msg: string): void => {
    setImportNotif({ ok, msg })
    setTimeout(() => setImportNotif(null), ok ? 3000 : 6000)
  }

  const handleImport = async (): Promise<void> => {
    setImportNotif(null)
    const doImport = async (text: string): Promise<void> => {
      try {
        const wf = await importWorkflow(text)
        if (wf) {
          selectWorkflow(wf.id)
          showImportNotif(true, `"${wf.name}" imported successfully`)
        }
      } catch (e) {
        showImportNotif(false, e instanceof Error ? e.message : 'Import failed')
      }
    }
    // 3.9: Use Electron native dialog via IPC
    try {
      const result = await window.api.invoke(
        'workflows:open-file-dialog' as Parameters<typeof window.api.invoke>[0]
      )
      const text =
        result && 'data' in result ? (result.data as string | null | undefined) : undefined
      if (!text) return
      await doImport(text)
    } catch {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = '.json'
      input.onchange = async () => {
        const file = input.files?.[0]
        if (!file) return
        await doImport(await file.text())
      }
      input.click()
    }
  }

  const filtered = workflows.filter(
    (w) =>
      (!query ||
        w.name.toLowerCase().includes(query.toLowerCase()) ||
        w.description.toLowerCase().includes(query.toLowerCase())) &&
      (!tagFilter || w.tags?.includes(tagFilter))
  )

  const handleCreate = async (): Promise<void> => {
    if (!newName.trim() || isLoading) return
    setIsLoading(true)
    const wf = await createWorkflow({ name: newName.trim() })
    if (wf) selectWorkflow(wf.id)
    setNewName('')
    setIsCreating(false)
    setIsLoading(false)
  }

  return (
    <div className="flex flex-col h-full bg-surface-raised">
      {/* Header */}
      <div className="px-4 pt-5 pb-3 border-b border-border-subtle">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h2 className="text-sm font-semibold text-text-primary">Workflows</h2>
            <p className="text-xs text-text-muted mt-0.5">
              {workflows.length} workflow{workflows.length !== 1 ? 's' : ''}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              title="Import workflow from JSON"
              onClick={handleImport}
              className="p-1.5 rounded-lg text-text-muted hover:bg-surface-overlay hover:text-text-primary transition-colors"
            >
              <Upload size={13} />
            </button>
            <button
              title="New workflow"
              onClick={() => {
                setIsCreating(true)
                setNewName('')
              }}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-accent-blue text-white hover:bg-accent-hover transition-colors"
            >
              <Plus size={13} />
              New
            </button>
          </div>
        </div>

        {/* Search */}
        <div className="relative">
          <Search
            size={12}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search workflows…"
            className="w-full pl-7 pr-3 py-1.5 text-xs bg-surface-sunken border border-border-subtle rounded-lg focus:outline-none focus:ring-1 focus:ring-accent-blue text-text-primary placeholder:text-text-muted transition"
          />
        </div>
      </div>

      {/* Import notification banner */}
      {importNotif && (
        <div
          className={`px-3 py-2 text-xs flex items-center gap-2 border-b ${
            importNotif.ok
              ? 'bg-accent-green/10 text-accent-green border-accent-green/20'
              : 'bg-accent-red/10 text-accent-red border-accent-red/20'
          }`}
        >
          {importNotif.ok ? (
            <CheckCircle2 size={14} className="shrink-0" />
          ) : (
            <XCircle size={14} className="shrink-0" />
          )}
          <span className="flex-1">{importNotif.msg}</span>
          <button
            onClick={() => setImportNotif(null)}
            aria-label="Dismiss"
            className="opacity-60 hover:opacity-100"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* 2.14: Tag filter chips */}
      {(() => {
        const allTags = [...new Set(workflows.flatMap((w) => w.tags ?? []))]
        return allTags.length > 0 ? (
          <div className="flex gap-1 px-3 py-2 border-b border-border-subtle overflow-x-auto shrink-0 scrollbar-none">
            <button
              onClick={() => setTagFilter(null)}
              className={clsx(
                'shrink-0 text-2xs font-medium px-2 py-0.5 rounded-full border transition-all',
                tagFilter === null
                  ? 'bg-accent-blue text-white border-transparent'
                  : 'text-text-muted border-border-subtle hover:text-text-secondary hover:border-border-default bg-transparent'
              )}
            >
              All
            </button>
            {allTags.map((tag) => (
              <button
                key={tag}
                onClick={() => setTagFilter(tagFilter === tag ? null : tag)}
                className={clsx(
                  'shrink-0 text-2xs font-medium px-2 py-0.5 rounded-full border transition-all',
                  tagFilter === tag
                    ? 'bg-accent-blue text-white border-transparent'
                    : 'text-text-muted border-border-subtle hover:text-text-secondary hover:border-border-default bg-transparent'
                )}
              >
                {tag}
              </button>
            ))}
          </div>
        ) : null
      })()}
      <AnimatePresence>
        {isCreating && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="px-3 py-2.5 border-b border-border-subtle bg-surface-sunken overflow-hidden"
          >
            <p className="text-xs text-text-muted mb-1.5">Name your workflow</p>
            <input
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleCreate()
                if (e.key === 'Escape') setIsCreating(false)
              }}
              placeholder="e.g. Research Pipeline, Code Review Flow…"
              className="w-full px-2.5 py-1.5 text-xs bg-surface-raised border border-accent-blue/50 rounded-lg focus:outline-none focus:ring-1 focus:ring-accent-blue text-text-primary placeholder:text-text-muted"
            />
            <div className="flex gap-1.5 mt-2">
              <button
                onClick={handleCreate}
                disabled={!newName.trim() || isLoading}
                className="text-xs px-3 py-1 rounded-lg bg-accent-blue text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
              >
                {isLoading ? 'Creating…' : 'Create workflow'}
              </button>
              <button
                onClick={() => setIsCreating(false)}
                className="text-xs px-3 py-1 rounded-lg text-text-muted hover:bg-surface-overlay transition-colors"
              >
                Cancel
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* List */}
      <div className="flex-1 overflow-y-auto">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full px-4 py-8 text-center">
            {query ? (
              <>
                <SearchX size={28} className="mb-2 text-text-muted" />
                <p className="text-sm font-medium text-text-secondary">No workflows match</p>
                <button
                  onClick={() => setQuery('')}
                  className="mt-2 text-xs text-accent-blue hover:underline"
                >
                  Clear search
                </button>
              </>
            ) : (
              <>
                <Workflow size={32} className="mb-3 text-text-muted" />
                <p className="text-sm font-medium text-text-secondary">No workflows yet</p>
                <p className="text-xs text-text-muted mt-1 leading-relaxed max-w-[160px]">
                  Workflows chain multiple AI steps together for complex, multi-stage tasks.
                </p>
                <button
                  onClick={() => setIsCreating(true)}
                  className="mt-4 flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-accent-blue text-white hover:bg-accent-hover transition-colors"
                >
                  <Plus size={12} />
                  Create first workflow
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="py-1.5">
            {filtered.map((wf) => {
              const isSelected = selectedWorkflowId === wf.id
              return (
                <div
                  key={wf.id}
                  className="relative group"
                  onMouseEnter={() => setHoveredId(wf.id)}
                  onMouseLeave={() => setHoveredId(null)}
                >
                  <button
                    onClick={() => selectWorkflow(wf.id)}
                    className={clsx(
                      'w-full text-left px-3 py-3 transition-all',
                      isSelected ? 'bg-accent-blue/10' : 'hover:bg-surface-overlay'
                    )}
                  >
                    {/* Left accent */}
                    <div
                      className={clsx(
                        'absolute left-0 top-2 bottom-2 w-0.5 rounded-r bg-accent-blue transition-all',
                        isSelected ? 'opacity-100' : 'opacity-0'
                      )}
                    />
                    <div className="pl-1 pr-6">
                      <div className="flex items-start justify-between gap-2 mb-0.5">
                        <span className="text-xs font-semibold text-text-primary truncate">
                          {wf.name}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          {wf.isBuiltin && (
                            <span className="text-2xs font-medium px-1 py-0 rounded bg-surface-overlay text-text-muted border border-border-subtle leading-4">
                              BUILT-IN
                            </span>
                          )}
                          <span className="flex items-center gap-1 text-2xs text-text-muted bg-surface-overlay px-1.5 py-0.5 rounded-full">
                            <Layers size={9} />
                            {wf.steps.length}
                          </span>
                        </div>
                      </div>
                      {wf.description && (
                        <p className="text-2xs text-text-muted truncate">{wf.description}</p>
                      )}
                      {/* Step pipeline dots */}
                      {wf.steps.length > 0 && (
                        <div className="flex items-center gap-1 mt-1.5">
                          {wf.steps.slice(0, 6).map((_, i) => (
                            <div key={i} className="flex items-center gap-1">
                              <div className="w-1.5 h-1.5 rounded-full bg-accent-blue/50" />
                              {i < Math.min(wf.steps.length, 6) - 1 && (
                                <div className="w-2 h-px bg-border-default" />
                              )}
                            </div>
                          ))}
                          {wf.steps.length > 6 && (
                            <span className="text-2xs text-text-muted">+{wf.steps.length - 6}</span>
                          )}
                        </div>
                      )}
                      {/* Linked skill badge */}
                      {wf.skillId &&
                        (() => {
                          const sk = skills.find((s) => s.id === wf.skillId)
                          return sk ? (
                            <div className="inline-flex items-center gap-1 mt-1.5 text-2xs text-accent-purple bg-accent-purple/10 border border-accent-purple/20 rounded-full px-1.5 py-0">
                              <span>{sk.icon}</span>
                              <span className="truncate max-w-[120px]">{sk.name}</span>
                            </div>
                          ) : null
                        })()}
                      {/* 2.14: Tag chips */}
                      {wf.tags && wf.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-1">
                          {wf.tags.map((tag) => (
                            <span
                              key={tag}
                              className="text-2xs px-1.5 py-0 rounded-full bg-surface-overlay text-text-muted border border-border-subtle"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </button>
                  {/* Hover-reveal export button */}
                  {hoveredId === wf.id && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation()
                        handleExport(wf.id, wf.name)
                      }}
                      title="Export workflow"
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-md bg-surface-overlay hover:bg-surface-sunken text-text-muted hover:text-text-primary transition-colors"
                    >
                      <Download size={11} />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
