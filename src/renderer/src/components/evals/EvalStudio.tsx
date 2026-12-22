/**
 * EvalStudio — top-level container for the evaluation framework UI.
 * Layout: left panel (EvalList) | right panel (tabbed: Dashboard / Editor / Profiles)
 * Worker status sidebar + Export modal overlay.
 */

import { useEffect, useState } from 'react'
import { clsx } from 'clsx'
import {
  Activity,
  ShieldCheck,
  FlaskConical,
  Download,
  Pause,
  Play,
  Loader2,
  AlertTriangle,
  Wifi,
  WifiOff,
} from 'lucide-react'
import { useEvalStore } from '../../store/evalStore'
import { EvalList } from './EvalList'
import { EvalEditor } from './EvalEditor'
import { EvalDashboard } from './EvalDashboard'
import { EvalProfiles } from './EvalProfiles'
import { EvalExport } from './EvalExport'
import { RunDetailView } from './RunDetailView'

type StudioTab = 'dashboard' | 'editor' | 'profiles'

export function EvalStudio() {
  const {
    loadDefs,
    loadProfiles,
    loadSettings,
    loadWorkerStatus,
    loadRunDetail,
    workerStatus,
    throttleStatus,
    pauseWorker,
    resumeWorker,
    selectedDefId,
    error,
    clearError,
  } = useEvalStore()

  const [activeTab, setActiveTab] = useState<StudioTab>('dashboard')
  const [showExport, setShowExport] = useState(false)
  const [viewingRunId, setViewingRunId] = useState<string | null>(null)

  // Bootstrap: load all data on mount
  useEffect(() => {
    void loadDefs()
    void loadProfiles()
    void loadSettings()
    void loadWorkerStatus()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // When an eval is selected, switch to editor tab
  useEffect(() => {
    if (selectedDefId) setActiveTab('editor')
  }, [selectedDefId])

  const handleRunSelect = (runId: string) => {
    setViewingRunId(runId)
    void loadRunDetail(runId)
  }

  const handleBackFromRun = () => setViewingRunId(null)

  const renderMainPanel = () => {
    if (viewingRunId) {
      return <RunDetailView onBack={handleBackFromRun} />
    }
    if (activeTab === 'dashboard') {
      return (
        <EvalDashboard
          onRunSelect={handleRunSelect}
          onGoToProfiles={() => setActiveTab('profiles')}
        />
      )
    }
    if (activeTab === 'editor') {
      return (
        <EvalEditor
          key={selectedDefId ?? 'new'}
          defId={selectedDefId ?? undefined}
          onClose={() => {
            useEvalStore.getState().selectDef(null)
            setActiveTab('dashboard')
          }}
          onSaved={() => {
            // Clear selection FIRST so the selectedDefId→useEffect does not
            // re-open the editor after append-only versioning assigns a new ID.
            useEvalStore.getState().selectDef(null)
            setActiveTab('dashboard')
          }}
        />
      )
    }
    return <EvalProfiles />
  }

  return (
    <div className="flex flex-1 h-full min-w-0 overflow-hidden bg-surface-base">
      {/* Left: eval list */}
      <div className="w-64 shrink-0 border-r border-border-subtle flex flex-col overflow-hidden">
        <EvalList
          onNew={() => {
            useEvalStore.getState().selectDef(null)
            setActiveTab('editor')
          }}
          onEdit={(id) => {
            useEvalStore.getState().selectDef(id)
            setActiveTab('editor')
          }}
        />
      </div>

      {/* Right: main area */}
      <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
        {/* Tab bar + actions */}
        <div className="flex items-center gap-0 px-4 py-0 border-b border-border-subtle shrink-0 h-10">
          <TabButton
            active={activeTab === 'dashboard' && !viewingRunId}
            icon={<Activity size={13} />}
            label="Dashboard"
            onClick={() => {
              setViewingRunId(null)
              setActiveTab('dashboard')
            }}
          />
          <TabButton
            active={activeTab === 'editor' && !viewingRunId}
            icon={<FlaskConical size={13} />}
            label="Editor"
            onClick={() => {
              setViewingRunId(null)
              setActiveTab('editor')
            }}
          />
          <TabButton
            active={activeTab === 'profiles' && !viewingRunId}
            icon={<ShieldCheck size={13} />}
            label="Profiles"
            onClick={() => {
              setViewingRunId(null)
              setActiveTab('profiles')
            }}
          />

          {/* Spacer */}
          <div className="flex-1" />

          {/* Worker status mini-badge */}
          <WorkerStatusBadge
            status={workerStatus}
            throttled={throttleStatus?.throttled ?? false}
            onPause={() => {
              void pauseWorker()
            }}
            onResume={() => {
              void resumeWorker()
            }}
          />

          {/* Export */}
          <button
            type="button"
            onClick={() => setShowExport(true)}
            className="ml-2 flex items-center gap-1 px-2.5 py-1 rounded border border-border-default hover:bg-surface-overlay text-2xs text-text-muted hover:text-text-secondary transition-colors"
          >
            <Download size={12} />
            Export
          </button>
        </div>

        {/* Error banner */}
        {error && (
          <div className="flex items-center gap-2 px-4 py-2 bg-accent-red/10 border-b border-accent-red/30 text-xs text-accent-red">
            <span aria-label="Error">
              <AlertTriangle size={12} className="shrink-0" />
            </span>
            <span className="flex-1">{error}</span>
            <button
              type="button"
              onClick={clearError}
              className="shrink-0 text-accent-red/70 hover:text-accent-red transition-colors"
            >
              ✕
            </button>
          </div>
        )}

        {/* Throttle warning */}
        {throttleStatus?.throttled && (
          <ThrottleBanner resumeAt={throttleStatus.resumeAt} reason={throttleStatus.reason} />
        )}

        {/* Main panel */}
        <div className="flex-1 min-h-0 overflow-hidden">{renderMainPanel()}</div>
      </div>

      {/* Export modal */}
      {showExport && <EvalExport onClose={() => setShowExport(false)} />}
    </div>
  )
}

// ─── Tab Button ───────────────────────────────────────────────────────────────

interface TabButtonProps {
  active: boolean
  icon: React.ReactNode
  label: string
  onClick: () => void
}

function TabButton({ active, icon, label, onClick }: Readonly<TabButtonProps>) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={clsx(
        'flex items-center gap-1.5 px-3 h-full text-2xs font-medium border-b-2 transition-colors',
        active
          ? 'border-accent-blue text-accent-blue'
          : 'border-transparent text-text-muted hover:text-text-secondary hover:border-border-default'
      )}
    >
      {icon}
      {label}
    </button>
  )
}

