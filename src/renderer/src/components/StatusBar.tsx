import { useRLMStore } from '../store/rlmStore'
import { useDocumentStore } from '../store/documentStore'
import { useChatStore } from '../store/chatStore'
import { useMcpStore } from '../store/mcpStore'
import { useEvalStore, type WorkerStatus } from '../store/evalStore'
import { useNativeAgentStore } from '../store/nativeAgentStore'
import {
  Terminal,
  FileText,
  Zap,
  AlertCircle,
  Loader2,
  CheckCircle2,
  Network,
  FlaskConical,
  Bot,
} from 'lucide-react'

const STATUS_CONFIG = {
  'not-started': {
    icon: <Zap size={11} />,
    label: 'Not started',
    color: 'text-text-muted',
    dot: 'bg-border-default',
  },
  starting: {
    icon: <Loader2 size={11} className="animate-spin" />,
    label: 'Starting…',
    color: 'text-accent-orange',
    dot: 'bg-accent-orange',
  },
  ready: {
    icon: <CheckCircle2 size={11} />,
    label: 'RLM ready',
    color: 'text-accent-green',
    dot: 'bg-accent-green',
  },
  busy: {
    icon: <Loader2 size={11} className="animate-spin" />,
    label: 'Thinking…',
    color: 'text-accent-blue',
    dot: 'bg-accent-blue',
  },
  error: {
    icon: <AlertCircle size={11} />,
    label: 'Error',
    color: 'text-accent-red',
    dot: 'bg-accent-red',
  },
  restarting: {
    icon: <Loader2 size={11} className="animate-spin" />,
    label: 'Restarting…',
    color: 'text-accent-orange',
    dot: 'bg-accent-orange',
  },
  'crashed-max-retries': {
    icon: <AlertCircle size={11} />,
    label: 'Crashed',
    color: 'text-accent-red',
    dot: 'bg-accent-red',
  },
} as const

const NAE_STATUS_CONFIG = {
  'not-started': { icon: <Bot size={11} />, label: 'NAE off', color: 'text-text-muted' },
  starting: {
    icon: <Loader2 size={11} className="animate-spin" />,
    label: 'NAE starting…',
    color: 'text-accent-blue',
  },
  ready: { icon: <Bot size={11} />, label: 'NAE ready', color: 'text-accent-blue' },
  busy: {
    icon: <Loader2 size={11} className="animate-spin" />,
    label: 'NAE thinking…',
    color: 'text-accent-blue',
  },
  error: { icon: <AlertCircle size={11} />, label: 'NAE error', color: 'text-accent-red' },
  restarting: {
    icon: <Loader2 size={11} className="animate-spin" />,
    label: 'NAE restarting…',
    color: 'text-accent-orange',
  },
  'crashed-max-retries': {
    icon: <AlertCircle size={11} />,
    label: 'NAE crashed',
    color: 'text-accent-red',
  },
} as const

