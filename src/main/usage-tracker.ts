/**
 * Usage Tracker — lightweight, non-blocking cost & token metering.
 *
 * Records every LLM interaction into a local SQLite table for
 * cost transparency. Designed to NEVER block the main response flow.
 */

import Database from 'better-sqlite3'
import { app } from 'electron'
import { join } from 'path'
import { v4 as uuidv4 } from 'uuid'
import log from 'electron-log'

// ─── Types ────────────────────────────────────────────────────────────────────

export type UsageFeature = 'chat' | 'workflow' | 'boards' | 'evals' | 'repl' | 'agent' | 'skill'

export interface UsageEvent {
  feature: UsageFeature
  sessionId: string
  provider: string
  modelId: string
  inputTokens: number
  outputTokens: number
  latencyMs: number
}

export interface UsageSummary {
  totalCost: number
  totalQueries: number
  totalTokens: number
  avgCostPerQuery: number
  changeVsPrev: number // % change vs previous same-length period
}

export interface UsageByDimension {
  key: string
  cost: number
  queries: number
  tokens: number
  pct: number
}

export interface DailyTrendPoint {
  date: string // YYYY-MM-DD
  cost: number
  queries: number
  tokens: number
}

export interface SessionCostEntry {
  sessionId: string
  sessionName: string
  date: number
  messages: number
  tokens: number
  cost: number
}

export interface MessageCostEntry {
  timestamp: number
  modelId: string
  inputTokens: number
  outputTokens: number
  cost: number
  latencyMs: number
}

export interface RecentEvent {
  id: string
  timestamp: number
  feature: UsageFeature
  provider: string
  modelId: string
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cost: number
  latencyMs: number
  sessionId: string
}

// ─── Pricing Table ────────────────────────────────────────────────────────────

interface ModelPricing {
  inputPer1m: number
  outputPer1m: number
}

/**
 * Default pricing in USD per 1M tokens.
 * Key format: "provider:model_prefix" — matched by prefix for flexibility.
 */
const DEFAULT_PRICING: Record<string, ModelPricing> = {
  'anthropic:claude-sonnet-4': { inputPer1m: 3.0, outputPer1m: 15.0 },
  'anthropic:claude-3-5-sonnet': { inputPer1m: 3.0, outputPer1m: 15.0 },
  'anthropic:claude-3-5-haiku': { inputPer1m: 0.8, outputPer1m: 4.0 },
  'anthropic:claude-3-opus': { inputPer1m: 15.0, outputPer1m: 75.0 },
  'bedrock:claude-sonnet-4': { inputPer1m: 3.45, outputPer1m: 17.25 },
  'bedrock:claude-3-5-sonnet': { inputPer1m: 3.45, outputPer1m: 17.25 },
  'bedrock:claude-3-5-haiku': { inputPer1m: 0.92, outputPer1m: 4.6 },
  'bedrock:eu.anthropic.claude-sonnet-4': { inputPer1m: 3.45, outputPer1m: 17.25 },
  'bedrock:eu.anthropic.claude-3-5-sonnet': { inputPer1m: 3.45, outputPer1m: 17.25 },
  'bedrock:eu.anthropic.claude-3-5-haiku': { inputPer1m: 0.92, outputPer1m: 4.6 },
  'bedrock:us.anthropic.claude-sonnet-4': { inputPer1m: 3.45, outputPer1m: 17.25 },
  'bedrock:us.anthropic.claude-3-5-sonnet': { inputPer1m: 3.45, outputPer1m: 17.25 },
  'openai:gpt-4o-mini': { inputPer1m: 0.15, outputPer1m: 0.6 },
  'openai:gpt-4o': { inputPer1m: 2.5, outputPer1m: 10.0 },
  'openai:gpt-4-turbo': { inputPer1m: 10.0, outputPer1m: 30.0 },
  'openai:gpt-3.5-turbo': { inputPer1m: 0.5, outputPer1m: 1.5 },
  'ollama:': { inputPer1m: 0.0, outputPer1m: 0.0 },
}

// ─── Usage Tracker Class ──────────────────────────────────────────────────────

export class UsageTracker {
  private db: Database.Database
  private insertStmt!: Database.Statement
  private initialized = false

  constructor() {
    const dbPath = join(app.getPath('userData'), 'mira-usage.db')
    this.db = new Database(dbPath)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('synchronous = NORMAL')
    this.applySchema()
  }

