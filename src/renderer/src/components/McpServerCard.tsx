import {
  Globe,
  Cpu,
  CheckCircle2,
  Loader2,
  AlertCircle,
  WifiOff,
  ToggleLeft,
  ToggleRight,
} from 'lucide-react'
import type { McpServerConfig, McpStatusInfo } from '@shared/types'

interface Props {
  server: McpServerConfig
  isActive: boolean
  statusInfo?: McpStatusInfo
  onToggle: () => void
  onToggleEnabled?: () => void
}

const STATUS_CONFIG: Record<string, { icon: React.ReactNode; label: string; color: string }> = {
  connected: {
    icon: <CheckCircle2 size={11} />,
    label: 'Connected',
    color: 'text-accent-green',
  },
  connecting: {
    icon: <Loader2 size={11} className="animate-spin" />,
    label: 'Connecting…',
    color: 'text-accent-orange',
  },
  error: {
    icon: <AlertCircle size={11} />,
    label: 'Error',
    color: 'text-accent-red',
  },
  disconnected: {
    icon: <WifiOff size={11} />,
    label: 'Disconnected',
    color: 'text-text-muted',
  },
}

export function McpServerCard({ server, isActive, statusInfo, onToggle, onToggleEnabled }: Props) {
  const statusCfg = STATUS_CONFIG[statusInfo?.status ?? 'disconnected']

  return (
    <div
      className={`rounded-xl border transition-all ${
        !server.isEnabled
          ? 'border-border-subtle bg-surface-sunken opacity-50'
          : isActive
            ? 'border-accent-blue/50 bg-accent-blue/5'
            : 'border-border-default bg-surface-sunken hover:border-border-default'
      }`}
    >
      <div className="w-full flex items-center gap-3 px-3 py-2.5">
        <button onClick={onToggle} className="flex-1 flex items-center gap-3 text-left min-w-0">
          {/* Icon */}
          <div
            className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
              isActive ? 'bg-accent-blue/20 text-accent-blue' : 'bg-surface-overlay text-text-muted'
            }`}
          >
            {server.transport === 'sse' ? <Globe size={13} /> : <Cpu size={13} />}
          </div>

          {/* Info */}
          <div className="flex-1 min-w-0 text-left">
            <p
              className={`text-xs font-medium truncate ${isActive ? 'text-text-primary' : 'text-text-secondary'}`}
            >
              {server.name}
            </p>
            <p className="text-2xs text-text-muted truncate">
              {server.transport === 'sse'
                ? (server.url ?? '').replace(/([?&][^=\s]+)=([^&\s]{1,})/g, '$1=***')
                : `${server.command ?? ''} ${(server.args ?? []).join(' ')}`}
            </p>
          </div>

          {/* Status */}
          {isActive && statusInfo && (
            <div className={`flex items-center gap-1 text-2xs shrink-0 ${statusCfg.color}`}>
              {statusCfg.icon}
              <span>{statusCfg.label}</span>
              {statusInfo.toolCount !== undefined && statusInfo.toolCount > 0 && (
                <span className="ml-1 px-1.5 py-0.5 rounded-full bg-accent-blue/20 text-accent-blue">
                  {statusInfo.toolCount} tools
                </span>
              )}
            </div>
          )}
        </button>

        {/* Enable/Disable toggle */}
        {onToggleEnabled && (
          <button
            onClick={(e) => {
              e.stopPropagation()
              onToggleEnabled()
            }}
            className={`p-1 rounded transition-colors shrink-0 ${
              server.isEnabled
                ? 'text-accent-green hover:text-accent-green/70'
                : 'text-text-muted hover:text-text-secondary'
            }`}
            title={server.isEnabled ? 'Disable server' : 'Enable server'}
          >
            {server.isEnabled ? <ToggleRight size={16} /> : <ToggleLeft size={16} />}
          </button>
        )}

        {/* Global badge */}
        {server.isGlobal && (
          <span className="text-2xs px-1.5 py-0.5 rounded-full bg-accent-orange/15 text-accent-orange shrink-0">
            global
          </span>
        )}

        {/* Active indicator */}
        {isActive && (
          <span className="w-1.5 h-1.5 rounded-full bg-accent-blue shrink-0 animate-pulse" />
        )}
      </div>
    </div>
  )
}
