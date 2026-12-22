import { clsx } from 'clsx'
import { useState } from 'react'
import {
  Plus,
  Upload,
  Download,
  Search,
  Copy,
  Wand2,
  CheckCircle2,
  XCircle,
  X,
  SearchX,
} from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'

import { useSkillStore } from '../../store/skillStore'
import { SKILL_CATEGORY_META, type SkillCategory } from '../../../../shared/skill-types'

const ALL_CATEGORIES: SkillCategory[] = [
  'Research',
  'Coding',
  'Domain Expert',
  'Creative',
  'Deterministic',
  'Custom',
]

/** 2.11: Human-readable "X ago" string from an ISO 8601 date */
function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime()
  const min = Math.floor(ms / 60000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min}m ago`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr}h ago`
  const day = Math.floor(hr / 24)
  return `${day}d ago`
}

export function SkillList(): JSX.Element {
  const { skills, selectedSkillId, selectSkill, createSkill, importSkill, duplicateSkill } =
    useSkillStore()
  const [query, setQuery] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<SkillCategory | 'All'>('All')
  const [isCreating, setIsCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [isCreatingLoading, setIsCreatingLoading] = useState(false)
  const [importNotif, setImportNotif] = useState<{ ok: boolean; msg: string } | null>(null)

  const filtered = skills.filter((s) => {
    const matchesQuery =
      !query ||
      s.name.toLowerCase().includes(query.toLowerCase()) ||
      s.description.toLowerCase().includes(query.toLowerCase())
    const matchesCategory = categoryFilter === 'All' || s.category === categoryFilter
    return matchesQuery && matchesCategory
  })

  const handleCreate = async (): Promise<void> => {
    if (!newName.trim() || isCreatingLoading) return
    setIsCreatingLoading(true)
    const skill = await createSkill({ name: newName.trim() })
    if (skill) selectSkill(skill.id)
    setNewName('')
    setIsCreating(false)
    setIsCreatingLoading(false)
  }

  const showImportNotif = (ok: boolean, msg: string): void => {
    setImportNotif({ ok, msg })
    setTimeout(() => setImportNotif(null), ok ? 3000 : 6000)
  }

  const handleImport = async (): Promise<void> => {
    setImportNotif(null)
    const doImport = async (text: string): Promise<void> => {
      try {
        const imported = await importSkill(text)
        if (imported) {
          selectSkill(imported.id)
          showImportNotif(true, `"${imported.name}" imported successfully`)
        }
      } catch (e) {
        showImportNotif(false, e instanceof Error ? e.message : 'Import failed')
      }
    }
    // 3.9: Use Electron native dialog via IPC
    try {
      const result = await window.api.invoke(
        'skills:open-file-dialog' as Parameters<typeof window.api.invoke>[0]
      )
      const text =
        result && 'data' in result ? (result.data as string | null | undefined) : undefined
      if (!text) return
      await doImport(text)
    } catch {
      // Fallback to file input if IPC not available (e.g. browser dev mode)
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

  return (
    <div className="flex flex-col h-full bg-surface-raised">
      {/* Header */}
      <div className="px-4 pt-5 pb-3 border-b border-border-subtle">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h2 className="text-sm font-semibold text-text-primary">Skills</h2>
            <p className="text-xs text-text-muted mt-0.5">
              {skills.length} skill{skills.length !== 1 ? 's' : ''}
            </p>
          </div>
          <div className="flex items-center gap-1">
            <button
              title="Import skill from JSON"
              onClick={handleImport}
              className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-text-secondary hover:bg-surface-overlay transition-colors"
            >
              <Upload size={13} />
            </button>
            <button
              title="New skill"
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
            placeholder="Search skills…"
            className="w-full pl-7 pr-3 py-1.5 text-xs bg-surface-sunken border border-border-subtle rounded-lg focus:outline-none focus:ring-1 focus:ring-accent-blue text-text-primary placeholder:text-text-muted transition"
          />
        </div>
      </div>

      {/* Import notification banner */}
      {importNotif && (
        <div
          className={`px-3 py-2 text-xs flex items-center gap-2 border-b ${
            importNotif.ok
              ? 'bg-accent-green/10 text-accent-green  border-accent-green/20'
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

      {/* Category filter */}
      <div className="flex gap-1 px-3 py-2 border-b border-border-subtle overflow-x-auto shrink-0 scrollbar-none">
        {(['All', ...ALL_CATEGORIES] as const).map((cat) => {
          const isActive = categoryFilter === cat
          const meta = cat !== 'All' ? SKILL_CATEGORY_META[cat as SkillCategory] : null
          return (
            <button
              key={cat}
              onClick={() => setCategoryFilter(cat as SkillCategory | 'All')}
              className={clsx(
                'shrink-0 text-2xs font-medium px-2 py-0.5 rounded-full border transition-all',
                isActive
                  ? 'text-white border-transparent'
                  : 'text-text-muted border-border-subtle hover:text-text-secondary hover:border-border-default bg-transparent'
              )}
              style={isActive ? { backgroundColor: meta?.color ?? '#0c90f5' } : undefined}
            >
              {cat}
            </button>
          )
        })}
      </div>

      {/* Inline create form */}
      <AnimatePresence>
        {isCreating && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            className="px-3 py-2.5 border-b border-border-subtle bg-surface-sunken overflow-hidden"
          >
            <p className="text-xs text-text-muted mb-1.5">Give your skill a name to start</p>
            <input
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleCreate()
                if (e.key === 'Escape') setIsCreating(false)
              }}
              placeholder="e.g. Research Assistant, Code Reviewer…"
              className="w-full px-2.5 py-1.5 text-xs bg-surface-raised border border-accent-blue/50 rounded-lg focus:outline-none focus:ring-1 focus:ring-accent-blue text-text-primary placeholder:text-text-muted"
            />
            <div className="flex gap-1.5 mt-2">
              <button
                onClick={handleCreate}
                disabled={!newName.trim() || isCreatingLoading}
                className="flex items-center gap-1 text-xs px-3 py-1 rounded-lg bg-accent-blue text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
              >
                {isCreatingLoading ? 'Creating…' : 'Create skill'}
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

      {/* Skill list */}
      <div className="flex-1 overflow-y-auto">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full px-4 py-8 text-center">
            {query || categoryFilter !== 'All' ? (
              <>
                <SearchX size={28} className="mb-2 text-text-muted" />
                <p className="text-sm font-medium text-text-secondary">No skills match</p>
                <p className="text-xs text-text-muted mt-1">Try adjusting your search or filter</p>
                <button
                  onClick={() => {
                    setQuery('')
                    setCategoryFilter('All')
                  }}
                  className="mt-3 text-xs text-accent-blue hover:underline"
                >
                  Clear filters
                </button>
              </>
            ) : (
              <>
                <div className="w-12 h-12 rounded-2xl bg-accent-blue/10 flex items-center justify-center mb-3">
                  <Wand2 size={24} className="text-accent-blue" />
                </div>
                <p className="text-sm font-medium text-text-secondary">No skills yet</p>
                <p className="text-xs text-text-muted mt-1 leading-relaxed max-w-[160px]">
                  Skills configure the AI&apos;s personality, expertise, and behavior for specific
                  tasks.
                </p>
                <button
                  onClick={() => setIsCreating(true)}
                  className="mt-4 flex items-center gap-1.5 text-xs px-3 py-1.5 rounded-lg bg-accent-blue text-white hover:bg-accent-hover transition-colors"
                >
                  <Plus size={12} />
                  Create first skill
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="py-1.5">
            {filtered.map((skill) => {
              const meta = SKILL_CATEGORY_META[skill.category]
              const isSelected = selectedSkillId === skill.id
              return (
                <div
                  key={skill.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => selectSkill(skill.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') selectSkill(skill.id)
                  }}
                  className={clsx(
                    'w-full text-left px-3 py-2.5 transition-all relative group cursor-pointer',
                    isSelected ? 'bg-accent-blue/10' : 'hover:bg-surface-overlay'
                  )}
                >
                  {/* Left accent bar */}
                  <div
                    className={clsx(
                      'absolute left-0 top-2 bottom-2 w-0.5 rounded-r transition-all',
                      isSelected ? 'opacity-100' : 'opacity-0'
                    )}
                    style={{ backgroundColor: meta?.color }}
                  />

                  {/* Hover actions — absolutely positioned so they never consume layout space */}
                  <div className="absolute right-2 top-2 flex gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity z-10">
                    <button
                      title="Export"
                      onClick={async (e) => {
                        e.stopPropagation()
                        const json = await useSkillStore.getState().exportSkill(skill.id)
                        if (json) {
                          const blob = new Blob([json], { type: 'application/json' })
                          const url = URL.createObjectURL(blob)
                          const a = document.createElement('a')
                          a.href = url
                          a.download = `${skill.name.replaceAll(' ', '-').toLowerCase()}.skill.json`
                          a.click()
                          URL.revokeObjectURL(url)
                        }
                      }}
                      className="w-6 h-6 flex items-center justify-center rounded-md text-text-muted hover:text-text-secondary hover:bg-surface-overlay transition-all"
                    >
                      <Download size={11} />
                    </button>
                    <button
                      title="Duplicate skill"
                      onClick={async (e) => {
                        e.stopPropagation()
                        await duplicateSkill(skill.id)
                      }}
                      className="w-6 h-6 flex items-center justify-center rounded-md text-text-muted hover:text-text-secondary hover:bg-surface-overlay transition-all"
                    >
                      <Copy size={11} />
                    </button>
                  </div>

                  <div className="flex items-start gap-2 pl-1">
                    {/* Icon */}
                    <div
                      className="w-7 h-7 rounded-lg flex items-center justify-center text-base shrink-0 mt-0.5"
                      style={{ backgroundColor: `${meta?.color}22` }}
                    >
                      {skill.icon}
                    </div>
                    <div className="flex-1 min-w-0">
                      {/* Row 1: name + version + built-in */}
                      <div className="flex items-center gap-1 mb-0.5 pr-14">
                        <span className="text-xs font-semibold text-text-primary truncate flex-1 min-w-0">
                          {skill.name}
                        </span>
                        <span className="text-2xs text-text-muted shrink-0">
                          v{skill.currentVersion}
                        </span>
                        {skill.isBuiltin && (
                          <span className="text-2xs font-medium px-1 py-0 rounded bg-surface-overlay text-text-muted shrink-0 border border-border-subtle leading-4">
                            BUILT-IN
                          </span>
                        )}
                      </div>
                      {/* Row 2: category pill */}
                      <div className="flex items-center gap-1.5 mb-0.5">
                        <span
                          className="text-2xs font-medium px-1.5 rounded-full whitespace-nowrap leading-[1.6]"
                          style={{
                            backgroundColor: `${meta?.color}20`,
                            color: meta?.color,
                          }}
                        >
                          {skill.category}
                        </span>
                      </div>
                      {skill.description && (
                        <p className="text-2xs text-text-muted truncate">{skill.description}</p>
                      )}
                      {skill.lastUsedAt && (
                        <p className="text-2xs text-text-muted opacity-60 mt-0.5">
                          Used {timeAgo(skill.lastUsedAt)}
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
