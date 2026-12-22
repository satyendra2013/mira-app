/**
 * Board Cache Manager — DuckDB-based analytical data cache.
 *
 * Provides three cache modes per the plan:
 * - Full Cache: persistent DuckDB on disk (encrypted at rest concept — handled by OS)
 * - Schema-Only: in-memory DuckDB, only schema metadata persisted to SQLite
 * - Zero Cache: no DuckDB, queries go directly to source on each render
 *
 * Uses @duckdb/node-api for in-process columnar analytics.
 */

import { DuckDBInstance, DuckDBConnection } from '@duckdb/node-api'
import * as path from 'path'
import * as fs from 'fs'
import { app } from 'electron'
import type { ColumnSchema, CacheMode } from '../shared/board-types'
import { log } from './logger'

export interface CacheQueryResult {
  columns: string[]
  rows: unknown[][]
  rowCount: number
}

export interface CacheMeta {
  sourceId: string
  boardId: string
  alias: string
  rowCount: number
  refreshedAt: number
  durationMs: number
  schema: ColumnSchema[]
}

export class BoardCacheManager {
  private fullInstance: DuckDBInstance | null = null
  private fullConn: DuckDBConnection | null = null
  private memInstance: DuckDBInstance | null = null
  private memConn: DuckDBConnection | null = null
  private cachePath: string
  private initialized = false

  constructor() {
    const userDataPath =
      app?.getPath('userData') ?? path.join(process.env.HOME || '', '.config', 'MIRA')
    this.cachePath = path.join(userDataPath, 'board_cache.duckdb')
  }

  async initialize(): Promise<void> {
    if (this.initialized) return

    // Full cache: persistent DuckDB on disk
    const cacheDir = path.dirname(this.cachePath)
    if (!fs.existsSync(cacheDir)) {
      fs.mkdirSync(cacheDir, { recursive: true })
    }
    this.fullInstance = await DuckDBInstance.create(this.cachePath)
    this.fullConn = await this.fullInstance.connect()

    // Create metadata table if not exists
    await this.fullConn.run(`
      CREATE TABLE IF NOT EXISTS _cache_meta (
        source_id     VARCHAR PRIMARY KEY,
        board_id      VARCHAR NOT NULL,
        alias         VARCHAR NOT NULL,
        row_count     INTEGER,
        refreshed_at  BIGINT,
        duration_ms   INTEGER,
        schema_json   VARCHAR
      )
    `)

    // Schema-only / in-memory: ephemeral DuckDB (no disk writes)
    this.memInstance = await DuckDBInstance.create(':memory:')
    this.memConn = await this.memInstance.connect()

    this.initialized = true
    log.info('BoardCacheManager initialized', { cachePath: this.cachePath })
  }

  private getConn(cacheMode: CacheMode): DuckDBConnection {
    if (cacheMode === 'full') {
      if (!this.fullConn) throw new Error('Full cache not initialized')
      return this.fullConn
    }
    // schema-only and zero both use memory (zero won't call this in practice)
    if (!this.memConn) throw new Error('Memory cache not initialized')
    return this.memConn
  }

  /** Build the table name for a source within a board */
  tableName(boardId: string, alias: string): string {
    // Sanitize to prevent SQL injection — only allow alphanumeric + underscore
    const safeBoardId = boardId.replace(/[^a-zA-Z0-9_]/g, '_')
    const safeAlias = alias.replace(/[^a-zA-Z0-9_]/g, '_')
    return `src_${safeBoardId}_${safeAlias}`
  }

