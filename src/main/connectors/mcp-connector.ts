/**
 * MCP connector — bridges MIRA's MCP infrastructure to board data sources.
 * Invokes MCP tools via the NAE Python bridge and converts results to tabular data.
 *
 * Config fields:
 *   serverId   — MCP server ID (must be configured in MIRA)
 *   toolName   — MCP tool to invoke for data fetching
 *   toolArgs   — static args to pass to the tool (merged with query)
 *   resultPath — optional: path to a JSON file with pre-fetched tool output
 *   _mcpInvokeTool — injected callback: (serverId, toolName, args) => Promise<string>
 */

import type { ColumnSchema } from '../../shared/board-types'
import type {
  BoardConnector,
  ConnectorConfig,
  ConnectorFetchResult,
  ConnectorTestResult,
} from './connector-interface'

export class McpConnector implements BoardConnector {
  private config: ConnectorConfig
  private defaultQuery: string
  private invokeTool:
    | ((serverId: string, toolName: string, args: Record<string, unknown>) => Promise<string>)
    | null

  constructor(config: ConnectorConfig, query: string) {
    this.config = config
    this.defaultQuery = query
    this.invokeTool =
      (config._mcpInvokeTool as
        | ((serverId: string, toolName: string, args: Record<string, unknown>) => Promise<string>)
        | undefined) ?? null
  }

  async testConnection(): Promise<ConnectorTestResult> {
    const serverId = this.config.serverId as string
    if (!serverId) {
      return { ok: false, error: 'Missing required field: serverId (MCP server ID)' }
    }

    const toolName = this.config.toolName as string
    if (!toolName) {
      return { ok: false, error: 'Missing required field: toolName (MCP tool to invoke)' }
    }

    // If we have the invocation bridge, do a real connectivity test
    if (this.invokeTool) {
      try {
        const result = await this.invokeTool(serverId, toolName, {
          ...(this.config.toolArgs as Record<string, unknown>),
          _test: true,
        })
        const parsed = this.parseToolResult(result)
        const rows = this.jsonToRows(parsed)
        return { ok: true, rowCount: rows.rowCount, schema: this.inferSchema(rows) }
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) }
      }
    }

    // Fallback: validate config fields only
    return { ok: true, rowCount: 0, schema: [] }
  }

  async discoverSchema(): Promise<ColumnSchema[]> {
    try {
      const data = await this.fetchData(this.defaultQuery)
      return this.inferSchema(data)
    } catch {
      return []
    }
  }

  async fetchData(_query: string): Promise<ConnectorFetchResult> {
    const serverId = this.config.serverId as string
    const toolName = this.config.toolName as string
    const toolArgs = (this.config.toolArgs as Record<string, unknown>) || {}

    // Strategy 1: Live MCP invocation via the NAE bridge
    if (this.invokeTool && serverId && toolName) {
      try {
        const result = await this.invokeTool(serverId, toolName, toolArgs)
        const parsed = this.parseToolResult(result)
        return this.jsonToRows(parsed)
      } catch (e) {
        // Fall through to file-based strategies
        const msg = e instanceof Error ? e.message : String(e)
        console.warn(`McpConnector: live invocation failed (${msg}), trying fallback...`)
      }
    }

    // Strategy 2: Read from a pre-fetched result file
    const resultPath = this.config.resultPath as string
    if (resultPath) {
      const fs = await import('fs')
      if (fs.existsSync(resultPath)) {
        const content = fs.readFileSync(resultPath, 'utf-8')
        const parsed = JSON.parse(content)
        return this.jsonToRows(parsed)
      }
    }

    // Strategy 3: Use pre-populated tool result in config
    const toolResult = this.config._lastToolResult as unknown
    if (toolResult) {
      return this.jsonToRows(toolResult)
    }

    return { columns: [], rows: [], rowCount: 0 }
  }

  async dispose(): Promise<void> {}

  /** Parse MCP tool result string (typically JSON text) */
  private parseToolResult(result: string): unknown {
    try {
      return JSON.parse(result)
    } catch {
      // MCP tools may return plain text — wrap as single-column
      return [{ result }]
    }
  }

  /** Infer column types from fetched data */
  private inferSchema(data: ConnectorFetchResult): ColumnSchema[] {
    return data.columns.map((name) => {
      const idx = data.columns.indexOf(name)
      const samples = data.rows
        .slice(0, 100)
        .map((r) => r[idx])
        .filter((v) => v != null)
      let type: ColumnSchema['type'] = 'string'
      if (samples.length > 0) {
        if (samples.every((v) => typeof v === 'number')) type = 'number'
        else if (samples.every((v) => typeof v === 'boolean')) type = 'boolean'
      }
      return { name, type }
    })
  }

  private jsonToRows(data: unknown): ConnectorFetchResult {
    let records: Record<string, unknown>[]

    if (Array.isArray(data)) {
      records = data
    } else if (
      data &&
      typeof data === 'object' &&
      Array.isArray((data as Record<string, unknown>).data)
    ) {
      records = (data as Record<string, unknown>).data as Record<string, unknown>[]
    } else if (data && typeof data === 'object') {
      records = [data as Record<string, unknown>]
    } else {
      return { columns: [], rows: [], rowCount: 0 }
    }

    if (records.length === 0) return { columns: [], rows: [], rowCount: 0 }

    const columnSet = new Set<string>()
    for (const record of records) {
      if (record && typeof record === 'object') {
        for (const key of Object.keys(record)) {
          columnSet.add(key)
        }
      }
    }
    const columns = Array.from(columnSet)

    const rows = records.map((record) =>
      columns.map((col) => {
        const val = record[col]
        return val === undefined || val === null ? null : val
      })
    )

    return { columns, rows, rowCount: rows.length }
  }
}
