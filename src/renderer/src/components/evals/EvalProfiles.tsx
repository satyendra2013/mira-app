/**
 * EvalProfiles — manage evaluation profiles (named bundles of evals with thresholds).
 * Supports create, edit, delete and viewing which evals belong to each profile.
 */

import { useState, useId, useEffect } from 'react'
import { clsx } from 'clsx'
import {
  Plus,
  Pencil,
  Trash2,
  Check,
  X,
  Loader2,
  ShieldCheck,
  BookOpen,
  ChevronDown,
  ChevronRight,
} from 'lucide-react'
import { useEvalStore } from '../../store/evalStore'
import type { EvalDefinition, EvalProfile } from '../../../../shared/eval-types'

export function EvalProfiles() {
  const {
    profiles,
    defs,
    loadProfiles,
    loadDefs,
    createProfile,
    updateProfile,
    updateDef,
    deleteProfile,
    activeProfileIds,
    toggleActiveProfile,
  } = useEvalStore()
  const [editingId, setEditingId] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [loading, setLoading] = useState(profiles.length === 0)

  // Always reload profiles when this tab mounts so built-ins always appear
  useEffect(() => {
    setLoading(true)
    Promise.all([loadProfiles(), defs.length === 0 ? loadDefs() : Promise.resolve()]).finally(() =>
      setLoading(false)
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Toggle an eval's membership in a profile — keeps both sides in sync:
  //   profile.evals[]  +  evalDef.profileIds[]
  const handleToggleEval = async (profile: EvalProfile, evalId: string, checked: boolean) => {
    const newProfileEvals = checked
      ? [...profile.evals, { evalId, weight: 1 }]
      : profile.evals.filter((e) => e.evalId !== evalId)
    await updateProfile(profile.id, { evals: newProfileEvals })

    const def = defs.find((d) => d.id === evalId)
    if (def) {
      const newProfileIds = checked
        ? [...def.profileIds, profile.id]
        : def.profileIds.filter((pid) => pid !== profile.id)
      await updateDef(evalId, { profileIds: newProfileIds })
    }
  }

  const renderBody = () => {
    if (loading) {
      return (
        <div className="flex items-center justify-center h-32 gap-2 text-xs text-text-muted">
          <Loader2 size={14} className="animate-spin" />
          Loading profiles…
        </div>
      )
    }
    if (profiles.length === 0 && !creating) {
      return (
        <div className="flex flex-col items-center justify-center h-48 gap-3 text-text-muted">
          <ShieldCheck size={28} className="opacity-30" />
          <div className="text-sm font-medium">No profiles yet</div>
          <div className="text-xs text-center max-w-xs">
            Profiles group evals together so you can activate a whole suite at once.
          </div>
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-accent-blue hover:bg-accent-hover text-white text-xs font-medium transition-colors"
          >
            <Plus size={13} />
            New profile
          </button>
        </div>
      )
    }

    return (
      <div className="space-y-2">
        {creating && (
          <ProfileForm
            onSave={async (data) => {
              await createProfile(data)
              setCreating(false)
            }}
            onCancel={() => setCreating(false)}
          />
        )}
        {profiles.map((profile) =>
          editingId === profile.id ? (
            <ProfileForm
              key={profile.id}
              initialData={profile}
              onSave={async (data) => {
                await updateProfile(profile.id, data)
                setEditingId(null)
              }}
              onCancel={() => setEditingId(null)}
            />
          ) : (
            <ProfileCard
              key={profile.id}
              profile={profile}
              allDefs={defs}
              isActive={activeProfileIds.includes(profile.id)}
              evalCount={defs.filter((d) => d.profileIds.includes(profile.id)).length}
              onEdit={() => setEditingId(profile.id)}
              onDelete={() => {
                void deleteProfile(profile.id)
              }}
              onActivate={() => toggleActiveProfile(profile.id)}
              onToggleEval={(evalId, checked) => void handleToggleEval(profile, evalId, checked)}
            />
          )
        )}
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full bg-surface-base">
      {/* Header */}
      <div className="flex items-center gap-2 px-5 py-3 border-b border-border-subtle shrink-0">
        <ShieldCheck size={16} className="text-accent-blue" />
        <h2 className="text-sm font-semibold text-text-primary">Profiles</h2>
        <div className="ml-auto flex items-center gap-2">
          {!creating && (
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="flex items-center gap-1 px-2.5 py-1 rounded border border-border-default hover:bg-surface-overlay text-xs text-text-secondary transition-colors"
            >
              <Plus size={12} />
              New
            </button>
          )}
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto px-5 py-4">{renderBody()}</div>
    </div>
  )
}

// ─── Profile Card ─────────────────────────────────────────────────────────────

const TYPE_BADGE: Record<string, { label: string; cls: string }> = {
  rule: { label: 'Rule', cls: 'bg-accent-green/15 text-accent-green' },
  llm_judge: { label: 'LLM', cls: 'bg-accent-blue/15 text-accent-blue' },
  metric: { label: 'Metric', cls: 'bg-accent-orange/15 text-accent-orange' },
  similarity: { label: 'Sim', cls: 'bg-accent-purple/15 text-accent-purple' },
}

interface ProfileCardProps {
  profile: EvalProfile
  allDefs: EvalDefinition[]
  isActive: boolean
  evalCount: number
  onEdit: () => void
  onDelete: () => void
  onActivate: () => void
  onToggleEval: (evalId: string, checked: boolean) => void
}

function ProfileCard({
  profile,
  allDefs,
  isActive,
  evalCount,
  onEdit,
  onDelete,
  onActivate,
  onToggleEval,
}: Readonly<ProfileCardProps>) {
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [expanded, setExpanded] = useState(false)

  const assignedIds = new Set(profile.evals.map((e) => e.evalId))
  // Only non-archived defs
  const visibleDefs = allDefs.filter((d) => d.status !== 'archived')

  return (
    <div
      className={clsx(
        'rounded border bg-surface-raised transition-colors',
        isActive ? 'border-accent-blue/50' : 'border-border-subtle/50'
      )}
    >
      {/* Top row */}
      <div className="flex items-start gap-3 px-4 py-3">
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-text-primary truncate">{profile.name}</span>
            {profile.isBuiltin && (
              <span className="shrink-0 px-1.5 py-0.5 rounded text-2xs font-bold bg-accent-blue/15 text-accent-blue uppercase">
                Built-in
              </span>
            )}
            {isActive && (
              <span className="shrink-0 px-1.5 py-0.5 rounded text-2xs font-bold bg-accent-green/15 text-accent-green uppercase">
                Active
              </span>
            )}
          </div>
          {profile.description && (
            <p className="text-xs text-text-muted mt-0.5 line-clamp-2">{profile.description}</p>
          )}
        </div>
        {!profile.isBuiltin && (
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onEdit}
              className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors"
              title="Edit profile"
            >
              <Pencil size={12} />
            </button>
            {confirmDelete ? (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    onDelete()
                    setConfirmDelete(false)
                  }}
                  className="px-2 py-0.5 rounded text-2xs bg-accent-red/15 text-accent-red hover:bg-accent-red/25 transition-colors"
                >
                  Delete
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="p-1 rounded text-text-muted hover:text-text-primary transition-colors"
                >
                  <X size={12} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="p-1 rounded text-text-muted hover:text-accent-red hover:bg-accent-red/10 transition-colors"
                title="Delete profile"
              >
                <Trash2 size={12} />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Stats row */}
      <div className="flex items-center gap-4 px-4 pb-3">
        <div className="flex items-center gap-1 text-2xs text-text-muted">
          <BookOpen size={11} />
          <span>
            {evalCount} eval{evalCount === 1 ? '' : 's'}
          </span>
        </div>
        <div className="text-2xs text-text-muted">
          Pass ≥ {(profile.passThreshold * 100).toFixed(0)}%
        </div>
        <div className="text-2xs text-text-muted">
          Notify &lt; {(profile.notificationThreshold * 100).toFixed(0)}%
        </div>
        <button
          type="button"
          onClick={onActivate}
          className={clsx(
            'ml-auto flex items-center gap-1 px-2.5 py-1 rounded text-2xs font-medium transition-colors',
            isActive
              ? 'bg-accent-green/15 text-accent-green hover:bg-accent-green/25'
              : 'border border-border-default text-text-muted hover:text-text-primary hover:bg-surface-overlay'
          )}
        >
          {isActive && <Check size={11} />}
          {isActive ? 'Active' : 'Set active'}
        </button>
      </div>

      {/* Eval assignment section */}
      <div className="border-t border-border-subtle/50">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="w-full flex items-center gap-2 px-4 py-2 text-2xs text-text-muted hover:text-text-secondary hover:bg-surface-overlay/50 transition-colors"
        >
          {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          {expanded ? 'Hide evals' : 'Manage evals'}
          {evalCount > 0 && (
            <span className="ml-auto px-1.5 py-0.5 rounded bg-accent-blue/15 text-accent-blue text-2xs font-bold">
              {evalCount} assigned
            </span>
          )}
        </button>

        {expanded && (
          <div className="px-4 pb-3 space-y-1">
            {visibleDefs.length === 0 ? (
              <p className="text-2xs text-text-muted py-2">
                No evals yet. Create one in the Editor tab first.
              </p>
            ) : (
              visibleDefs.map((def) => {
                const isAssigned = assignedIds.has(def.id)
                const badge = TYPE_BADGE[def.type] ?? {
                  label: def.type,
                  cls: 'bg-border-subtle text-text-muted',
                }
                return (
                  <label
                    key={def.id}
                    className="flex items-center gap-2.5 px-2 py-1.5 rounded cursor-pointer hover:bg-surface-overlay/60 transition-colors group"
                  >
                    <input
                      type="checkbox"
                      checked={isAssigned}
                      onChange={(e) => onToggleEval(def.id, e.target.checked)}
                      className="w-3.5 h-3.5 accent-mira-500 cursor-pointer"
                    />
                    <span className="flex-1 text-2xs text-text-primary truncate">{def.name}</span>
                    <span
                      className={clsx(
                        'shrink-0 px-1.5 py-0.5 rounded text-2xs font-bold',
                        badge.cls
                      )}
                    >
                      {badge.label}
                    </span>
                    <span
                      className={clsx(
                        'shrink-0 text-2xs font-medium',
                        def.status === 'active' ? 'text-accent-green' : 'text-text-muted'
                      )}
                    >
                      {def.status}
                    </span>
                  </label>
                )
              })
            )}
          </div>
        )}
      </div>
    </div>
  )
}

// ─── Profile Form ─────────────────────────────────────────────────────────────

type ProfileFormData = Omit<EvalProfile, 'id' | 'createdAt'>

interface ProfileFormProps {
  initialData?: EvalProfile
  onSave: (data: ProfileFormData) => Promise<void>
  onCancel: () => void
}

function ProfileForm({ initialData, onSave, onCancel }: Readonly<ProfileFormProps>) {
  const uid = useId()
  const nameId = `${uid}-name`
  const descId = `${uid}-desc`
  const passId = `${uid}-pass`
  const notifyId = `${uid}-notify`

  const [name, setName] = useState(initialData?.name ?? '')
  const [description, setDescription] = useState(initialData?.description ?? '')
  const [passThreshold, setPassThreshold] = useState(initialData?.passThreshold ?? 0.8)
  const [notificationThreshold, setNotificationThreshold] = useState(
    initialData?.notificationThreshold ?? 0.6
  )
  const [saving, setSaving] = useState(false)

  const handleSave = async () => {
    if (!name.trim()) return
    setSaving(true)
    await onSave({
      name: name.trim(),
      description: description.trim() || undefined,
      evals: initialData?.evals ?? [],
      passThreshold,
      notificationThreshold,
      isBuiltin: false,
      updatedAt: new Date().toISOString(),
    })
    setSaving(false)
  }

  return (
    <div className="rounded border border-accent-blue/40 bg-surface-raised p-4 space-y-3">
      <div className="text-xs font-semibold text-text-primary">
        {initialData ? 'Edit profile' : 'New profile'}
      </div>
      <div className="space-y-2.5">
        <div>
          <label htmlFor={nameId} className="block text-2xs text-text-muted mb-1">
            Name *
          </label>
          <input
            id={nameId}
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Production quality"
            className="w-full px-2.5 py-1.5 rounded border border-border-default bg-surface-base text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue"
          />
        </div>
        <div>
          <label htmlFor={descId} className="block text-2xs text-text-muted mb-1">
            Description
          </label>
          <input
            id={descId}
            type="text"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Optional description…"
            className="w-full px-2.5 py-1.5 rounded border border-border-default bg-surface-base text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue"
          />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor={passId} className="block text-2xs text-text-muted mb-1">
              Pass threshold (0–1)
            </label>
            <input
              id={passId}
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={passThreshold}
              onChange={(e) => setPassThreshold(Number.parseFloat(e.target.value))}
              className="w-full px-2.5 py-1.5 rounded border border-border-default bg-surface-base text-xs text-text-primary focus:outline-none focus:border-accent-blue"
            />
          </div>
          <div>
            <label htmlFor={notifyId} className="block text-2xs text-text-muted mb-1">
              Notify threshold (0–1)
            </label>
            <input
              id={notifyId}
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={notificationThreshold}
              onChange={(e) => setNotificationThreshold(Number.parseFloat(e.target.value))}
              className="w-full px-2.5 py-1.5 rounded border border-border-default bg-surface-base text-xs text-text-primary focus:outline-none focus:border-accent-blue"
            />
          </div>
        </div>
      </div>
      <div className="flex items-center gap-2 pt-1">
        <button
          type="button"
          disabled={saving || !name.trim()}
          onClick={() => {
            void handleSave()
          }}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-accent-blue hover:bg-accent-hover disabled:opacity-50 text-white text-xs font-medium transition-colors"
        >
          {saving && <Loader2 size={11} className="animate-spin" />}
          {saving ? (
            'Saving…'
          ) : (
            <>
              <Check size={11} /> Save
            </>
          )}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="flex items-center gap-1 px-3 py-1.5 rounded border border-border-default hover:bg-surface-overlay text-xs text-text-secondary transition-colors"
        >
          <X size={11} />
          Cancel
        </button>
      </div>
    </div>
  )
}
