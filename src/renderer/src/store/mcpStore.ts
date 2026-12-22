import { create } from 'zustand'
import type { McpServerConfig, McpStatusInfo, McpSecretEntry } from '@shared/types'

/** Lightweight session↔MCP server linking stored in the renderer */
export interface SessionMcpLink {
  serverId: string
  isActive: boolean
}

interface McpState {
  /** All configured MCP servers (global + per-session) */
  servers: McpServerConfig[]
  /** Links for the currently active session */
  sessionLinks: SessionMcpLink[]
  /** Runtime status per server (updated via mcp:status-change events) */
  statusMap: Record<string, McpStatusInfo>
  /** Saved secret key metadata (no values) per server */
  secretKeyMap: Record<string, McpSecretEntry[]>

  setServers: (servers: McpServerConfig[]) => void
  addServer: (server: McpServerConfig) => void
  updateServer: (id: string, updates: Partial<McpServerConfig>) => void
  removeServer: (id: string) => void
  setSessionLinks: (links: SessionMcpLink[]) => void
  toggleSessionLink: (serverId: string) => void
  setServerStatus: (info: McpStatusInfo) => void
  setSecretKeys: (serverId: string, keys: McpSecretEntry[]) => void
}

export const useMcpStore = create<McpState>((set) => ({
  servers: [],
  sessionLinks: [],
  statusMap: {},
  secretKeyMap: {},

  setServers: (servers) => set({ servers }),

  addServer: (server) =>
    set((state) => ({
      servers: [server, ...state.servers],
    })),

  updateServer: (id, updates) =>
    set((state) => ({
      servers: state.servers.map((s) => (s.id === id ? { ...s, ...updates } : s)),
    })),

  removeServer: (id) =>
    set((state) => ({
      servers: state.servers.filter((s) => s.id !== id),
      sessionLinks: state.sessionLinks.filter((l) => l.serverId !== id),
      secretKeyMap: Object.fromEntries(
        Object.entries(state.secretKeyMap).filter(([k]) => k !== id)
      ),
    })),

  setSessionLinks: (sessionLinks) => set({ sessionLinks }),

  toggleSessionLink: (serverId) =>
    set((state) => {
      const existing = state.sessionLinks.find((l) => l.serverId === serverId)
      if (!existing) {
        return {
          sessionLinks: [...state.sessionLinks, { serverId, isActive: true }],
        }
      }
      return {
        sessionLinks: state.sessionLinks.map((l) =>
          l.serverId === serverId ? { ...l, isActive: !l.isActive } : l
        ),
      }
    }),

  setServerStatus: (info) =>
    set((state) => ({
      statusMap: { ...state.statusMap, [info.serverId]: info },
    })),

  setSecretKeys: (serverId, keys) =>
    set((state) => ({
      secretKeyMap: { ...state.secretKeyMap, [serverId]: keys },
    })),
}))
