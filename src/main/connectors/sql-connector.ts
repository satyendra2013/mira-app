/**
 * Generic SQL connector — PostgreSQL, MySQL, MSSQL via knex query builder.
 * Creates a fresh knex instance per query and destroys it after to avoid leaking connections.
 */

import knex, { type Knex } from 'knex'
import type { ColumnSchema } from '../../shared/board-types'
import type {
  BoardConnector,
  ConnectorConfig,
  ConnectorFetchResult,
  ConnectorTestResult,
} from './connector-interface'

export class SqlConnector implements BoardConnector {
  private readonly config: ConnectorConfig
  private readonly defaultQuery: string

  constructor(config: ConnectorConfig, query: string) {
    this.config = config
    this.defaultQuery = query
  }

  async testConnection(): Promise<ConnectorTestResult> {
    if (!this.config.connectionString && !this.config.host) {
      return { ok: false, error: 'Missing required field: connectionString or host' }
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
      const wrapped = `SELECT * FROM (${this.defaultQuery}) AS _schema_discovery LIMIT 100`
      const result = await this.executeQuery(wrapped)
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
    // Each executeQuery manages its own knex lifecycle
  }

  private createKnex(): Knex {
    const client = (this.config.client as string) || 'pg'
    return knex({
      client,
      connection: (this.config.connectionString as string) || {
        host: this.config.host as string,
        port: Number(this.config.port) || undefined,
        user: this.config.user as string,
        password: this.config.password as string,
        database: this.config.database as string,
      },
    })
  }

  private async executeQuery(sql: string): Promise<ConnectorFetchResult> {
    const db = this.createKnex()

    try {
      const result = await db.raw(sql)
      const rows = extractRows(result)

      if (!rows || rows.length === 0) {
        return { columns: [], rows: [], rowCount: 0 }
      }

      const columns = Object.keys(rows[0])
      const data = rows.map((row) => columns.map((col) => row[col] ?? null))
      return { columns, rows: data, rowCount: data.length }
    } finally {
      await db.destroy()
    }
  }
}

/** Different knex drivers return results in different shapes — normalize them. */
function extractRows(result: unknown): Record<string, unknown>[] {
  if (Array.isArray(result)) return (result[0] as Record<string, unknown>[]) ?? result
  if (result && typeof result === 'object' && 'rows' in result)
    return (result as { rows: Record<string, unknown>[] }).rows
  return result as Record<string, unknown>[]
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