  private applySchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS usage_events (
        id              TEXT PRIMARY KEY,
        timestamp       INTEGER NOT NULL,
        feature         TEXT NOT NULL,
        session_id      TEXT,
        provider        TEXT NOT NULL,
        model_id        TEXT NOT NULL,
        input_tokens    INTEGER NOT NULL,
        output_tokens   INTEGER NOT NULL,
        total_tokens    INTEGER NOT NULL,
        cost_usd        REAL NOT NULL,
        latency_ms      INTEGER
      );

      CREATE INDEX IF NOT EXISTS idx_usage_timestamp ON usage_events(timestamp);
      CREATE INDEX IF NOT EXISTS idx_usage_feature ON usage_events(feature);
      CREATE INDEX IF NOT EXISTS idx_usage_session ON usage_events(session_id);
      CREATE INDEX IF NOT EXISTS idx_usage_provider ON usage_events(provider);
      CREATE INDEX IF NOT EXISTS idx_usage_model ON usage_events(model_id);

      CREATE TABLE IF NOT EXISTS model_pricing (
        provider        TEXT NOT NULL,
        model_id        TEXT NOT NULL,
        input_per_1m    REAL NOT NULL,
        output_per_1m   REAL NOT NULL,
        PRIMARY KEY (provider, model_id)
      );
    `)
    this.insertStmt = this.db.prepare(
      `INSERT INTO usage_events (id, timestamp, feature, session_id, provider, model_id, input_tokens, output_tokens, total_tokens, cost_usd, latency_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    this.initialized = true
    log.info('[UsageTracker] Initialized')
  }

  // ─── Recording (fire-and-forget, never throws) ─────────────────────────────

  /**
   * Record a usage event. This is designed to be called synchronously
   * in the response path — it uses a prepared statement and WAL mode
   * so it completes in <1ms and does not block the response.
   */
  record(event: UsageEvent): void {
    if (!this.initialized) return
    try {
      const cost = this.calculateCost(
        event.provider,
        event.modelId,
        event.inputTokens,
        event.outputTokens
      )
      const totalTokens = event.inputTokens + event.outputTokens
      this.insertStmt.run(
        uuidv4(),
        Date.now(),
        event.feature,
        event.sessionId,
        event.provider,
        event.modelId,
        event.inputTokens,
        event.outputTokens,
        totalTokens,
        cost,
        event.latencyMs
      )
    } catch (err) {
      // Never let tracking errors affect the user experience
      log.warn('[UsageTracker] Failed to record event:', err)
    }
  }

  // ─── Cost Calculation ───────────────────────────────────────────────────────

  private calculateCost(provider: string, modelId: string, input: number, output: number): number {
    const pricing = this.getPricing(provider, modelId)
    return (input * pricing.inputPer1m) / 1_000_000 + (output * pricing.outputPer1m) / 1_000_000
  }

  private getPricing(provider: string, modelId: string): ModelPricing {
    // First check user-configured pricing in DB
    const custom = this.db
      .prepare(
        'SELECT input_per_1m, output_per_1m FROM model_pricing WHERE provider = ? AND model_id = ?'
      )
      .get(provider, modelId) as { input_per_1m: number; output_per_1m: number } | undefined
    if (custom) {
      return { inputPer1m: custom.input_per_1m, outputPer1m: custom.output_per_1m }
    }

    // Fallback: match by prefix from the default pricing table
    const normalizedModel = modelId.toLowerCase()
    for (const [key, pricing] of Object.entries(DEFAULT_PRICING)) {
      const [prov, prefix] = key.split(':')
      if (prov === provider && normalizedModel.includes(prefix)) {
        return pricing
      }
    }

    // Ollama/local = free
    if (provider === 'ollama') {
      return { inputPer1m: 0, outputPer1m: 0 }
    }

    // Unknown model — use a conservative estimate
    log.debug(`[UsageTracker] Unknown pricing for ${provider}:${modelId}, using $3/$15 per 1M`)
    return { inputPer1m: 3.0, outputPer1m: 15.0 }
  }

  // ─── Query Methods ──────────────────────────────────────────────────────────

