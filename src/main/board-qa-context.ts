/**
 * Board Q&A Context Builder.
 *
 * Builds the context string and system prompt additions for Q&A sessions
 * bound to a board. Injected into the NAE/RLM engine via the existing
 * sendQuery context parameter.
 *
 * The context includes:
 * - Board schema (column names, types, stats per source)
 * - Panel specs (what charts exist, their SQL queries)
 * - Active global filters
 * - Pre-fetched panel data as CSV snapshots so the LLM can answer
 *   without needing code_interpreter or duckdb access.
 */

import type { DatabaseManager } from './db'
import type { BoardCacheManager } from './board-cache'
import type { Board, BoardSource, ColumnSchema } from '../shared/board-types'
import { log } from './logger'

const QA_INSTRUCTIONS = [
  '=== Instructions for Board Q&A ===',
  'You are answering questions about the data shown on this board.',
  'The actual data from each panel is provided below as CSV tables — use it directly to answer questions.',
  'Do NOT use code_interpreter, do NOT try to import duckdb or read files. All data you need is in this context.',
  'For “Why” questions, reason over the data: compare segments, identify trends, spot anomalies.',
  'Always explain your reasoning and cite which panel/data you used.',
  'Format numbers with appropriate precision (e.g., €4.2M, 67.3%, +12.1%).',
  '',
].join('\n')

function buildQAHeader(board: Board): string {
  const lines = [`=== Board: ${board.name} ===`]
  if (board.description) lines.push(board.description)
  lines.push('')
  return lines.join('\n')
}

function buildQASourceSection(
  sources: BoardSource[],
  cache: BoardCacheManager,
  boardId: string
): string {
  const lines = ['=== Data Source Schema ===', '']
  for (const source of sources) {
    const tbl = cache.tableName(boardId, source.alias)
    lines.push(`Source: ${source.alias} (DuckDB table: "${tbl}", type: ${source.sourceType})`)
    if (source.schemaHint && source.schemaHint.length > 0) {
      lines.push('  Columns: ' + source.schemaHint.map((c) => `${c.name} (${c.type})`).join(', '))
    }
    lines.push('')
  }
  return lines.join('\n')
}

function buildQAFilterSection(board: Board): string {
  if (!board.spec.globalFilters || board.spec.globalFilters.length === 0) return ''
  const lines = ['=== Global Filters ===']
  for (const filter of board.spec.globalFilters) {
    lines.push(`  - ${filter.column} (${filter.type}, source: ${filter.sourceAlias})`)
  }
  lines.push('')
  return lines.join('\n')
}

/** Render a query result as a compact CSV string (max 200 rows). */
function resultToCsv(columns: string[], rows: unknown[][], maxRows = 200): string {
  const header = columns.join(',')
  const dataRows = rows.slice(0, maxRows).map((row) =>
    row
      .map((v) => {
        if (v == null) return ''
        const s = String(v)
        return s.includes(',') || s.includes('"') || s.includes('\n')
          ? `"${s.replace(/"/g, '""')}"`
          : s
      })
      .join(',')
  )
  const lines = [header, ...dataRows]
  if (rows.length > maxRows) lines.push(`... (${rows.length - maxRows} more rows omitted)`)
  return lines.join('\n')
}

/** Build a panel data section with pre-fetched CSV results. */
function buildQAPanelDataSection(
  board: Board,
  panelData: Map<string, { columns: string[]; rows: unknown[][] }>
): string {
  if (board.spec.panels.length === 0) return ''
  const lines = ['=== Panel Data (current values) ===']
  for (const panel of board.spec.panels) {
    if (panel.type === 'markdown') continue
    lines.push(`--- ${panel.title} (${panel.type}) ---`)
    if (panel.explanation) lines.push(`Purpose: ${panel.explanation}`)
    const result = panelData.get(panel.id)
    if (result && result.rows.length > 0) {
      lines.push(resultToCsv(result.columns, result.rows))
    } else {
      lines.push('(no data available)')
    }
    lines.push('')
  }
  return lines.join('\n')
}

