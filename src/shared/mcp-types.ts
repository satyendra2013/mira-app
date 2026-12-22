/**
 * MCP (Model Context Protocol) shared domain types.
 * Used by both the main process and renderer.
 */

// ─── Server Configuration ─────────────────────────────────────────────────────

export type McpTransport = 'stdio' | 'sse'

export interface McpServerConfig {
  id: string
  name: string
  transport: McpTransport
  /** stdio only — the executable command (e.g. "npx") */
  command?: string
  /** stdio only — arguments (e.g. ["@modelcontextprotocol/server-filesystem", "/home"]) */
  args?: string[]
  /** SSE only — the server URL */
  url?: string
  /** true = always active in every session (configured via Settings page) */
  isGlobal: boolean
  /** soft on/off without deleting */
  isEnabled: boolean
  createdAt: string // ISO 8601
}

// ─── Server Status ────────────────────────────────────────────────────────────

export type McpServerStatus = 'connected' | 'connecting' | 'error' | 'disabled'

export interface McpStatusInfo {
  serverId: string
  status: McpServerStatus
  error?: string
  toolCount?: number
  tools?: McpToolInfo[]
}

// ─── Tool Info ────────────────────────────────────────────────────────────────

export interface McpToolInfo {
  serverId: string
  serverName: string
  /** Raw tool name as reported by the MCP server */
  name: string
  /** Namespaced Python function name injected into LocalREPL: {serverName}_{toolName} */
  fnName: string
  description: string
  inputSchema: Record<string, unknown>
}

// ─── Secrets ──────────────────────────────────────────────────────────────────

/** What the renderer is allowed to see — key names only, never values */
export interface McpSecretEntry {
  key: string // env var name (stdio) or HTTP header name (SSE)
  type: 'env' | 'header'
}

/** Transient — only used during the save flow, cleared from renderer immediately after */
export interface McpSecretEntryWithValue extends McpSecretEntry {
  value: string
}

// ─── Session Link ─────────────────────────────────────────────────────────────

/** Lightweight per-session link stored in the renderer (mirrors SessionDocLink) */
export interface SessionMcpLink {
  serverId: string
  isActive: boolean
}