  getSummary(periodStart: number, periodEnd: number): UsageSummary {
    const row = this.db
      .prepare(
        `SELECT
          COALESCE(SUM(cost_usd), 0) as total_cost,
          COUNT(*) as total_queries,
          COALESCE(SUM(total_tokens), 0) as total_tokens
        FROM usage_events
        WHERE timestamp >= ? AND timestamp < ?`
      )
      .get(periodStart, periodEnd) as {
      total_cost: number
      total_queries: number
      total_tokens: number
    }

    const periodLength = periodEnd - periodStart
    const prevRow = this.db
      .prepare(
        `SELECT COALESCE(SUM(cost_usd), 0) as total_cost
        FROM usage_events
        WHERE timestamp >= ? AND timestamp < ?`
      )
      .get(periodStart - periodLength, periodStart) as { total_cost: number }

    const changeVsPrev =
      prevRow.total_cost > 0
        ? Math.round(((row.total_cost - prevRow.total_cost) / prevRow.total_cost) * 100)
        : 0

    return {
      totalCost: row.total_cost,
      totalQueries: row.total_queries,
      totalTokens: row.total_tokens,
      avgCostPerQuery: row.total_queries > 0 ? row.total_cost / row.total_queries : 0,
      changeVsPrev,
    }
  }

  getDailyTrend(periodStart: number, periodEnd: number): DailyTrendPoint[] {
    const rows = this.db
      .prepare(
        `SELECT
          date(timestamp / 1000, 'unixepoch', 'localtime') as date,
          COALESCE(SUM(cost_usd), 0) as cost,
          COUNT(*) as queries,
          COALESCE(SUM(total_tokens), 0) as tokens
        FROM usage_events
        WHERE timestamp >= ? AND timestamp < ?
        GROUP BY date
        ORDER BY date`
      )
      .all(periodStart, periodEnd) as DailyTrendPoint[]
    return rows
  }

  getByFeature(periodStart: number, periodEnd: number): UsageByDimension[] {
    const rows = this.db
      .prepare(
        `SELECT
          feature as key,
          COALESCE(SUM(cost_usd), 0) as cost,
          COUNT(*) as queries,
          COALESCE(SUM(total_tokens), 0) as tokens
        FROM usage_events
        WHERE timestamp >= ? AND timestamp < ?
        GROUP BY feature
        ORDER BY cost DESC`
      )
      .all(periodStart, periodEnd) as UsageByDimension[]

    const totalCost = rows.reduce((sum, r) => sum + r.cost, 0)
    return rows.map((r) => ({
      ...r,
      pct: totalCost > 0 ? Math.round((r.cost / totalCost) * 100) : 0,
    }))
  }

  getByModel(periodStart: number, periodEnd: number): UsageByDimension[] {
    const rows = this.db
      .prepare(
        `SELECT
          model_id as key,
          COALESCE(SUM(cost_usd), 0) as cost,
          COUNT(*) as queries,
          COALESCE(SUM(total_tokens), 0) as tokens
        FROM usage_events
        WHERE timestamp >= ? AND timestamp < ?
        GROUP BY model_id
        ORDER BY cost DESC`
      )
      .all(periodStart, periodEnd) as UsageByDimension[]

    const totalCost = rows.reduce((sum, r) => sum + r.cost, 0)
    return rows.map((r) => ({
      ...r,
      pct: totalCost > 0 ? Math.round((r.cost / totalCost) * 100) : 0,
    }))
  }

  getTokenSplit(
    periodStart: number,
    periodEnd: number
  ): { date: string; inputTokens: number; outputTokens: number }[] {
    return this.db
      .prepare(
        `SELECT
          date(timestamp / 1000, 'unixepoch', 'localtime') as date,
          COALESCE(SUM(input_tokens), 0) as inputTokens,
          COALESCE(SUM(output_tokens), 0) as outputTokens
        FROM usage_events
        WHERE timestamp >= ? AND timestamp < ?
        GROUP BY date
        ORDER BY date`
      )
      .all(periodStart, periodEnd) as { date: string; inputTokens: number; outputTokens: number }[]
  }

  getSessionCosts(periodStart: number, periodEnd: number, feature?: string): SessionCostEntry[] {
    const whereClause = feature
      ? 'WHERE timestamp >= ? AND timestamp < ? AND feature = ?'
      : 'WHERE timestamp >= ? AND timestamp < ?'
    const params = feature ? [periodStart, periodEnd, feature] : [periodStart, periodEnd]

    return this.db
      .prepare(
        `SELECT
          session_id as sessionId,
          '' as sessionName,
          MAX(timestamp) as date,
          COUNT(*) as messages,
          COALESCE(SUM(total_tokens), 0) as tokens,
          COALESCE(SUM(cost_usd), 0) as cost
        FROM usage_events
        ${whereClause}
        GROUP BY session_id
        ORDER BY date DESC
        LIMIT 50`
      )
      .all(...params) as SessionCostEntry[]
  }

