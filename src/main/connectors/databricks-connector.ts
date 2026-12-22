/**
 * Databricks SQL connector — connects to Databricks SQL Warehouse via @databricks/sql.
 * Opens a session per query execution for isolation.
 */

import { DBSQLClient } from '@databricks/sql'
import type { ColumnSchema } from '../../shared/board-types'
import type {
  BoardConnector,
  ConnectorConfig,
  ConnectorFetchResult,
  ConnectorTestResult,
} from './connector-interface'

export class DatabricksConnector implements BoardConnector {
  private readonly config: ConnectorConfig
  private readonly defaultQuery: string

  constructor(config: ConnectorConfig, query: string) {
    this.config = config
    this.defaultQuery = query
  }

  async testConnection(): Promise<ConnectorTestResult> {
    if (!this.config.host) {
      return { ok: false, error: 'Missing required field: host' }
    }
    if (!this.config.httpPath) {
      return { ok: false, error: 'Missing required field: httpPath (SQL Warehouse path)' }
    }

    try {
      const result = await this.executeQuery('SELECT 1 AS ok')
      return { ok: true, rowCount: result.rowCount }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  async discoverSchema(): Promise<ColumnSchema[]> {
    if (!this.defaultQuery) return []

    try {
      const result = await this.executeQuery(`${this.defaultQuery} LIMIT 100`)
      return result.columns.map((name, idx) => ({
        name,
        type: inferColumnType(result.rows.map((r) => r[idx])),
      }))
    } catch {
      return []
    }
  }

  async fetchData(query: string): Promise<ConnectorFetchResult> {
    return this.executeQuery(query || this.defaultQuery)
  }

  async dispose(): Promise<void> {
    // Each executeQuery manages its own client lifecycle
  }

  private async executeQuery(sql: string): Promise<ConnectorFetchResult> {
    const client = new DBSQLClient()
    await client.connect({
      host: this.config.host as string,
      path: this.config.httpPath as string,
      token: this.config.token as string,
    })

    try {
      const session = await client.openSession()
      const operation = await session.executeStatement(sql)
      const resultSet = await operation.fetchAll()
      await operation.close()
      await session.close()

      if (!resultSet || resultSet.length === 0) {
        return { columns: [], rows: [], rowCount: 0 }
      }

      const columns = Object.keys(resultSet[0] as Record<string, unknown>)
      const rows = (resultSet as Record<string, unknown>[]).map((row) =>
        columns.map((col) => row[col] ?? null)
      )

      return { columns, rows, rowCount: rows.length }
    } finally {
      await client.close()
    }
  }
}

function inferColumnType(samples: unknown[]): ColumnSchema['type'] {
  const nonNull = samples.filter((v) => v != null)
  if (nonNull.length === 0) return 'string'
  if (nonNull.every((v) => typeof v === 'number' || !Number.isNaN(Number(v)))) return 'number'
  if (nonNull.every((v) => typeof v === 'boolean' || v === 'true' || v === 'false'))
    return 'boolean'
  if (
    nonNull.every((v) => {
      const s = `${v as string | number}`
      return !Number.isNaN(Date.parse(s)) && s.length >= 8
    })
  )
    return 'date'
  return 'string'
}
