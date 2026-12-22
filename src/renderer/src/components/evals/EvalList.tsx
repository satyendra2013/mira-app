/**
 * EvalList — left panel showing all eval definitions with CRUD actions.
 */

import { useState } from 'react'
import { Plus, Archive, Pencil, CheckCircle2, Circle, AlertTriangle } from 'lucide-react'
import { clsx } from 'clsx'
import { useEvalStore } from '../../store/evalStore'
import type { EvalDefinition } from '../../../../shared/eval-types'

const TYPE_BADGE: Record<string, { label: string; cls: string }> = {
  rule: { label: 'Rule', cls: 'bg-accent-blue/15 text-accent-blue' },
  llm_judge: { label: 'LLM', cls: 'bg-accent-purple/15 text-accent-purple' },
  metric: { label: 'Metric', cls: 'bg-accent-orange/15 text-accent-orange' },
  similarity: { label: 'Sim', cls: 'bg-accent-green/15 text-accent-green' },
}

interface EvalListProps {
  onNew: () => void
  onEdit: (id: string) => void
}

export function EvalList({ onNew, onEdit }: Readonly<EvalListProps>) {
  const { defs, selectedDefId, selectDef, archiveDef, isLoadingDefs } = useEvalStore()
  const [filter, setFilter] = useState<'all' | 'active' | 'draft'>('all')
  const [search, setSearch] = useState('')

  const filtered = defs.filter((d) => {
    if (filter === 'active' && d.status !== 'active') return false
    if (filter === 'draft' && d.status !== 'draft') return false
    if (search && !d.name.toLowerCase().includes(search.toLowerCase())) return false
    return true
  })

  const renderBody = () => {
    if (isLoadingDefs)
      return (
        <div className="flex items-center justify-center h-20 text-xs text-text-muted">
          Loading…
        </div>
      )
    if (filtered.length === 0)
      return (
        <div className="flex flex-col items-center justify-center gap-2 h-32 text-xs text-text-muted">
          <Circle size={24} className="opacity-30" />
          <span>No evals yet</span>
          <button
            type="button"
            onClick={onNew}
            className="text-accent-blue  hover:text-accent-blue  transition-colors"
          >
            Create your first eval
          </button>
        </div>
      )
    return filtered.map((def) => (
      <EvalListItem
        key={def.id}
        def={def}
        isSelected={selectedDefId === def.id}
        onClick={() => selectDef(def.id)}
        onEdit={() => onEdit(def.id)}
        onArchive={() => void archiveDef(def.id)}
      />
    ))
  }

  return (
    <div className="flex flex-col h-full w-64 shrink-0 border-r border-border-subtle bg-surface-raised">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-border-subtle">
        <h2 className="text-xs font-semibold text-text-secondary uppercase tracking-wide">Evals</h2>
        <button
          type="button"
          onClick={onNew}
          title="New Eval"
          className="flex items-center gap-1 px-2 py-1 bg-accent-blue text-white rounded text-xs font-medium hover:bg-accent-hover transition-colors"
        >
          <Plus size={12} />
          New
        </button>
      </div>

      {/* Search */}
      <div className="px-3 py-2 border-b border-border-subtle">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search evals…"
          className="w-full bg-surface-base border border-border-default rounded px-2.5 py-1 text-xs text-text-primary placeholder-text-muted focus:outline-none focus:border-accent-blue"
        />
      </div>

      {/* Status filter */}
      <div className="flex px-3 py-1.5 gap-1 border-b border-border-subtle">
        {(['all', 'active', 'draft'] as const).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => setFilter(f)}
            className={clsx(
              'px-2 py-0.5 rounded text-2xs font-medium capitalize transition-colors',
              filter === f
                ? 'bg-accent-blue/20 text-accent-blue'
                : 'text-text-muted hover:text-text-secondary'
            )}
          >
            {f}
          </button>
        ))}
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto">{renderBody()}</div>

      {/* Footer stats */}
      <div className="px-3 py-2 border-t border-border-subtle text-2xs text-text-muted">
        {defs.filter((d) => d.status === 'active').length} active · {defs.length} total
      </div>
    </div>
  )
}

// ─── List item ───────────────────────────────────────────────────────────────

interface EvalListItemProps {
  def: EvalDefinition
  isSelected: boolean
  onClick: () => void
  onEdit: () => void
  onArchive: () => void
}

function StatusIcon({ def }: Readonly<{ def: EvalDefinition }>) {
  if (def.status === 'active') return <CheckCircle2 size={12} className="text-accent-green" />
  if (def.priority === 'critical') return <AlertTriangle size={12} className="text-accent-orange" />
  return <Circle size={12} className="text-text-muted" />
}

function EvalListItem({
  def,
  isSelected,
  onClick,
  onEdit,
  onArchive,
}: Readonly<EvalListItemProps>) {
  const badge = TYPE_BADGE[def.type] ?? {
    label: def.type,
    cls: 'bg-border-default text-text-muted',
  }

  // Outer div is a non-interactive container; main click area is a <button>,
  // and hover action buttons are its siblings — this avoids button-in-button nesting.
  return (
    <div
      className={clsx(
        'group relative flex items-stretch border-b border-border-subtle/50 transition-colors',
        isSelected ? 'bg-accent-blue/10 border-l-2 border-l-mira-500' : 'hover:bg-surface-overlay'
      )}
    >
      {/* Main click target — fills all available width except action buttons */}
      <button
        type="button"
        onClick={onClick}
        className="flex flex-1 items-start gap-2 px-3 py-2 text-left min-w-0"
      >
        {/* Status dot */}
        <div className="mt-0.5 shrink-0">
          <StatusIcon def={def} />
        </div>

        {/* Content */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-medium text-text-primary truncate">{def.name}</span>
            <span className={clsx('shrink-0 px-1 py-0 rounded text-2xs font-medium', badge.cls)}>
              {badge.label}
            </span>
            {def.priority === 'critical' && (
              <span className="shrink-0 px-1 py-0 rounded text-2xs font-medium bg-accent-red/15 text-accent-red">
                !
              </span>
            )}
          </div>
          {def.description && (
            <div className="text-2xs text-text-muted truncate mt-0.5">{def.description}</div>
          )}
        </div>
      </button>

      {/* Hover actions — sibling of the main button, not nested inside */}
      <div className="shrink-0 flex items-center gap-0.5 pr-2 opacity-0 group-hover:opacity-100 transition-opacity">
        <button
          type="button"
          onClick={onEdit}
          title="Edit"
          className="p-1 rounded hover:bg-surface-overlay text-text-muted hover:text-text-primary transition-colors"
        >
          <Pencil size={11} />
        </button>
        <button
          type="button"
          onClick={onArchive}
          title="Archive"
          className="p-1 rounded hover:bg-surface-overlay text-text-muted hover:text-accent-red transition-colors"
        >
          <Archive size={11} />
        </button>
      </div>
    </div>
  )
}