  getSessionDetail(sessionId: string): MessageCostEntry[] {
    return this.db
      .prepare(
        `SELECT
          timestamp,
          model_id as modelId,
          input_tokens as inputTokens,
          output_tokens as outputTokens,
          cost_usd as cost,
          latency_ms as latencyMs
        FROM usage_events
        WHERE session_id = ?
        ORDER BY timestamp ASC`
      )
      .all(sessionId) as MessageCostEntry[]
  }

  getRecentEvents(limit: number = 20): RecentEvent[] {
    return this.db
      .prepare(
        `SELECT
          id,
          timestamp,
          feature,
          provider,
          model_id as modelId,
          input_tokens as inputTokens,
          output_tokens as outputTokens,
          total_tokens as totalTokens,
          cost_usd as cost,
          latency_ms as latencyMs,
          session_id as sessionId
        FROM usage_events
        ORDER BY timestamp DESC
        LIMIT ?`
      )
      .all(limit) as RecentEvent[]
  }

  getSessionTotalCost(sessionId: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(SUM(cost_usd), 0) as cost FROM usage_events WHERE session_id = ?')
      .get(sessionId) as { cost: number }
    return row.cost
  }

  // ─── Export ─────────────────────────────────────────────────────────────────

  exportCsv(periodStart: number, periodEnd: number): string {
    const rows = this.db
      .prepare(
        `SELECT
          datetime(timestamp / 1000, 'unixepoch', 'localtime') as time,
          feature, session_id, provider, model_id,
          input_tokens, output_tokens, total_tokens,
          cost_usd, latency_ms
        FROM usage_events
        WHERE timestamp >= ? AND timestamp < ?
        ORDER BY timestamp DESC`
      )
      .all(periodStart, periodEnd) as Record<string, unknown>[]

    if (rows.length === 0) return ''
    const headers = Object.keys(rows[0]).join(',')
    const lines = rows.map((r) => Object.values(r).join(','))
    return [headers, ...lines].join('\n')
  }

  // ─── Cleanup ────────────────────────────────────────────────────────────────

  close(): void {
    try {
      this.db.close()
    } catch {
      // ignore
    }
  }

  // ─── Model Pricing CRUD ─────────────────────────────────────────────────────

  listModelPricing(): {
    provider: string
    modelId: string
    inputPer1m: number
    outputPer1m: number
  }[] {
    const rows = this.db
      .prepare(
        'SELECT provider, model_id, input_per_1m, output_per_1m FROM model_pricing ORDER BY provider, model_id'
      )
      .all() as {
      provider: string
      model_id: string
      input_per_1m: number
      output_per_1m: number
    }[]
    return rows.map((r) => ({
      provider: r.provider,
      modelId: r.model_id,
      inputPer1m: r.input_per_1m,
      outputPer1m: r.output_per_1m,
    }))
  }

  upsertModelPricing(
    provider: string,
    modelId: string,
    inputPer1m: number,
    outputPer1m: number
  ): void {
    this.db
      .prepare(
        `INSERT INTO model_pricing (provider, model_id, input_per_1m, output_per_1m)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(provider, model_id) DO UPDATE SET input_per_1m = excluded.input_per_1m, output_per_1m = excluded.output_per_1m`
      )
      .run(provider, modelId, inputPer1m, outputPer1m)
  }

  deleteModelPricing(provider: string, modelId: string): void {
    this.db
      .prepare('DELETE FROM model_pricing WHERE provider = ? AND model_id = ?')
      .run(provider, modelId)
  }

  /** Returns all distinct provider+model combos seen in usage_events (for auto-suggesting) */
  listUsedModels(): { provider: string; modelId: string }[] {
    const rows = this.db
      .prepare('SELECT DISTINCT provider, model_id FROM usage_events ORDER BY provider, model_id')
      .all() as { provider: string; model_id: string }[]
    return rows.map((r) => ({ provider: r.provider, modelId: r.model_id }))
  }
}

// ─── Singleton ────────────────────────────────────────────────────────────────

let instance: UsageTracker | null = null

export function getUsageTracker(): UsageTracker {
  if (!instance) {
    instance = new UsageTracker()
  }
  return instance
}
