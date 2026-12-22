import { Network, Settings } from 'lucide-react'
import { useMcpStore } from '../store/mcpStore'
import { useChatStore } from '../store/chatStore'
import { useSettingsStore } from '../store/settingsStore'
import { McpServerCard } from './McpServerCard'

export function McpPanel() {
  const { servers, sessionLinks, statusMap, toggleSessionLink, updateServer } = useMcpStore()
  const { currentSessionId, addSession, setCurrentSession } = useChatStore()

  const activeSessionIds = new Set(sessionLinks.filter((l) => l.isActive).map((l) => l.serverId))

  // Show all servers (enabled or disabled) so user can re-enable from sidebar
  const globalServers = servers.filter((s) => s.isGlobal)
  const sessionServers = servers.filter((s) => !s.isGlobal)
  const activeMcpCount =
    servers.filter((s) => s.isGlobal && s.isEnabled).length +
    sessionLinks.filter((l) => l.isActive).length

  const handleToggle = async (serverId: string) => {
    let sessionId = currentSessionId
    if (!sessionId) {
      // Create session on demand (matches DocumentPanel behavior)
      try {
        const result = await window.api.invoke('sessions:create', { title: 'New Chat' })
        if (result.ok) {
          sessionId = result.data.id
          addSession(result.data)
          setCurrentSession(sessionId)
        }
      } catch (_) {}
      if (!sessionId) return
    }

    const current = sessionLinks.find((l) => l.serverId === serverId)
    const newActive = !current?.isActive

    try {
      await window.api.invoke('mcp:toggle-session', {
        sessionId,
        serverId,
        active: newActive,
      })
    } catch (_) {}

    toggleSessionLink(serverId)
  }

  const toggleMcpServer = async (serverId: string, currentEnabled: boolean) => {
    try {
      const result = await window.api.invoke('mcp:toggle', {
        id: serverId,
        enabled: !currentEnabled,
      })
      if (result.ok) {
        updateServer(serverId, { isEnabled: !currentEnabled })
      }
    } catch (_) {}
  }

  const openMcpSettings = () => {
    useSettingsStore.getState().setSettingsOpen(true)
    useSettingsStore.getState().setSettingsTab('mcp')
  }

  return (
    <div className="flex flex-col h-full">
      {/* Sub-header */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-border-subtle">
        <div className="flex items-center gap-1.5">
          <Network size={12} className="text-text-muted" />
          <span className="text-2xs text-text-muted">MCP Servers</span>
          {activeMcpCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-full text-2xs bg-accent-blue/20 text-accent-blue  font-medium">
              {activeMcpCount} active
            </span>
          )}
        </div>
        <button
          onClick={openMcpSettings}
          className="p-1 rounded text-text-muted hover:text-text-secondary transition-colors"
          title="Manage global MCP servers in Settings"
        >
          <Settings size={12} />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-3 py-2 space-y-3 custom-scrollbar">
        {/* Global servers (read-only toggle, always on) */}
        {globalServers.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-2xs text-text-muted uppercase tracking-wide font-medium px-1">
              Global (all sessions)
            </p>
            {globalServers.map((s) => (
              <McpServerCard
                key={s.id}
                server={s}
                isActive={true}
                statusInfo={statusMap[s.id]}
                onToggle={() => {}}
                onToggleEnabled={() => toggleMcpServer(s.id, s.isEnabled)}
              />
            ))}
          </div>
        )}

        {/* Session-specific servers */}
        {sessionServers.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-2xs text-text-muted uppercase tracking-wide font-medium px-1">
              This session
            </p>
            {sessionServers.map((s) => (
              <McpServerCard
                key={s.id}
                server={s}
                isActive={activeSessionIds.has(s.id)}
                statusInfo={statusMap[s.id]}
                onToggle={() => handleToggle(s.id)}
                onToggleEnabled={() => toggleMcpServer(s.id, s.isEnabled)}
              />
            ))}
          </div>
        )}

        {globalServers.length === 0 && sessionServers.length === 0 && (
          <div className="flex flex-col items-center justify-center h-24 gap-2 text-text-muted">
            <Network size={20} className="opacity-40" />
            <p className="text-xs">No MCP servers yet</p>
            <button
              onClick={openMcpSettings}
              className="text-2xs text-accent-blue  hover:text-accent-blue  transition-colors"
            >
              Add in Settings →
            </button>
          </div>
        )}
      </div>

      {activeMcpCount > 0 && (
        <div className="px-3 py-2 border-t border-border-subtle">
          <p className="text-2xs text-text-muted">
            {activeMcpCount} MCP server{activeMcpCount !== 1 ? 's' : ''} active. Tools are available
            as Python functions in the REPL.
          </p>
        </div>
      )}
    </div>
  )
}
