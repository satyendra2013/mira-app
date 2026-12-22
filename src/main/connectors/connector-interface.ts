/**
 * Shared interface for all board data source connectors.
 * Every connector (Snowflake, Databricks, SQL, MCP, File) implements this interface.
 */

import type { ColumnSchema } from '../../shared/board-types'

export interface ConnectorFetchResult {
  columns: string[]
  rows: unknown[][]
  rowCount: number
}

export interface ConnectorTestResult {
  ok: boolean
  rowCount?: number
  schema?: ColumnSchema[]
  error?: string
}

export interface BoardConnector {
  /** Test connectivity and return basic info */
  testConnection(): Promise<ConnectorTestResult>

  /** Discover table/resource schema */
  discoverSchema(): Promise<ColumnSchema[]>

  /** Fetch data as row arrays */
  fetchData(query: string): Promise<ConnectorFetchResult>

  /** Clean up resources (close connections, pools) */
  dispose(): Promise<void>
}

export type ConnectorConfig = Record<string, unknown>

import { FileConnector } from './file-connector'
import { SnowflakeConnector } from './snowflake-connector'
import { DatabricksConnector } from './databricks-connector'
import { SqlConnector } from './sql-connector'
import { McpConnector } from './mcp-connector'

/** Factory to create a connector for a given source type */
export function createConnector(
  sourceType: string,
  config: ConnectorConfig,
  query: string
): BoardConnector {
  switch (sourceType) {
    case 'file':
      return new FileConnector(config, query)
    case 'snowflake':
      return new SnowflakeConnector(config, query)
    case 'databricks':
      return new DatabricksConnector(config, query)
    case 'sql':
      return new SqlConnector(config, query)
    case 'mcp':
      return new McpConnector(config, query)
    default:
      throw new Error(`Unknown connector type: ${sourceType}`)
  }
}
