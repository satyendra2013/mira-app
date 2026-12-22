/**
 * Snowflake connector — connects to Snowflake data warehouse via snowflake-sdk.
 * Uses connection pooling pattern: create → connect → execute → destroy.
 */

import snowflake from 'snowflake-sdk'
import type { ColumnSchema } from '../../shared/board-types'
import type {
  BoardConnector,
  ConnectorConfig,
  ConnectorFetchResult,
  ConnectorTestResult,
} from './connector-interface'

// Disable ocsp checks in dev — snowflake-sdk does this by default
snowflake.configure({ logLevel: 'ERROR' })

function rowsToResult(rows: Record<string, unknown>[] | undefined): ConnectorFetchResult {
  if (!rows || rows.length === 0) return { columns: [], rows: [], rowCount: 0 }
  const columns = Object.keys(rows[0])
  const data = rows.map((row) => columns.map((col) => row[col] ?? null))
  return { columns, rows: data, rowCount: data.length }
}

export class SnowflakeConnector implements BoardConnector {
  private readonly config: ConnectorConfig
  private readonly defaultQuery: string

  constructor(config: ConnectorConfig, query: string) {
    this.config = config
    this.defaultQuery = query
  }

  async testConnection(): Promise<ConnectorTestResult> {
    if (!this.config.account) {
      return { ok: false, error: 'Missing required field: account' }
    }

    try {
      const rows = await this.executeQuery('SELECT 1 AS ok')
      return { ok: true, rowCount: rows.rowCount }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  async discoverSchema(): Promise<ColumnSchema[]> {
    if (!this.defaultQuery) return []

    try {
      const describeQuery = this.defaultQuery.trim().toUpperCase().startsWith('SELECT')
        ? `DESCRIBE RESULT (${this.defaultQuery})`
        : `DESCRIBE TABLE ${this.defaultQuery}`

      const result = await this.executeQuery(describeQuery)
      return result.rows.map((row) => ({
        name: String(row[0]),
        type: this.mapSnowflakeType(String(row[1])),
      }))
    } catch {
      // Fallback: fetch first row and infer
      const result = await this.executeQuery(`${this.defaultQuery} LIMIT 1`)
      return result.columns.map((name) => ({ name, type: 'string' }))
    }
  }

  async fetchData(query: string): Promise<ConnectorFetchResult> {
    return this.executeQuery(query || this.defaultQuery)
  }

  async dispose(): Promise<void> {
    // Each executeQuery creates and destroys its own connection
  }

  private async executeQuery(sql: string): Promise<ConnectorFetchResult> {
    const conn = await this.createConnection()
    return this.runStatement(conn, sql)
  }

  private createConnection(): Promise<snowflake.Connection> {
    return new Promise((resolve, reject) => {
      const connection = snowflake.createConnection({
        account: this.config.account as string,
        username: this.config.username as string,
        password: this.config.password as string,
        warehouse: this.config.warehouse as string,
        database: this.config.database as string,
        schema: this.config.schema as string,
        role: (this.config.role as string) || undefined,
        authenticator: (this.config.authenticator as string) || undefined,
      })
      connection.connect((err) => {
        if (err) return reject(err)
        resolve(connection)
      })
    })
  }

  private runStatement(
    connection: snowflake.Connection,
    sql: string
  ): Promise<ConnectorFetchResult> {
    return new Promise((resolve, reject) => {
      connection.execute({
        sqlText: sql,
        complete: (err, _stmt, rows) => {
          connection.destroy(() => {})
          if (err) return reject(err)
          resolve(rowsToResult(rows))
        },
      })
    })
  }

  private mapSnowflakeType(sfType: string): ColumnSchema['type'] {
    const t = sfType.toUpperCase()
    if (
      t.includes('NUMBER') ||
      t.includes('INT') ||
      t.includes('FLOAT') ||
      t.includes('DOUBLE') ||
      t.includes('DECIMAL')
    ) {
      return 'number'
    }
    if (t.includes('BOOLEAN')) return 'boolean'
    if (t.includes('DATE') || t.includes('TIME') || t.includes('TIMESTAMP')) return 'date'
    if (t.includes('VARIANT') || t.includes('OBJECT') || t.includes('ARRAY')) return 'json'
    return 'string'
  }
}