export interface BoardQAContext {
  /** System prompt addition describing the board and its data */
  contextString: string
  /** Available DuckDB table names for SQL generation */
  tableNames: string[]
  /** Board being queried */
  board: Board
  /** Sources with schema */
  sources: BoardSource[]
}

/**
 * Build a context string for board Q&A with pre-fetched panel data.
 * This is injected into the AI engine so it can answer questions from
 * the actual data without needing code_interpreter or DuckDB access.
 */
export async function buildBoardQAContext(
  db: DatabaseManager,
  cache: BoardCacheManager,
  boardId: string
): Promise<BoardQAContext | null> {
  const board = db.getBoard(boardId)
  if (!board) {
    log.warn(`buildBoardQAContext: board ${boardId} not found`)
    return null
  }

  const sources = db.listBoardSources(boardId)
  const tableNames = sources.map((s) => cache.tableName(boardId, s.alias))

  // Pre-fetch panel data (best-effort — skip panels that fail)
  const panelData = new Map<string, { columns: string[]; rows: unknown[][] }>()
  const firstSource = sources[0]
  const cacheMode = firstSource?.cacheMode ?? 'full'
  for (const panel of board.spec.panels) {
    if (!panel.query || panel.type === 'markdown') continue
    try {
      // Strip {{filter:xxx}} placeholders — pass-through as NULL so queries work
      const sql = panel.query.replace(/\{\{filter:[^}]+\}\}/g, 'NULL')
      const result = await cache.query(boardId, sql, cacheMode)
      if (result.rows.length > 0) {
        panelData.set(panel.id, { columns: result.columns, rows: result.rows })
      }
    } catch (e) {
      log.warn(`buildBoardQAContext: failed to fetch panel ${panel.id}:`, e)
    }
  }

  const contextString = [
    buildQAHeader(board),
    buildQASourceSection(sources, cache, boardId),
    buildQAFilterSection(board),
    buildQAPanelDataSection(board, panelData),
    QA_INSTRUCTIONS,
  ]
    .filter(Boolean)
    .join('\n')

  return { contextString, tableNames, board, sources }
}

/**
 * Build a minimal schema description for a source (used in NL → spec pipeline).
 */
export function buildSchemaDescription(columns: ColumnSchema[]): string {
  if (columns.length === 0) return 'No schema available'

  return columns.map((col) => `${col.name} (${col.type})`).join(', ')
}

/**
 * Build the NL → BoardSpec generation prompt.
 * Used when user describes a board in natural language.
 * When `existingSpec` is provided, the prompt clearly signals MODIFICATION mode.
 */