  /** Escape a string value for safe SQL interpolation */
  private esc(val: string): string {
    return val.replace(/'/g, "''").replace(/\\/g, '\\\\')
  }

  /**
   * Ingest data into the cache (Full or Schema-Only mode).
   * Drops and recreates the table with new data.
   */
  async ingest(
    boardId: string,
    sourceId: string,
    alias: string,
    columns: string[],
    rows: unknown[][],
    cacheMode: CacheMode
  ): Promise<void> {
    if (cacheMode === 'zero') return
    await this.initialize()

    const start = Date.now()
    const conn = this.getConn(cacheMode)
    const tbl = this.tableName(boardId, alias)

    // Drop existing table
    await conn.run(`DROP TABLE IF EXISTS "${tbl}"`)

    if (rows.length === 0 || columns.length === 0) {
      log.info(`BoardCache: empty data for ${tbl}, skipping table creation`)
      return
    }

    // Infer column types from data
    const colDefs = columns.map((col, colIdx) => {
      const safeCol = col.replace(/[^a-zA-Z0-9_]/g, '_')
      const sample = rows
        .slice(0, 100)
        .map((r) => r[colIdx])
        .filter((v) => v != null)
      let duckType = 'VARCHAR'
      if (sample.length > 0) {
        if (sample.every((v) => typeof v === 'number')) {
          duckType = sample.every((v) => Number.isInteger(v as number)) ? 'BIGINT' : 'DOUBLE'
        } else if (sample.every((v) => typeof v === 'boolean')) {
          duckType = 'BOOLEAN'
        }
      }
      return `"${safeCol}" ${duckType}`
    })

    await conn.run(`CREATE TABLE "${tbl}" (${colDefs.join(', ')})`)

    // Insert data in batches of 1000
    const batchSize = 1000
    for (let i = 0; i < rows.length; i += batchSize) {
      const batch = rows.slice(i, i + batchSize)
      const valueSets = batch.map((row) => {
        const vals = row.map((v) => {
          if (v === null || v === undefined) return 'NULL'
          if (typeof v === 'number') return String(v)
          if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
          // Escape single quotes for string values
          return `'${String(v).replace(/'/g, "''")}'`
        })
        return `(${vals.join(', ')})`
      })
      await conn.run(`INSERT INTO "${tbl}" VALUES ${valueSets.join(', ')}`)
    }

    const durationMs = Date.now() - start
    const schema: ColumnSchema[] = columns.map((name, i) => {
      const sample = rows
        .slice(0, 100)
        .map((r) => r[i])
        .filter((v) => v != null)
      let type: ColumnSchema['type'] = 'string'
      if (sample.every((v) => typeof v === 'number')) type = 'number'
      else if (sample.every((v) => typeof v === 'boolean')) type = 'boolean'
      return { name, type }
    })

    // Update metadata (full cache only — metadata table is in full DB)
    if (cacheMode === 'full') {
      await conn.run(`
        INSERT OR REPLACE INTO _cache_meta
        VALUES ('${this.esc(sourceId)}', '${this.esc(boardId)}', '${this.esc(alias)}', ${rows.length}, ${Date.now()}, ${durationMs}, '${this.esc(JSON.stringify(schema))}')
      `)
    }

    log.info(
      `BoardCache: ingested ${rows.length} rows into ${tbl} in ${durationMs}ms (${cacheMode})`
    )
  }

  /**
   * Ingest a CSV file directly using DuckDB's read_csv_auto.
   */
  async ingestFile(
    boardId: string,
    sourceId: string,
    alias: string,
    filePath: string,
    cacheMode: CacheMode
  ): Promise<void> {
    if (cacheMode === 'zero') return
    await this.initialize()

    const start = Date.now()
    const conn = this.getConn(cacheMode)
    const tbl = this.tableName(boardId, alias)

    await conn.run(`DROP TABLE IF EXISTS "${tbl}"`)

    const ext = path.extname(filePath).toLowerCase()
    let readFn: string
    if (ext === '.csv' || ext === '.tsv') {
      readFn = `read_csv_auto('${filePath.replace(/'/g, "''")}')`
    } else if (ext === '.json') {
      readFn = `read_json_auto('${filePath.replace(/'/g, "''")}')`
    } else if (ext === '.parquet') {
      readFn = `read_parquet('${filePath.replace(/'/g, "''")}')`
    } else {
      throw new Error(`Unsupported file type: ${ext}`)
    }

    await conn.run(`CREATE TABLE "${tbl}" AS SELECT * FROM ${readFn}`)

    // Get row count
    const countResult = await conn.run(`SELECT COUNT(*) as cnt FROM "${tbl}"`)
    const countRows = await countResult.getRows()
    const rowCount = Number(countRows[0]?.[0] ?? 0)

    const durationMs = Date.now() - start

    // Discover schema
    const schema = await this.getTableSchema(conn, tbl)

    if (cacheMode === 'full') {
      await conn.run(`
        INSERT OR REPLACE INTO _cache_meta
        VALUES ('${this.esc(sourceId)}', '${this.esc(boardId)}', '${this.esc(alias)}', ${rowCount}, ${Date.now()}, ${durationMs}, '${this.esc(JSON.stringify(schema))}')
      `)
    }

    log.info(
      `BoardCache: ingested file ${filePath} into ${tbl} (${rowCount} rows, ${durationMs}ms, ${cacheMode})`
    )
  }

  /**
   * Execute a SQL query against the cache.
   */
  async query(boardId: string, sql: string, cacheMode: CacheMode): Promise<CacheQueryResult> {
    if (cacheMode === 'zero') {
      return { columns: [], rows: [], rowCount: 0 }
    }
    await this.initialize()

    // Replace {boardId} placeholder with the actual sanitized board ID
    const safeBoardId = boardId.replace(/[^a-zA-Z0-9_]/g, '_')
    let cleanSql = sql.replace(/\{boardId\}/g, safeBoardId)
    // Replace any unresolved {{filter:...}} placeholders with NULL to avoid syntax errors
    cleanSql = cleanSql.replace(/\{\{filter:[^}]+\}\}/g, 'NULL')
    // Ensure src_ table references are properly quoted
    cleanSql = cleanSql.replace(
      /(\bFROM\b|\bJOIN\b)\s+(?!")(?=src_)(src_[a-zA-Z0-9_]+)/gi,
      '$1 "$2"'
    )

    const conn = this.getConn(cacheMode)
    const result = await conn.run(cleanSql)
    const columns = result.columnNames()
    const rows = await result.getRows()

    // Convert DuckDB values to plain JS — must happen before IPC serialization
    const plainRows = rows.map((row) =>
      row.map((v) => {
        if (v === null || v === undefined) return null
        if (typeof v === 'bigint') return Number(v)
        // DuckDB date/timestamp objects lose their prototype over IPC — serialize to ISO string here
        if (v instanceof Date) return v.toISOString().slice(0, 10)
        // DuckDB node-api returns Date32/Timestamp as objects with a .toString() or numeric value
        if (typeof v === 'object') {
          const vObj = v as unknown as Record<string, unknown>
          // DuckDB Date32: has numeric valueOf (days since epoch)
          if (typeof vObj['toString'] === 'function') {
            const str = vObj['toString']()
            // Looks like a date string YYYY-MM-DD or ISO timestamp
            if (typeof str === 'string' && /^\d{4}-\d{2}-\d{2}/.test(str)) return str
          }
          // Fallback: epoch days → ISO date (DuckDB Date32 stores days since 1970-01-01)
          const num = Number(v)
          if (!Number.isNaN(num) && num > 0 && num < 100000) {
            const d = new Date(num * 86400000)
            return d.toISOString().slice(0, 10)
          }
        }
        return v
      })
    )

    return { columns, rows: plainRows, rowCount: plainRows.length }
  }

  /**
   * Get schema for a cached source table.
   */
  async schema(boardId: string, alias: string, cacheMode: CacheMode): Promise<ColumnSchema[]> {
    if (cacheMode === 'zero') return []
    await this.initialize()

    const conn = this.getConn(cacheMode)
    const tbl = this.tableName(boardId, alias)

    return this.getTableSchema(conn, tbl)
  }

  /**
   * Drop all tables for a board.
   */
  async dropBoard(boardId: string): Promise<void> {
    await this.initialize()
    const safeBoardId = boardId.replace(/[^a-zA-Z0-9_]/g, '_')
    const prefix = `src_${safeBoardId}_`

    for (const conn of [this.fullConn, this.memConn]) {
      if (!conn) continue
      const result = await conn.run(
        `SELECT table_name FROM information_schema.tables WHERE table_name LIKE '${prefix}%'`
      )
      const tableRows = await result.getRows()
      for (const row of tableRows) {
        const tableName = String(row[0])
        await conn.run(`DROP TABLE IF EXISTS "${tableName}"`)
      }
    }

    // Remove metadata entries
    if (this.fullConn) {
      await this.fullConn.run(`DELETE FROM _cache_meta WHERE board_id = '${boardId}'`)
    }
  }

  /**
   * Get the on-disk size of the DuckDB cache file in bytes.
   */
  async getDiskSize(): Promise<number> {
    try {
      const stat = fs.statSync(this.cachePath)
      return stat.size
    } catch {
      return 0
    }
  }

  /**
   * Get metadata for a cached source.
   */
  async getMeta(sourceId: string): Promise<CacheMeta | null> {
    await this.initialize()
    if (!this.fullConn) return null

    const result = await this.fullConn.run(
      `SELECT source_id, board_id, alias, row_count, refreshed_at, duration_ms, schema_json
       FROM _cache_meta WHERE source_id = '${sourceId}'`
    )
    const rows = await result.getRows()
    if (rows.length === 0) return null

    const row = rows[0]
    return {
      sourceId: String(row[0]),
      boardId: String(row[1]),
      alias: String(row[2]),
      rowCount: Number(row[3]),
      refreshedAt: Number(row[4]),
      durationMs: Number(row[5]),
      schema: JSON.parse(String(row[6] || '[]')),
    }
  }

  /**
   * Check if a table exists in the cache.
   */
  async hasTable(boardId: string, alias: string, cacheMode: CacheMode): Promise<boolean> {
    if (cacheMode === 'zero') return false
    await this.initialize()
    const conn = this.getConn(cacheMode)
    const tbl = this.tableName(boardId, alias)

    const result = await conn.run(
      `SELECT COUNT(*) FROM information_schema.tables WHERE table_name = '${tbl}' AND table_schema = 'main'`
    )
    const rows = await result.getRows()
    return Number(rows[0]?.[0] ?? 0) > 0
  }

  private async getTableSchema(conn: DuckDBConnection, tableName: string): Promise<ColumnSchema[]> {
    const result = await conn.run(
      `SELECT column_name, data_type FROM information_schema.columns WHERE table_name = '${tableName}' ORDER BY ordinal_position`
    )
    const rows = await result.getRows()
    return rows.map((row) => ({
      name: String(row[0]),
      type: this.mapDuckDBType(String(row[1])),
    }))
  }

  private mapDuckDBType(duckType: string): ColumnSchema['type'] {
    const t = duckType.toUpperCase()
    if (
      [
        'INTEGER',
        'BIGINT',
        'SMALLINT',
        'TINYINT',
        'FLOAT',
        'DOUBLE',
        'DECIMAL',
        'NUMERIC',
        'HUGEINT',
        'UINTEGER',
        'UBIGINT',
        'USMALLINT',
        'UTINYINT',
      ].includes(t)
    ) {
      return 'number'
    }
    if (['BOOLEAN', 'BOOL'].includes(t)) return 'boolean'
    if (
      [
        'DATE',
        'TIMESTAMP',
        'TIMESTAMP WITH TIME ZONE',
        'TIMESTAMPTZ',
        'TIMESTAMP_S',
        'TIMESTAMP_MS',
        'TIMESTAMP_NS',
      ].includes(t)
    ) {
      return 'date'
    }
    if (t === 'JSON') return 'json'
    return 'string'
  }

  async dispose(): Promise<void> {
    if (this.fullConn) {
      this.fullConn.closeSync()
      this.fullConn = null
    }
    if (this.memConn) {
      this.memConn.closeSync()
      this.memConn = null
    }
    this.fullInstance = null
    this.memInstance = null
    this.initialized = false
    log.info('BoardCacheManager disposed')
  }
}
