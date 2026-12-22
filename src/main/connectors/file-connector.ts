/**
 * File connector for CSV and JSON data sources.
 * Reads files from the local filesystem and parses them into row-columnar format.
 */

import * as fs from 'fs'
import * as path from 'path'
import type { ColumnSchema } from '../../shared/board-types'
import type {
  BoardConnector,
  ConnectorConfig,
  ConnectorFetchResult,
  ConnectorTestResult,
} from './connector-interface'

export class FileConnector implements BoardConnector {
  private filePath: string

  constructor(config: ConnectorConfig, _query: string) {
    this.filePath = (config.filePath as string) || (config.path as string) || ''
  }

  async testConnection(): Promise<ConnectorTestResult> {
    if (!this.filePath) {
      return { ok: false, error: 'No file path specified' }
    }
    if (!fs.existsSync(this.filePath)) {
      return { ok: false, error: `File not found: ${this.filePath}` }
    }
    const data = this.readFile()
    const schema = this.inferSchema(data.columns, data.rows)
    return { ok: true, rowCount: data.rowCount, schema }
  }

  async discoverSchema(): Promise<ColumnSchema[]> {
    const data = this.readFile()
    return this.inferSchema(data.columns, data.rows)
  }

  async fetchData(_query: string): Promise<ConnectorFetchResult> {
    return this.readFile()
  }

  async dispose(): Promise<void> {
    // No resources to clean up
  }

  private readFile(): ConnectorFetchResult {
    const ext = path.extname(this.filePath).toLowerCase()
    const content = fs.readFileSync(this.filePath, 'utf-8')

    if (ext === '.csv' || ext === '.tsv') {
      return this.parseCsv(content, ext === '.tsv' ? '\t' : ',')
    } else if (ext === '.json') {
      return this.parseJson(content)
    } else {
      throw new Error(`Unsupported file type: ${ext}. Supported: .csv, .tsv, .json`)
    }
  }

  private parseCsv(content: string, delimiter: string): ConnectorFetchResult {
    const lines = content.split('\n').filter((l) => l.trim())
    if (lines.length === 0) {
      return { columns: [], rows: [], rowCount: 0 }
    }

    const columns = this.parseCsvLine(lines[0], delimiter)
    const rows: unknown[][] = []

    for (let i = 1; i < lines.length; i++) {
      const values = this.parseCsvLine(lines[i], delimiter)
      const row: unknown[] = columns.map((_, colIdx) => {
        const raw = values[colIdx] ?? ''
        return this.coerceValue(raw)
      })
      rows.push(row)
    }

    return { columns, rows, rowCount: rows.length }
  }

  private parseCsvLine(line: string, delimiter: string): string[] {
    const result: string[] = []
    let current = ''
    let inQuotes = false

    for (let i = 0; i < line.length; i++) {
      const char = line[i]
      if (inQuotes) {
        if (char === '"') {
          if (i + 1 < line.length && line[i + 1] === '"') {
            current += '"'
            i++
          } else {
            inQuotes = false
          }
        } else {
          current += char
        }
      } else if (char === '"') {
        inQuotes = true
      } else if (char === delimiter) {
        result.push(current.trim())
        current = ''
      } else {
        current += char
      }
    }
    result.push(current.trim())
    return result
  }

  private parseJson(content: string): ConnectorFetchResult {
    const parsed = JSON.parse(content)
    let records: Record<string, unknown>[]

    if (Array.isArray(parsed)) {
      records = parsed
    } else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.data)) {
      records = parsed.data
    } else if (parsed && typeof parsed === 'object') {
      records = [parsed]
    } else {
      throw new Error('JSON must be an array of objects or an object with a "data" array')
    }

    if (records.length === 0) {
      return { columns: [], rows: [], rowCount: 0 }
    }

    // Gather all unique keys across records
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

  private coerceValue(raw: string): unknown {
    if (raw === '' || raw === 'null' || raw === 'NULL') return null
    if (raw === 'true' || raw === 'TRUE') return true
    if (raw === 'false' || raw === 'FALSE') return false
    const num = Number(raw)
    if (!isNaN(num) && raw.trim() !== '') return num
    return raw
  }

  private inferSchema(columns: string[], rows: unknown[][]): ColumnSchema[] {
    return columns.map((name, colIdx) => {
      const sample = rows
        .slice(0, 100)
        .map((r) => r[colIdx])
        .filter((v) => v != null)
      let colType: ColumnSchema['type'] = 'string'

      if (sample.length > 0) {
        const allNumbers = sample.every((v) => typeof v === 'number')
        const allBooleans = sample.every((v) => typeof v === 'boolean')
        const allDates = sample.every((v) => {
          if (typeof v !== 'string') return false
          const d = Date.parse(v)
          return !isNaN(d) && v.length >= 8
        })

        if (allBooleans) colType = 'boolean'
        else if (allNumbers) colType = 'number'
        else if (allDates) colType = 'date'
      }

      return { name, type: colType }
    })
  }
}