// ─── Worker Status Badge ──────────────────────────────────────────────────────

import type { WorkerStatus } from '../../../../shared/eval-types'

interface WorkerStatusBadgeProps {
  status: WorkerStatus | null
  throttled: boolean
  onPause: () => void
  onResume: () => void
}

function WorkerStatusBadge({
  status,
  throttled,
  onPause,
  onResume,
}: Readonly<WorkerStatusBadgeProps>) {
  if (!status) return null

  const getBadgeContent = () => {
    if (throttled) return { label: 'Throttled', cls: 'text-accent-orange' }
    if (status.paused) return { label: 'Paused', cls: 'text-text-muted' }
    if (!status.idle)
      return { label: `${status.running}r / ${status.queued}q`, cls: 'text-accent-blue' }
    return { label: 'Idle', cls: 'text-text-muted' }
  }

  const { label, cls } = getBadgeContent()

  return (
    <div className="flex items-center gap-1.5 text-2xs">
      {status.networkOnline ? (
        <Wifi size={11} className="text-text-muted" />
      ) : (
        <WifiOff size={11} className="text-accent-orange" />
      )}
      {!status.idle && !status.paused && !throttled && (
        <Loader2 size={10} className="animate-spin text-accent-blue" />
      )}
      <span className={cls}>{label}</span>
      {status.paused ? (
        <button
          type="button"
          onClick={onResume}
          className="flex items-center gap-0.5 px-1.5 py-0.5 rounded text-2xs bg-accent-green/10 text-accent-green hover:bg-accent-green/20 transition-colors"
        >
          <Play size={9} />
          Resume
        </button>
      ) : (
        <button
          type="button"
          onClick={onPause}
          className="flex items-center gap-0.5 px-1.5 py-0.5 rounded text-2xs bg-surface-overlay text-text-muted hover:text-text-secondary transition-colors"
        >
          <Pause size={9} />
          Pause
        </button>
      )}
    </div>
  )
}

// ─── Throttle Banner ──────────────────────────────────────────────────────────

interface ThrottleBannerProps {
  resumeAt: string | undefined
  reason: string
}

function ThrottleBanner({ resumeAt, reason }: Readonly<ThrottleBannerProps>) {
  const resumeStr = resumeAt ? new Date(resumeAt).toLocaleTimeString() : 'soon'
  return (
    <div className="flex items-center gap-2 px-4 py-2 bg-accent-orange/10 border-b border-accent-orange/30 text-2xs text-accent-orange">
      <span aria-label="Throttled">
        <AlertTriangle size={11} className="shrink-0" />
      </span>
      <span>
        Eval worker throttled — {reason}. Resuming at {resumeStr}.
      </span>
    </div>
  )
}