export function buildSpecGenerationPrompt(
  userPrompt: string,
  sources: Array<{ alias: string; tableName: string; schema: ColumnSchema[]; sourceType: string }>,
  existingSpec?: string
): string {
  const isRefinement = !!existingSpec

  const lines: string[] = [
    isRefinement
      ? "You are MIRA's Board Builder. MODIFY the existing BoardSpec below based on the user's change request."
      : "You are MIRA's Board Builder. Generate a BoardSpec JSON from the user's description.",
    '',
  ]

  // When refining, front-load the existing spec and the user's change request so
  // the model clearly understands what already exists before seeing the schema.
  if (isRefinement) {
    lines.push(
      '=== IMPORTANT — Refinement Rules ===',
      '1. Start from the EXISTING spec provided below as your base.',
      '2. Only add, remove, or change panels that the user explicitly requests.',
      '3. Keep every other panel EXACTLY as-is — same id, title, type, query, and config.',
      '4. Preserve all globalFilters that are not mentioned in the change request.',
      '5. Re-output the FULL BoardSpec JSON, not just the changed parts.',
      '',
      '=== Existing Board Spec (your base — modify as instructed) ===',
      existingSpec,
      '',
      '=== User Change Request ===',
      userPrompt,
      ''
    )
  }

  lines.push(
    '=== Available Data Sources ===',
    ...sources.flatMap((source) => {
      const colDesc =
        source.schema.length > 0
          ? `  Columns: ${source.schema.map((c) => c.name + ' (' + c.type + ')').join(', ')}`
          : ''
      return [
        `Source "${source.alias}" (${source.sourceType}):`,
        `  DuckDB table name: "${source.tableName}"`,
        colDesc,
        '',
      ].filter(Boolean)
    }),
    '=== Output Format ===',
    'Return a valid JSON object with this structure:',
    SPEC_TEMPLATE,
    '',
    PANEL_TYPE_NOTES,
    '',
    'IMPORTANT:',
    '- SQL queries should use DuckDB syntax',
    '- Use EXACTLY the DuckDB table names listed above — do NOT invent or guess table names',
    '- Use {{filter:column}} syntax for global filter references in SQL WHERE clauses',
    '- KPI panels: w=3, h=1. Charts: w=6, h=2. Wide charts (table/heatmap/waterfall): w=12, h=2',
    '- Arrange panels on a 12-column grid (x: 0-11)',
    '- Generate panel IDs as "panel_1", "panel_2", etc.',
    '- Always follow the plotlyTrace rules in the Panel Type section above',
    ''
  )

  if (!isRefinement) {
    lines.push('=== User Request ===', userPrompt)
  }

  return lines.join('\n')
}

const SPEC_TEMPLATE = `{
  "panels": [
    {
      "id": "<unique-id>",
      "title": "<human readable title>",
      "type": "kpi" | "line" | "area" | "bar" | "pie" | "donut" | "scatter" | "table" | "heatmap" | "funnel" | "histogram" | "box" | "waterfall" | "markdown",
      "sourceAliases": ["<alias>"],
      "plotlyTrace": { <Plotly trace config — see notes below> },
      "plotlyLayout": { <optional Plotly layout overrides> },
      "kpiConfig": { "metric": "<column>", "format": "number|currency|percent" },
      "query": "<SQL query against the source tables>",
      "queryManuallyEdited": false,
      "explanation": "<why this chart was chosen>"
    }
  ],
  "globalFilters": [
    { "column": "<col>", "sourceAlias": "<alias>", "type": "select|range|date_range", "defaultValue": null }
  ],
  "layout": [
    { "panelId": "<id>", "x": 0, "y": 0, "w": 3, "h": 1 }
  ]
}`

const PANEL_TYPE_NOTES = `=== Panel Type & Plotly Trace Rules ===
- "line"  → plotlyTrace: {"type":"scatter","mode":"lines"}  ("type":"line" is NOT valid Plotly)
- "area"  → plotlyTrace: {"type":"scatter","mode":"lines"}  (fill handled automatically)
- "bar"   → plotlyTrace: {"type":"bar"}
- "pie"   → plotlyTrace: {"type":"pie"}  — use "labels" and "values" fields (NOT x/y)
- "donut" → plotlyTrace: {"type":"pie","hole":0.45}  — use "labels" and "values" fields
- "scatter" → plotlyTrace: {"type":"scatter","mode":"markers"}
- "heatmap" → plotlyTrace: {"type":"heatmap"}  — query must return 3 cols: row_label, col_label, value
- "funnel" → plotlyTrace: {"type":"funnel"}
- "histogram" → plotlyTrace: {"type":"histogram"}  — query returns a single numeric column; use "x" field only
- "box"   → plotlyTrace: {"type":"box"}  — use "y" for the distribution column
- "waterfall" → plotlyTrace: {"type":"waterfall"}  — query returns: label, value; use "x" and "y" fields
- "table" → no plotlyTrace needed; query returns rows/columns displayed as a data grid
- "kpi"   → no plotlyTrace needed; set kpiConfig.metric to the column name and kpiConfig.format
- "markdown" → no query or trace needed; generates an AI executive summary automatically
- plotlyTrace x/y fields MUST be the exact SQL column alias names returned by the query`
