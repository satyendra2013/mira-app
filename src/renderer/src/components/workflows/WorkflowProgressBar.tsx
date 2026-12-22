import { clsx } from 'clsx'
import {
  CheckCircle2,
  RotateCcw,
  X,
  AlertTriangle,
  PlayCircle,
  Zap,
  GitBranch,
  Shuffle,
} from 'lucide-react'
import { useWorkflowStore } from '../../store/workflowStore'
import { Badge, Button, StatusDot } from '../ui'

type SegmentTone = 'accent' | 'success' | 'danger' | 'warning'

const SEGMENT_TONE: Record<SegmentTone, string> = {
  accent: 'bg-accent',
  success: 'bg-accent-green',
  danger: 'bg-accent-red',
  warning: 'bg-accent-orange',
}

/** One segment per step: done steps filled, current step in `tone`, pending steps muted. */
function StepTrack({
  total,
  current,
  allDone,
  tone,
  pulse,
}: {
  total: number
  current: number
  allDone: boolean
  tone: SegmentTone
  pulse?: boolean
}) {
  return (
    <div className="flex gap-1 mt-1.5" aria-hidden="true">
      {Array.from({ length: total }, (_, i) => {
        const done = allDone || i < current
        const active = !allDone && i === current
        return (
          <div
            key={i}
            className={clsx(
              'h-1 flex-1 rounded-full transition-colors duration-base',
              done
                ? SEGMENT_TONE[allDone ? tone : 'success']
                : active
                  ? clsx(SEGMENT_TONE[tone], pulse && 'animate-pulse')
                  : 'bg-surface-active'
            )}
          />
        )
      })}
    </div>
  )
}

interface WorkflowProgressBarProps {
  sessionId: string
  /** True when user clicked ↺ Run again — pipeline is armed for next send */
  isArmed: boolean
  onArm: () => void
  onDisarm: () => void
}

export function WorkflowProgressBar({
  sessionId,
  isArmed,
  onArm,
  onDisarm,
}: WorkflowProgressBarProps): JSX.Element | null {
  const { workflows, sessionWorkflows, resumeSessionWorkflow } = useWorkflowStore()
  const sw = sessionWorkflows[sessionId]
  if (!sw || sw.status === 'idle') return null

  const workflow = workflows.find((w) => w.id === sw.workflowId)
  if (!workflow || workflow.steps.length === 0) return null

  const total = workflow.steps.length
  const isComplete = sw.status === 'completed'
  const isFailed = sw.status === 'failed'
  const isPaused = sw.status === 'paused'
  const current = isComplete ? total - 1 : sw.currentStep
  const currentStep = isComplete ? null : workflow.steps.find((s) => s.stepOrder === current)
  const currentStepName = isComplete
    ? `All ${total} steps completed`
    : (currentStep?.name ?? `Step ${current + 1}`)
  const currentStepType = currentStep?.stepType ?? 'prompt'
  const StepTypeIcon =
    currentStepType === 'condition' ? GitBranch : currentStepType === 'transform' ? Shuffle : Zap

  // ── Failed state ──────────────────────────────────────────────────────────
  if (isFailed) {
    return (
      <div className="px-4 py-2 border-b border-border-subtle bg-surface-base shrink-0">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle size={14} className="text-accent-red shrink-0" />
            <span className="text-xs font-medium text-text-primary truncate">{workflow.name}</span>
            <Badge tone="danger">failed at step {current + 1}</Badge>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-xs text-text-muted truncate max-w-[240px]">
              {currentStepName}
            </span>
            <Button variant="danger-ghost" size="xs" icon={<RotateCcw size={12} />} onClick={onArm}>
              Retry from start
            </Button>
          </div>
        </div>
        <StepTrack total={total} current={current} allDone={false} tone="danger" />
      </div>
    )
  }

  // ── Paused state ──────────────────────────────────────────────────────────
  if (isPaused) {
    return (
      <div className="px-4 py-2 border-b border-border-subtle bg-surface-base shrink-0">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs font-medium text-text-primary truncate">{workflow.name}</span>
            <Badge tone="warning" className="tabular-nums">
              paused · step {current + 1} of {total}
            </Badge>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-xs text-text-muted truncate max-w-[240px]">
              {currentStepName}
            </span>
            <Button
              variant="secondary"
              size="xs"
              icon={<PlayCircle size={12} />}
              onClick={() => void resumeSessionWorkflow(sessionId)}
            >
              Resume
            </Button>
          </div>
        </div>
        <StepTrack total={total} current={current} allDone={false} tone="warning" />
      </div>
    )
  }

  // ── Normal running / completed state ──────────────────────────────────────
  const statusTone =
    isArmed || isComplete ? 'success' : sw.status === 'running' ? 'accent' : 'neutral'
  const statusLabel = isArmed ? 'ready for new topic' : isComplete ? 'completed' : sw.status

  return (
    <div className="px-4 py-2 border-b border-border-subtle bg-surface-base shrink-0">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {isComplete && !isArmed && (
            <CheckCircle2 size={14} className="text-accent-green shrink-0" />
          )}
          {isArmed && (
            <RotateCcw
              size={14}
              className="text-accent-green animate-spin shrink-0"
              style={{ animationDuration: '2s' }}
            />
          )}
          {!isComplete && !isArmed && <StatusDot tone="accent" pulse />}
          <span className="text-xs font-medium text-text-primary truncate">{workflow.name}</span>
          <Badge tone={statusTone}>{statusLabel}</Badge>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="flex items-center gap-1 text-xs text-text-muted tabular-nums">
            {isArmed ? (
              `${total} steps will run`
            ) : isComplete ? (
              currentStepName
            ) : (
              <>
                {`Step ${current + 1} of ${total} · `}
                <StepTypeIcon size={12} className="shrink-0" />
                <span className="truncate max-w-[240px]">{currentStepName}</span>
              </>
            )}
          </span>
          {isComplete && !isArmed && (
            <Button variant="secondary" size="xs" icon={<RotateCcw size={12} />} onClick={onArm}>
              Run again
            </Button>
          )}
          {isArmed && (
            <Button variant="ghost" size="xs" icon={<X size={12} />} onClick={onDisarm}>
              Cancel
            </Button>
          )}
        </div>
      </div>
      <StepTrack
        total={total}
        current={current}
        allDone={isComplete || isArmed}
        tone={isArmed || isComplete ? 'success' : 'accent'}
        pulse={sw.status === 'running'}
      />
    </div>
  )
}
