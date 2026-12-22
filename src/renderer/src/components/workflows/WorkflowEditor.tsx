import { useState, useEffect, useRef } from 'react'
import {
  Plus,
  Trash2,
  Save,
  ArrowDown,
  History,
  ToggleLeft,
  ToggleRight,
  Copy,
  Download,
  Upload,
  ShieldCheck,
  Check,
  MessageSquare,
  Zap,
  AlertTriangle,
} from 'lucide-react'
import { clsx } from 'clsx'

import { useWorkflowStore } from '../../store/workflowStore'
import { useSkillStore } from '../../store/skillStore'
import { WorkflowStepCard } from './WorkflowStepCard'
import { confirmDialog } from '../../lib/confirm'
import type { WorkflowStep, WorkflowTrigger } from '../../../../shared/skill-types'

interface WorkflowEditorProps {
  workflowId: string
  onShowVersions: () => void
  onStartChat?: (workflowId: string) => void
}

export function WorkflowEditor({
  workflowId,
  onShowVersions,
  onStartChat,
}: WorkflowEditorProps): JSX.Element {
  const {
    workflows,
    updateWorkflow,
    deleteWorkflow,
    addStep,
    updateStep,
    deleteStep,
    reorderSteps,
    exportWorkflow,
    importWorkflow,
    duplicateWorkflow,
  } = useWorkflowStore()
  const { skills } = useSkillStore()
  const workflow = workflows.find((w) => w.id === workflowId)

  const [name, setName] = useState(workflow?.name ?? '')
  const [description, setDescription] = useState(workflow?.description ?? '')
  const [isEnabled, setIsEnabled] = useState(workflow?.isEnabled ?? true)
  const [trigger, setTrigger] = useState<WorkflowTrigger>(workflow?.trigger ?? 'manual')
  const [skillId, setSkillId] = useState<string | null>(workflow?.skillId ?? null)
  // 2.14: Tags
  const [tags, setTags] = useState<string[]>(workflow?.tags ?? [])
  const [tagInput, setTagInput] = useState('')
  const [isSaving, setIsSaving] = useState(false)
  const [isSavingStep, setIsSavingStep] = useState(false)
  // True while any step's prompt is locally edited but the debounce hasn't fired yet
  const [stepContentDirty, setStepContentDirty] = useState(false)
  const stepSavePendingRef = useRef(0)
  const [expandedStep, setExpandedStep] = useState<string | null>(null)
  const [dragFromIndex, setDragFromIndex] = useState<number | null>(null)
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null)
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const ownSaveRef = useRef(false)

  // Derive isDirty by comparing current form values to the saved workflow.
  // This is immune to React batching races that plagued the old isDirty state approach.
  const isDirty = workflow
    ? name !== workflow.name ||
      description !== workflow.description ||
      isEnabled !== workflow.isEnabled ||
      trigger !== workflow.trigger ||
      skillId !== (workflow.skillId ?? null) ||
      JSON.stringify(tags) !== JSON.stringify(workflow.tags ?? [])
    : false

  // Sync form fields from store when switching to a different workflow or when
  // a version is restored externally. Skip when WE triggered the save.
  useEffect(() => {
    if (!workflow) return
    if (ownSaveRef.current) {
      ownSaveRef.current = false
      return
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setName(workflow.name)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDescription(workflow.description)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIsEnabled(workflow.isEnabled)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTrigger(workflow.trigger)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSkillId(workflow.skillId ?? null)
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setTags(workflow.tags ?? [])
  }, [workflowId, workflow?.updatedAt]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleSave = async (forceVersion = false): Promise<void> => {
    if (!isDirty && !forceVersion) return
    ownSaveRef.current = true
    setIsSaving(true)
    await updateWorkflow(
      workflowId,
      { name, description, isEnabled, trigger, skillId, tags },
      { forceVersion }
    )
    setIsSaving(false)
  }

  // Auto-save 2 s after the last field change.
  // Runs directly on field values — no dependency on isDirty state.
  useEffect(() => {
    if (!workflow) return
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current)
    saveTimeoutRef.current = setTimeout(() => {
      void handleSave(false)
    }, 2000)
    return () => {
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current)
    }
  }, [name, description, isEnabled, trigger, skillId, tags]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleDelete = async (): Promise<void> => {
    if (!(await confirmDialog(`Delete workflow "${workflow?.name}"?`, 'This cannot be undone.')))
      return
    await deleteWorkflow(workflowId)
  }

  const handleExport = async (): Promise<void> => {
    const json = await exportWorkflow(workflowId)
    if (json) {
      const blob = new Blob([json], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${(workflow?.name ?? 'workflow').replaceAll(' ', '-').toLowerCase()}.workflow.json`
      a.click()
      URL.revokeObjectURL(url)
    }
  }

  const handleImportFile = async (): Promise<void> => {
    // 3.9: Use Electron native dialog via IPC
    try {
      const result = await window.api.invoke(
        'workflows:open-file-dialog' as Parameters<typeof window.api.invoke>[0]
      )
      const text =
        result && 'data' in result ? (result.data as string | null | undefined) : undefined
      if (text) await importWorkflow(text)
    } catch {
      const input = document.createElement('input')
      input.type = 'file'
      input.accept = '.json'
      input.onchange = async () => {
        const file = input.files?.[0]
        if (!file) return
        const txt = await file.text()
        await importWorkflow(txt)
      }
      input.click()
    }
  }

  const handleAddStep = async (): Promise<void> => {
    const step = await addStep(workflowId, {
      name: `Step ${(workflow?.steps.length ?? 0) + 1}`,
      promptTemplate: '{{input}}',
    })
    if (step) setExpandedStep(step.id)
  }

  const handleUpdateStep = async (
    stepId: string,
    updates: Partial<WorkflowStep>
  ): Promise<void> => {
    stepSavePendingRef.current++
    if (stepSavePendingRef.current === 1) setIsSavingStep(true)
    await updateStep(workflowId, stepId, updates)
    stepSavePendingRef.current--
    if (stepSavePendingRef.current === 0) setIsSavingStep(false)
  }

  const handleDeleteStep = async (stepId: string): Promise<void> => {
    if (!(await confirmDialog('Delete this step?', 'This cannot be undone.'))) return
    await deleteStep(workflowId, stepId)
    if (expandedStep === stepId) setExpandedStep(null)
  }

  const handleDrop = async (): Promise<void> => {
    if (dragFromIndex === null || dragOverIndex === null || dragFromIndex === dragOverIndex) {
      setDragFromIndex(null)
      setDragOverIndex(null)
      return
    }
    const steps = [...(workflow?.steps ?? [])].sort((a, b) => a.stepOrder - b.stepOrder)
    const [moved] = steps.splice(dragFromIndex, 1)
    steps.splice(dragOverIndex, 0, moved)
    await reorderSteps(
      workflowId,
      steps.map((s) => s.id)
    )
    setDragFromIndex(null)
    setDragOverIndex(null)
  }

  if (!workflow)
    return (
      <div className="flex-1 flex items-center justify-center text-text-muted text-sm">
        Workflow not found
      </div>
    )

  const sortedSteps = [...workflow.steps].sort((a, b) => a.stepOrder - b.stepOrder)

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-border-subtle bg-surface-raised shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {/* isEnabled toggle */}
          <button
            onClick={() => {
              setIsEnabled((v) => !v)
            }}
            title={isEnabled ? 'Disable workflow' : 'Enable workflow'}
            className={clsx(
              'shrink-0 transition-colors',
              isEnabled ? 'text-accent-blue' : 'text-text-muted hover:text-text-secondary'
            )}
          >
            {isEnabled ? <ToggleRight size={20} /> : <ToggleLeft size={20} />}
          </button>
          <span className="text-sm font-medium text-text-primary truncate max-w-[200px]">
            {name || 'Untitled workflow'}
          </span>
          <span className="text-2xs px-2 py-0.5 rounded-full bg-surface-overlay text-text-muted shrink-0">
            {sortedSteps.length} step{sortedSteps.length !== 1 ? 's' : ''}
          </span>
          {!isEnabled && (
            <span className="text-2xs px-1.5 py-0.5 rounded-full bg-surface-overlay text-text-muted border border-border-subtle shrink-0">
              DISABLED
            </span>
          )}
          {workflow.isBuiltin && (
            <span className="text-2xs font-medium px-1.5 py-0.5 rounded-full bg-surface-overlay text-text-muted border border-border-subtle shrink-0">
              BUILT-IN
            </span>
          )}
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <span
            className={clsx(
              'inline-flex items-center gap-1 text-xs mr-1 transition-all',
              isSaving || isSavingStep
                ? 'text-accent-orange'
                : isDirty || stepContentDirty
                  ? 'text-text-muted'
                  : 'text-accent-green opacity-60'
            )}
          >
            {isSaving || isSavingStep ? (
              'Saving…'
            ) : isDirty || stepContentDirty ? (
              'Unsaved'
            ) : (
              <>
                <Check size={12} />
                Saved
              </>
            )}
          </span>
          {onStartChat && (
            <button
              title="Test in chat"
              onClick={() => onStartChat(workflowId)}
              className="flex items-center gap-1 text-2xs px-2 py-1 rounded-lg text-text-muted hover:text-accent-green hover:bg-accent-green/10 border border-transparent hover:border-accent-green/20 transition-all shrink-0"
            >
              <MessageSquare size={12} />
              Test in chat
            </button>
          )}
          <button
            title="Export workflow"
            onClick={handleExport}
            className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-text-secondary hover:bg-surface-overlay transition-colors"
          >
            <Download size={13} />
          </button>
          <button
            title="Import workflow from JSON"
            onClick={handleImportFile}
            className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-text-secondary hover:bg-surface-overlay transition-colors"
          >
            <Upload size={13} />
          </button>
          <button
            title="Duplicate workflow"
            onClick={() => duplicateWorkflow(workflowId)}
            className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-text-secondary hover:bg-surface-overlay transition-colors"
          >
            <Copy size={13} />
          </button>
          <button
            title="Version history"
            onClick={onShowVersions}
            className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-text-secondary hover:bg-surface-overlay transition-colors"
          >
            <History size={14} />
          </button>
          <button
            onClick={() => handleSave(true)}
            disabled={isSaving}
            title={isDirty ? 'Save and create version snapshot' : 'Create version snapshot'}
            className={clsx(
              'flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-all',
              isDirty
                ? 'bg-accent-blue text-white hover:bg-accent-hover shadow-sm shadow-accent-blue/20'
                : 'bg-surface-overlay text-text-secondary hover:bg-surface-raised hover:text-text-primary'
            )}
          >
            <Save size={12} />
            Save
          </button>
          {!workflow.isBuiltin && (
            <button
              onClick={handleDelete}
              className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-accent-red hover:bg-surface-overlay transition-colors"
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable content */}
      <div className="flex-1 overflow-y-auto bg-surface-base">
        {/* Built-in info banner */}
        {workflow.isBuiltin && (
          <div className="flex items-center justify-between px-4 py-2 bg-surface-overlay border-b border-border-subtle text-xs text-text-muted">
            <span className="flex items-center gap-1.5">
              <ShieldCheck size={12} className="shrink-0 text-accent-blue" /> Built-in workflow —
              editable but cannot be deleted. Use version history to restore.
            </span>
            <button
              onClick={() => duplicateWorkflow(workflowId)}
              className="flex items-center gap-1 px-2 py-0.5 rounded-lg text-accent-blue  hover:bg-accent-blue/10 transition-colors font-medium shrink-0"
            >
              <Copy size={11} /> Duplicate
            </button>
          </div>
        )}
        {/* Meta section */}
        <div className="px-6 pt-5 pb-5 border-b border-border-subtle space-y-3">
          <input
            value={name}
            onChange={(e) => {
              setName(e.target.value)
            }}
            placeholder="Workflow name"
            className="w-full text-lg font-semibold bg-transparent text-text-primary focus:outline-none border-b border-transparent focus:border-border-default pb-0.5 transition-colors placeholder:text-text-muted"
          />
          <input
            value={description}
            onChange={(e) => {
              setDescription(e.target.value)
            }}
            placeholder="Describe what this workflow does and when to use it…"
            className="w-full text-sm bg-transparent text-text-secondary focus:outline-none border-b border-transparent focus:border-border-default pb-0.5 transition-colors placeholder:text-text-muted"
          />
          {/* Trigger + SkillId row */}
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-1.5">
              <label className="text-2xs font-semibold text-text-muted uppercase tracking-wider">
                Trigger
              </label>
              <select
                value={trigger}
                onChange={(e) => {
                  setTrigger(e.target.value as WorkflowTrigger)
                }}
                className="text-xs bg-surface-overlay border border-border-subtle rounded-lg px-2 py-1 focus:outline-none focus:ring-1 focus:ring-accent-blue text-text-secondary"
              >
                <option value="manual">Manual</option>
                <option value="auto">Auto (on send)</option>
              </select>
            </div>
            <div className="flex items-center gap-1.5">
              <label className="text-2xs font-semibold text-text-muted uppercase tracking-wider">
                Skill
              </label>
              <select
                value={skillId ?? ''}
                onChange={(e) => {
                  setSkillId(e.target.value || null)
                }}
                className="text-xs bg-surface-overlay border border-border-subtle rounded-lg px-2 py-1 focus:outline-none focus:ring-1 focus:ring-accent-blue text-text-secondary max-w-[160px]"
              >
                <option value="">None</option>
                {skills.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.icon} {s.name}
                  </option>
                ))}
              </select>
            </div>
            {trigger === 'auto' && (
              <span className="inline-flex items-center gap-1 text-2xs text-accent-orange bg-accent-orange/10 border border-accent-orange/20 px-2 py-0.5 rounded-full">
                <Zap size={11} />
                Starts automatically when you send a message
              </span>
            )}
          </div>
          {/* 2.14: Tags */}
          <div className="flex items-center gap-2 flex-wrap">
            <label className="text-2xs font-semibold text-text-muted uppercase tracking-wider shrink-0">
              Tags
            </label>
            <div className="flex flex-wrap gap-1 items-center">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="flex items-center gap-0.5 text-2xs px-1.5 py-0 rounded-full bg-surface-overlay text-text-secondary border border-border-subtle"
                >
                  {tag}
                  <button
                    onClick={() => {
                      setTags((t) => t.filter((t2) => t2 !== tag))
                    }}
                    className="ml-0.5 hover:text-accent-red transition-colors leading-none"
                  >
                    ×
                  </button>
                </span>
              ))}
              <input
                value={tagInput}
                onChange={(e) => setTagInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && tagInput.trim()) {
                    e.preventDefault()
                    setTags((t) => [...new Set([...t, tagInput.trim()])])
                    setTagInput('')
                  }
                }}
                placeholder="Add tag…"
                className="text-2xs bg-transparent focus:outline-none text-text-primary placeholder:text-text-muted min-w-[60px]"
              />
            </div>
          </div>
        </div>

        {/* Pipeline section */}
        <div className="px-5 py-5">
          {/* Step validation warning */}
          {(() => {
            const warnSteps = sortedSteps.filter(
              (s) =>
                !s.promptTemplate?.trim() ||
                (s.stepType === 'condition' && !s.conditionExpr?.trim())
            )
            return warnSteps.length > 0 ? (
              <div className="flex items-center gap-2 mb-4 px-3 py-2 rounded-lg bg-accent-orange/10 border border-accent-orange/25 text-accent-orange  text-2xs">
                <AlertTriangle size={14} className="shrink-0" />
                <span>
                  {warnSteps.length} step{warnSteps.length !== 1 ? 's have' : ' has'} empty content
                  and may produce unexpected results:{' '}
                  <span className="font-medium">
                    {warnSteps.map((s) => s.name || `Step ${s.stepOrder + 1}`).join(', ')}
                  </span>
                </span>
              </div>
            ) : null
          })()}
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="text-xs font-semibold text-text-secondary uppercase tracking-wider">
                Pipeline Steps
              </h3>
              <p className="text-2xs text-text-muted mt-0.5">
                Each step receives the previous step&apos;s output via{' '}
                <code className="font-mono text-accent-blue">{'{{prev_output}}'}</code>. Drag to
                reorder.
              </p>
            </div>
          </div>

          {sortedSteps.length === 0 ? (
            <div className="text-center py-12 border-2 border-dashed border-border-subtle rounded-xl">
              <Zap size={28} className="mx-auto mb-2 text-text-muted" />
              <p className="text-sm font-medium text-text-secondary mb-1">No steps yet</p>
              <p className="text-xs text-text-muted mb-4">
                Add steps to build your workflow pipeline
              </p>
              <button
                onClick={handleAddStep}
                className="inline-flex items-center gap-1.5 text-xs px-4 py-2 rounded-lg bg-accent-blue text-white hover:bg-accent-hover transition-colors"
              >
                <Plus size={13} />
                Add first step
              </button>
            </div>
          ) : (
            <div>
              {sortedSteps.map((step, i) => (
                <div key={step.id}>
                  <WorkflowStepCard
                    step={step}
                    index={i}
                    totalSteps={sortedSteps.length}
                    isExpanded={expandedStep === step.id}
                    onToggleExpand={() =>
                      setExpandedStep(expandedStep === step.id ? null : step.id)
                    }
                    onUpdate={(updates) => handleUpdateStep(step.id, updates)}
                    onDelete={() => handleDeleteStep(step.id)}
                    onDragStart={(idx) => setDragFromIndex(idx)}
                    onDragOver={(idx) => setDragOverIndex(idx)}
                    onDrop={handleDrop}
                    onDirtyChange={(dirty) => setStepContentDirty(dirty)}
                  />
                  {/* Arrow connector */}
                  {i < sortedSteps.length - 1 && (
                    <div className="flex items-center justify-center py-1">
                      <div className="flex flex-col items-center gap-0.5 opacity-40">
                        <div className="w-px h-2 bg-border-default" />
                        <ArrowDown size={10} className="text-text-muted" />
                      </div>
                    </div>
                  )}
                </div>
              ))}

              {/* Add step button */}
              <div className="pt-3">
                <button
                  onClick={handleAddStep}
                  className="w-full py-3 border-2 border-dashed border-border-subtle rounded-xl text-xs text-text-muted hover:border-accent-blue/50 hover:text-accent-blue transition-all flex items-center justify-center gap-1.5 group"
                >
                  <Plus size={13} className="group-hover:scale-110 transition-transform" />
                  Add step
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