export function StatusBar() {
  const { statusInfo, isConsoleOpen, setConsoleOpen } = useRLMStore()
  const { sessionDocuments } = useDocumentStore()
  const streamingBySession = useChatStore((s) => s.streamingBySession)
  const streaming = Object.values(streamingBySession).find((s) => s.isStreaming)
  const { servers, sessionLinks } = useMcpStore()
  const workerStatus = useEvalStore((s) => s.workerStatus)
  const throttleStatus = useEvalStore((s) => s.throttleStatus)
  const naeStatusInfo = useNativeAgentStore((s) => s.statusInfo)
  const isNaeEnabled = useNativeAgentStore((s) => s.isEnabled)
  const tokenBudget = useNativeAgentStore((s) => s.tokenBudget)

  const cfg =
    STATUS_CONFIG[statusInfo.status as keyof typeof STATUS_CONFIG] ?? STATUS_CONFIG['not-started']
  const naeCfg =
    NAE_STATUS_CONFIG[naeStatusInfo.status as keyof typeof NAE_STATUS_CONFIG] ??
    NAE_STATUS_CONFIG['not-started']

  // Active docs attached to this session
  const activeDocCount = sessionDocuments.filter((sd) => sd.active).length
  // Active MCP servers
  const globalMcpCount = servers.filter((s) => s.isGlobal && s.isEnabled).length
  const sessionMcpCount = sessionLinks.filter((l) => l.isActive).length
  const activeMcpCount = globalMcpCount + sessionMcpCount

  // Approximate context chars from streaming metadata
  const iterCount = streaming?.iterations.length ?? 0

  return (
    <div className="flex items-center h-6 px-3 gap-3 border-t border-border-subtle bg-surface-base shrink-0 text-2xs text-text-muted select-none tabular-nums">
      {/* Single active-engine status pill — shows either RLM or NAE, never both */}
      {isNaeEnabled ? (
        <div className={`flex items-center gap-1.5 ${naeCfg.color}`}>
          {naeCfg.icon}
          <span>{naeCfg.label}</span>
          {/* Context budget mini bar during active queries */}
          {tokenBudget && tokenBudget.percentUsed > 0 && (
            <span
              className="ml-1 inline-block h-1 rounded-full bg-border-default overflow-hidden"
              style={{ width: 40 }}
              title={`Context: ${tokenBudget.percentUsed.toFixed(0)}% used`}
            >
              <span
                className="block h-full bg-accent rounded-full transition-all"
                style={{ width: `${Math.min(tokenBudget.percentUsed, 100)}%` }}
              />
            </span>
          )}
        </div>
      ) : (
        <div className={`flex items-center gap-1.5 ${cfg.color}`}>
          {cfg.icon}
          <span>{cfg.label}</span>
          {statusInfo.model && (
            <span className="text-text-muted">
              ·{' '}
              {statusInfo.model
                .split('.')
                .pop()
                ?.replace(/-v\d.*/, '')}
            </span>
          )}
        </div>
      )}

      <span className="w-px h-3 bg-border-subtle" />

      {/* Active docs */}
      <div className="flex items-center gap-1 text-text-muted">
        <FileText size={11} />
        <span>
          {activeDocCount} doc{activeDocCount === 1 ? '' : 's'}
        </span>
      </div>

      <span className="w-px h-3 bg-border-subtle" />

      {/* Active MCP servers */}
      <div
        className={`flex items-center gap-1 ${activeMcpCount > 0 ? 'text-text-secondary' : 'text-text-muted'}`}
      >
        <Network size={11} />
        <span>{activeMcpCount} MCP</span>
      </div>

      {/* Streaming iterations */}
      {streaming && iterCount > 0 && (
        <>
          <span className="w-px h-3 bg-border-subtle" />
          <div className="flex items-center gap-1 text-accent-blue">
            <Zap size={11} />
            <span>
              {iterCount} step{iterCount === 1 ? '' : 's'}
            </span>
          </div>
        </>
      )}

      {/* Eval worker status */}
      {workerStatus && (
        <>
          <span className="w-px h-3 bg-border-subtle" />
          <EvalWorkerStatus
            workerStatus={workerStatus}
            throttled={throttleStatus?.throttled ?? false}
          />
        </>
      )}

      {/* Spacer */}
      <div className="flex-1" />

      {/* Console toggle */}
      <button
        onClick={() => setConsoleOpen(!isConsoleOpen)}
        className={`flex items-center gap-1 h-5 px-1.5 rounded transition-colors ${
          isConsoleOpen
            ? 'bg-surface-active text-text-primary'
            : 'hover:bg-surface-hover text-text-muted hover:text-text-primary'
        }`}
        title="Toggle REPL console (⌘`)"
        aria-pressed={isConsoleOpen}
      >
        <Terminal size={11} />
        <span>Console</span>
      </button>
    </div>
  )
}

interface EvalWorkerStatusProps {
  workerStatus: WorkerStatus
  throttled: boolean
}

function EvalWorkerStatus({ workerStatus, throttled }: Readonly<EvalWorkerStatusProps>) {
  const getLabel = (): { text: string; cls: string } => {
    if (throttled) return { text: 'Throttled', cls: 'text-accent-orange' }
    if (workerStatus.paused) return { text: 'Paused', cls: 'text-text-muted' }
    if (!workerStatus.idle)
      return { text: `${workerStatus.running}r/${workerStatus.queued}q`, cls: 'text-accent-blue' }
    return { text: 'Idle', cls: 'text-text-muted' }
  }
  const { text, cls } = getLabel()
  return (
    <div className={`flex items-center gap-1 ${cls}`}>
      <FlaskConical size={11} />
      <span>{text}</span>
    </div>
  )
}
