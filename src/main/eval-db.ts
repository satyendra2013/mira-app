/**
 * EvalDatabaseManager — Separate SQLite database for the eval framework.
 *
 * Opens `evals.db` in userData — fully isolated from `mira.db`.
 * Follows the exact same migrateVN() + PRAGMA user_version pattern as DatabaseManager in db.ts.
 *
 * Resilience:
 *   - Integrity check on startup → corrupt DB renamed + backup restored
 *   - Every migration wrapped in a transaction + logged to eval_migrations_log
 *   - Migration failure → rollback + read-only mode
 *   - Backup on clean shutdown + daily idle timer
 */

import Database from 'better-sqlite3'
import { app } from 'electron'
import { join } from 'path'
import { copyFileSync, existsSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { v4 as uuidv4 } from 'uuid'
import log from 'electron-log'

import type {
  EvalDefinition,
  EvalRun,
  EvalResult,
  AggregatedScore,
  PendingJob,
  EvalProfile,
  EvalResultsFilter,
  RollingStats,
  RunMode,
  RunSummary,
  ScoreBreakdown,
  JobStatus,
  ABConfig,
  HumanOverride,
} from '../shared/eval-types'

const EVAL_DB_FILENAME = 'evals.db'
const EVAL_DB_BAK_FILENAME = 'evals.db.bak'

export class EvalDatabaseManager {
  private db!: Database.Database
  private dbPath: string
  private bakPath: string
  public isReadOnly = false

  constructor() {
    const userData = app.getPath('userData')
    this.dbPath = join(userData, EVAL_DB_FILENAME)
    this.bakPath = join(userData, EVAL_DB_BAK_FILENAME)
  }

  // ─── Initialise ──────────────────────────────────────────────────────────

  async initialize(): Promise<{ ok: boolean; recovered?: boolean }> {
    this.db = new Database(this.dbPath)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.db.pragma('busy_timeout = 5000')
    this.db.pragma('synchronous = NORMAL')

    // Run migrations first so integrity_check table exists
    const migrationOk = this.applyMigrations()
    if (!migrationOk) {
      this.isReadOnly = true
      log.error('EvalDB: migration failed — launching in read-only mode')
      return { ok: false }
    }

    // Integrity check
    const integrityResult = this.db.pragma('integrity_check', { simple: true }) as string
    if (integrityResult !== 'ok') {
      log.error('EvalDB: integrity check failed:', integrityResult)
      const recovered = this.handleCorruption()
      return { ok: recovered, recovered }
    }

    log.info(`EvalDB initialized at: ${this.dbPath}`)
    return { ok: true }
  }

  // ─── Corruption recovery ─────────────────────────────────────────────────

  private handleCorruption(): boolean {
    try {
      this.db.close()
    } catch {
      /* ignore */
    }
    try {
      renameSync(this.dbPath, this.dbPath + '.corrupt')
      log.warn('EvalDB: renamed corrupt DB to evals.db.corrupt')
    } catch (e) {
      log.error('EvalDB: could not rename corrupt DB:', e)
    }
    if (existsSync(this.bakPath)) {
      try {
        copyFileSync(this.bakPath, this.dbPath)
        this.db = new Database(this.dbPath)
        this.db.pragma('journal_mode = WAL')
        this.db.pragma('foreign_keys = ON')
        this.db.pragma('busy_timeout = 5000')
        this.applyMigrations()
        log.info('EvalDB: recovered from backup')
        return true
      } catch (e) {
        log.error('EvalDB: could not restore backup:', e)
      }
    }
    // No backup — open fresh DB but mark read-only for safety
    try {
      this.db = new Database(this.dbPath)
      this.db.pragma('journal_mode = WAL')
      this.db.pragma('foreign_keys = ON')
      this.db.pragma('busy_timeout = 5000')
      this.applyMigrations()
    } catch {
      /* ignore */
    }
    this.isReadOnly = true
    return false
  }

  // ─── Backup ──────────────────────────────────────────────────────────────

  backup(): void {
    try {
      if (existsSync(this.dbPath)) {
        copyFileSync(this.dbPath, this.bakPath)
        log.info('EvalDB: backup created at', this.bakPath)
      }
    } catch (e) {
      log.error('EvalDB: backup failed:', e)
    }
  }

  close(): void {
    try {
      this.db?.close()
    } catch {
      /* ignore */
    }
  }

  // ─── Migration runner ────────────────────────────────────────────────────

  private applyMigrations(): boolean {
    try {
      // Ensure migrations log table exists before reading version
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS eval_migrations_log (
          migration_id TEXT PRIMARY KEY,
          status TEXT NOT NULL,
          error TEXT,
          applied_at TEXT NOT NULL
        )
      `)
    } catch {
      /* ignore — table already exists */
    }

    const userVersion = (this.db.pragma('user_version', { simple: true }) as number) || 0
    if (userVersion < 1 && !this.runMigration('V1', () => this.migrateV1())) return false
    if (userVersion < 2 && !this.runMigration('V2', () => this.migrateV2())) return false
    if (userVersion < 3 && !this.runMigration('V3', () => this.migrateV3())) return false
    if (userVersion < 4 && !this.runMigration('V4', () => this.migrateV4())) return false
    if (userVersion < 5 && !this.runMigration('V5', () => this.migrateV5())) return false
    if (userVersion < 6 && !this.runMigration('V6', () => this.migrateV6())) return false
    return true
  }

  private runMigration(id: string, fn: () => void): boolean {
    const currentVersion = (this.db.pragma('user_version', { simple: true }) as number) || 0
    const vNum = parseInt(id.replace('V', ''), 10)
    if (currentVersion >= vNum) return true

    try {
      const migrate = this.db.transaction(() => {
        fn()
        this.db.exec(`
          INSERT OR REPLACE INTO eval_migrations_log (migration_id, status, applied_at)
          VALUES ('${id}', 'success', '${new Date().toISOString()}')
        `)
      })
      migrate()
      log.info(`EvalDB: applied migration ${id}`)
      return true
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      log.error(`EvalDB: migration ${id} failed:`, msg)
      try {
        this.db.exec(`
          INSERT OR REPLACE INTO eval_migrations_log (migration_id, status, error, applied_at)
          VALUES ('${id}', 'failed', '${msg.replace(/'/g, "''")}', '${new Date().toISOString()}')
        `)
      } catch {
        /* ignore */
      }
      return false
    }
  }

  // ─── V1: Core eval tables ─────────────────────────────────────────────────

  private migrateV1(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS eval_definitions (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        scope TEXT NOT NULL DEFAULT 'all',
        priority TEXT NOT NULL DEFAULT 'normal',
        weight REAL NOT NULL DEFAULT 1.0,
        version INTEGER NOT NULL DEFAULT 1,
        config TEXT NOT NULL DEFAULT '{}',
        profile_ids TEXT NOT NULL DEFAULT '[]',
        has_passing_test INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_eval_defs_status ON eval_definitions(status);
      CREATE INDEX IF NOT EXISTS idx_eval_defs_type   ON eval_definitions(type);

      CREATE TABLE IF NOT EXISTS eval_runs (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        query_id TEXT NOT NULL,
        mode TEXT NOT NULL DEFAULT 'chat',
        input_message TEXT NOT NULL DEFAULT '',
        output_response TEXT NOT NULL DEFAULT '',
        latency_ms REAL NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        tool_call_count INTEGER NOT NULL DEFAULT 0,
        model TEXT NOT NULL DEFAULT '',
        history_file TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        timestamp TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_eval_runs_session   ON eval_runs(session_id);
      CREATE INDEX IF NOT EXISTS idx_eval_runs_timestamp ON eval_runs(timestamp);
      CREATE INDEX IF NOT EXISTS idx_eval_runs_status    ON eval_runs(status);

      PRAGMA user_version = 1;
    `)
  }

  // ─── V2: Results, scores, jobs ────────────────────────────────────────────

  private migrateV2(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS eval_results (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        eval_id TEXT NOT NULL,
        eval_version INTEGER NOT NULL DEFAULT 1,
        score REAL NOT NULL DEFAULT 0,
        raw_score REAL,
        passed INTEGER NOT NULL DEFAULT 0,
        confidence REAL,
        reasoning TEXT,
        matched_rule TEXT,
        detail TEXT,
        status TEXT NOT NULL DEFAULT 'pending',
        error_message TEXT,
        human_override TEXT,
        regression_detected INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES eval_runs(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_eval_results_run  ON eval_results(run_id);
      CREATE INDEX IF NOT EXISTS idx_eval_results_eval ON eval_results(eval_id);

      CREATE TABLE IF NOT EXISTS aggregated_scores (
        run_id TEXT PRIMARY KEY,
        composite_score REAL NOT NULL DEFAULT 0,
        passed INTEGER NOT NULL DEFAULT 0,
        critical_failure INTEGER NOT NULL DEFAULT 0,
        breakdown TEXT NOT NULL DEFAULT '[]',
        total_evals INTEGER NOT NULL DEFAULT 0,
        passed_evals INTEGER NOT NULL DEFAULT 0,
        regression_detected INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (run_id) REFERENCES eval_runs(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS pending_jobs (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        eval_id TEXT NOT NULL,
        eval_type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        retry_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        scheduled_at TEXT,
        error TEXT
      );

      CREATE INDEX IF NOT EXISTS idx_pending_jobs_status ON pending_jobs(status);

      PRAGMA user_version = 2;
    `)
  }

  // ─── V3: Profiles + embeddings cache ─────────────────────────────────────

  private migrateV3(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS eval_profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        evals TEXT NOT NULL DEFAULT '[]',
        pass_threshold REAL NOT NULL DEFAULT 0.7,
        notification_threshold REAL NOT NULL DEFAULT 0.5,
        is_builtin INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS embeddings (
        eval_id TEXT NOT NULL,
        reference_text TEXT NOT NULL,
        embedding_vector TEXT NOT NULL,
        model TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (eval_id, reference_text)
      );

      PRAGMA user_version = 3;
    `)

    // Seed built-in profiles
    const now = new Date().toISOString()
    const profiles = [
      {
        id: uuidv4(),
        name: 'Chat assistant',
        description: 'General-purpose chat quality checks',
        evals: '[]',
        pass_threshold: 0.7,
        notification_threshold: 0.5,
        is_builtin: 1,
        created_at: now,
        updated_at: now,
      },
      {
        id: uuidv4(),
        name: 'Coding agent',
        description: 'Code quality, correctness and format checks',
        evals: '[]',
        pass_threshold: 0.8,
        notification_threshold: 0.6,
        is_builtin: 1,
        created_at: now,
        updated_at: now,
      },
      {
        id: uuidv4(),
        name: 'Workflow agent',
        description: 'Multi-step workflow output quality',
        evals: '[]',
        pass_threshold: 0.75,
        notification_threshold: 0.55,
        is_builtin: 1,
        created_at: now,
        updated_at: now,
      },
    ]

    const insert = this.db.prepare(`
      INSERT OR IGNORE INTO eval_profiles
      (id, name, description, evals, pass_threshold, notification_threshold, is_builtin, created_at, updated_at)
      VALUES (@id, @name, @description, @evals, @pass_threshold, @notification_threshold, @is_builtin, @created_at, @updated_at)
    `)
    for (const p of profiles) insert.run(p)
  }

  private migrateV4(): void {
    // ALTER TABLE ADD COLUMN is idempotent: swallow 'duplicate column name' if re-run
    try {
      this.db.exec(`ALTER TABLE eval_runs ADD COLUMN profile_id TEXT;`)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (!msg.includes('duplicate column name')) throw e
      // Column already exists — safe to continue
    }
    this.db.pragma('user_version = 4')
  }

  private migrateV5(): void {
    // Add profile_ids JSON array column so a run can be attributed to multiple profiles
    try {
      this.db.exec(`ALTER TABLE eval_runs ADD COLUMN profile_ids TEXT NOT NULL DEFAULT '[]';`)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (!msg.includes('duplicate column name')) throw e
    }
    // Backfill: wrap existing single profile_id into a JSON array for older rows
    this.db.exec(`
      UPDATE eval_runs
      SET profile_ids = json_array(profile_id)
      WHERE profile_id IS NOT NULL
        AND profile_id != ''
        AND (profile_ids = '[]' OR profile_ids IS NULL);
    `)
    this.db.pragma('user_version = 5')
  }

  private migrateV6(): void {
    // Add profile_overrides column so human reviews can be scoped to a specific profile.
    // Each entry is a JSON object keyed by profileId: { [profileId]: HumanOverride }
    try {
      this.db.exec(`ALTER TABLE eval_results ADD COLUMN profile_overrides TEXT;`)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (!msg.includes('duplicate column name')) throw e
    }
    this.db.pragma('user_version = 6')
  }

  // ─── Eval Definitions CRUD ───────────────────────────────────────────────

  createEvalDefinition(
    data: Omit<EvalDefinition, 'id' | 'version' | 'createdAt' | 'updatedAt' | 'hasPassingTest'>
  ): EvalDefinition {
    if (this.isReadOnly) throw new Error('EvalDB is in read-only mode')
    const id = uuidv4()
    const now = new Date().toISOString()
    this.db
      .prepare(
        `INSERT INTO eval_definitions
         (id, name, description, type, status, scope, priority, weight, version, config, profile_ids, has_passing_test, created_at, updated_at)
         VALUES (@id, @name, @description, @type, @status, @scope, @priority, @weight, 1, @config, @profileIds, 0, @createdAt, @updatedAt)`
      )
      .run({
        id,
        name: data.name,
        description: data.description ?? null,
        type: data.type,
        status: data.status ?? 'draft',
        scope: data.scope ?? 'all',
        priority: data.priority ?? 'normal',
        weight: data.weight ?? 1.0,
        config: JSON.stringify(data.config ?? {}),
        profileIds: JSON.stringify(data.profileIds ?? []),
        createdAt: now,
        updatedAt: now,
      })
    const def = this.getEvalDefinition(id)
    if (!def) throw new Error(`Failed to retrieve created eval definition ${id}`)
    return def
  }

  updateEvalDefinition(id: string, updates: Partial<EvalDefinition>): EvalDefinition {
    if (this.isReadOnly) throw new Error('EvalDB is in read-only mode')
    const existing = this.getEvalDefinition(id)
    if (!existing) throw new Error(`Eval ${id} not found`)

    const now = new Date().toISOString()

    // Only create a new version row when behavioral/config fields change (REQ-08).
    // Metadata-only changes (status, hasPassingTest, profileIds) use an in-place UPDATE
    // so that navigating away and back does not accumulate duplicate rows.
    const VERSION_BUMP_FIELDS: (keyof EvalDefinition)[] = [
      'name',
      'description',
      'type',
      'config',
      'scope',
      'priority',
      'weight',
    ]
    const shouldCreateVersion = VERSION_BUMP_FIELDS.some(
      (f) => updates[f] !== undefined && JSON.stringify(updates[f]) !== JSON.stringify(existing[f])
    )

    if (!shouldCreateVersion) {
      // ── In-place update for metadata-only changes ────────────────────────
      const fields: string[] = []
      const params: Record<string, unknown> = { id }
      if (updates.status !== undefined) {
        fields.push('status = @status')
        params.status = updates.status
      }
      if (updates.hasPassingTest !== undefined) {
        fields.push('has_passing_test = @hasPassingTest')
        params.hasPassingTest = updates.hasPassingTest ? 1 : 0
      }
      if (updates.profileIds !== undefined) {
        fields.push('profile_ids = @profileIds')
        params.profileIds = JSON.stringify(updates.profileIds)
      }
      fields.push('updated_at = @updatedAt')
      params.updatedAt = now
      this.db.prepare(`UPDATE eval_definitions SET ${fields.join(', ')} WHERE id = @id`).run(params)
      const updated = this.getEvalDefinition(id)
      if (!updated) throw new Error(`Failed to retrieve updated eval definition ${id}`)
      return updated
    }

    // ── Append-only: new row for behavioral/config changes ────────────────
    const newId = uuidv4()
    const newDef: EvalDefinition = {
      ...existing,
      ...updates,
      id: newId,
      version: existing.version + 1,
      updatedAt: now,
      createdAt: existing.createdAt,
    }

    // Archive old version
    this.db.prepare(`UPDATE eval_definitions SET status = 'archived' WHERE id = ?`).run(id)

    // Insert new version
    this.db
      .prepare(
        `INSERT INTO eval_definitions
         (id, name, description, type, status, scope, priority, weight, version, config, profile_ids, has_passing_test, created_at, updated_at)
         VALUES (@id, @name, @description, @type, @status, @scope, @priority, @weight, @version, @config, @profileIds, @hasPassingTest, @createdAt, @updatedAt)`
      )
      .run({
        id: newDef.id,
        name: newDef.name,
        description: newDef.description ?? null,
        type: newDef.type,
        status: newDef.status,
        scope: newDef.scope,
        priority: newDef.priority,
        weight: newDef.weight,
        version: newDef.version,
        config: JSON.stringify(newDef.config),
        profileIds: JSON.stringify(newDef.profileIds),
        hasPassingTest: newDef.hasPassingTest ? 1 : 0,
        createdAt: newDef.createdAt,
        updatedAt: newDef.updatedAt,
      })

    const updated = this.getEvalDefinition(newId)
    if (!updated) throw new Error(`Failed to retrieve updated eval definition ${newId}`)
    return updated
  }

  markEvalPassingTest(id: string, passing: boolean): void {
    if (this.isReadOnly) return
    this.db
      .prepare(`UPDATE eval_definitions SET has_passing_test = ? WHERE id = ?`)
      .run(passing ? 1 : 0, id)
  }

  archiveEvalDefinition(id: string): void {
    if (this.isReadOnly) return
    this.db.prepare(`UPDATE eval_definitions SET status = 'archived' WHERE id = ?`).run(id)
  }

  getEvalDefinition(id: string): EvalDefinition | null {
    const row = this.db.prepare(`SELECT * FROM eval_definitions WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined
    if (!row) return null
    return this.rowToEvalDef(row)
  }

  listEvalDefinitions(statusFilter?: string, includeArchived = false): EvalDefinition[] {
    let rows: Record<string, unknown>[]
    if (statusFilter) {
      rows = this.db
        .prepare(`SELECT * FROM eval_definitions WHERE status = ? ORDER BY updated_at DESC`)
        .all(statusFilter) as Record<string, unknown>[]
    } else if (includeArchived) {
      rows = this.db
        .prepare(`SELECT * FROM eval_definitions ORDER BY updated_at DESC`)
        .all() as Record<string, unknown>[]
    } else {
      rows = this.db
        .prepare(
          `SELECT * FROM eval_definitions WHERE status != 'archived' ORDER BY updated_at DESC`
        )
        .all() as Record<string, unknown>[]
    }
    return rows.map((r) => this.rowToEvalDef(r))
  }

  /** Return only the latest version of each eval (status != archived OR explicitly requested). */
  listActiveEvalDefinitions(): EvalDefinition[] {
    // Read multi-profile setting (new), fall back to legacy single-id setting for migration
    const activeProfileIds = this.getSetting<string[] | null>('eval.activeProfileIds', null)
    const legacyId = this.getSetting<string | null>('eval.activeProfileId', null)
    let profileIds: string[]
    if (Array.isArray(activeProfileIds)) {
      profileIds = activeProfileIds
    } else if (legacyId) {
      profileIds = [legacyId]
    } else {
      profileIds = []
    }

    if (profileIds.length > 0) {
      // Union all eval IDs from every active profile (deduplicated)
      const allEvalIds = new Set<string>()
      for (const profileId of profileIds) {
        const profileRow = this.db
          .prepare(`SELECT evals FROM eval_profiles WHERE id = ?`)
          .get(profileId) as { evals: string } | undefined
        if (profileRow) {
          const profileEvals = JSON.parse(profileRow.evals || '[]') as Array<{ evalId: string }>
          for (const e of profileEvals) allEvalIds.add(e.evalId)
        }
      }
      if (allEvalIds.size > 0) {
        const evalIds = [...allEvalIds]
        const placeholders = evalIds.map(() => '?').join(',')
        const rows = this.db
          .prepare(
            `SELECT * FROM eval_definitions WHERE status = 'active' AND id IN (${placeholders}) ORDER BY updated_at DESC`
          )
          .all(...evalIds) as Record<string, unknown>[]
        return rows.map((r) => this.rowToEvalDef(r))
      }
      // All active profiles exist but none have evals assigned yet — fall through
      log.info(
        `EvalDB: ${profileIds.length} active profile(s) have no evals assigned; running all active evals`
      )
    }
    // No profile active (or profile not found / no evals) — run all individually-activated evals
    const rows = this.db
      .prepare(`SELECT * FROM eval_definitions WHERE status = 'active' ORDER BY updated_at DESC`)
      .all() as Record<string, unknown>[]
    return rows.map((r) => this.rowToEvalDef(r))
  }

  private rowToEvalDef(row: Record<string, unknown>): EvalDefinition {
    return {
      id: row.id as string,
      name: row.name as string,
      description: (row.description as string) ?? undefined,
      type: row.type as EvalDefinition['type'],
      status: row.status as EvalDefinition['status'],
      scope: row.scope as EvalDefinition['scope'],
      priority: row.priority as EvalDefinition['priority'],
      weight: row.weight as number,
      version: row.version as number,
      config: JSON.parse((row.config as string) || '{}'),
      profileIds: JSON.parse((row.profile_ids as string) || '[]'),
      hasPassingTest: (row.has_passing_test as number) === 1,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    }
  }

  // ─── Eval Runs ────────────────────────────────────────────────────────────

  createEvalRun(data: Omit<EvalRun, 'id' | 'status'>): EvalRun {
    if (this.isReadOnly) throw new Error('EvalDB is in read-only mode')
    const id = uuidv4()
    const baseParams = {
      id,
      sessionId: data.sessionId,
      queryId: data.queryId,
      mode: data.mode,
      inputMessage: data.inputMessage,
      outputResponse: data.outputResponse,
      latencyMs: data.latencyMs,
      inputTokens: data.inputTokens,
      outputTokens: data.outputTokens,
      toolCallCount: data.toolCallCount ?? 0,
      model: data.model,
      historyFile: data.historyFile ?? null,
      timestamp: data.timestamp,
    }
    try {
      // V5+: include both profile_id (legacy) and profile_ids (array)
      this.db
        .prepare(
          `INSERT INTO eval_runs
           (id, session_id, query_id, mode, input_message, output_response, latency_ms,
            input_tokens, output_tokens, tool_call_count, model, history_file, profile_id, profile_ids, status, timestamp)
           VALUES (@id, @sessionId, @queryId, @mode, @inputMessage, @outputResponse, @latencyMs,
                   @inputTokens, @outputTokens, @toolCallCount, @model, @historyFile, @profileId, @profileIds, 'pending', @timestamp)`
        )
        .run({
          ...baseParams,
          profileId: data.profileId ?? null,
          profileIds: JSON.stringify(
            (() => {
              if (data.profileIds?.length) return data.profileIds
              if (data.profileId) return [data.profileId]
              return []
            })()
          ),
        })
    } catch (insertErr) {
      const msg = insertErr instanceof Error ? insertErr.message : String(insertErr)
      if (!msg.includes('profile_id') && !msg.includes('profile_ids')) throw insertErr
      try {
        // V4: only profile_id column exists
        this.db
          .prepare(
            `INSERT INTO eval_runs
             (id, session_id, query_id, mode, input_message, output_response, latency_ms,
              input_tokens, output_tokens, tool_call_count, model, history_file, profile_id, status, timestamp)
             VALUES (@id, @sessionId, @queryId, @mode, @inputMessage, @outputResponse, @latencyMs,
                     @inputTokens, @outputTokens, @toolCallCount, @model, @historyFile, @profileId, 'pending', @timestamp)`
          )
          .run({ ...baseParams, profileId: data.profileId ?? null })
      } catch (v4Err) {
        const msg4 = v4Err instanceof Error ? v4Err.message : String(v4Err)
        if (!msg4.includes('profile_id')) throw v4Err
        // V3 or earlier — no profile column
        this.db
          .prepare(
            `INSERT INTO eval_runs
             (id, session_id, query_id, mode, input_message, output_response, latency_ms,
              input_tokens, output_tokens, tool_call_count, model, history_file, status, timestamp)
             VALUES (@id, @sessionId, @queryId, @mode, @inputMessage, @outputResponse, @latencyMs,
                     @inputTokens, @outputTokens, @toolCallCount, @model, @historyFile, 'pending', @timestamp)`
          )
          .run(baseParams)
      }
    }
    return { ...data, id, status: 'pending' }
  }

  updateEvalRunStatus(id: string, status: EvalRun['status']): void {
    if (this.isReadOnly) return
    this.db.prepare(`UPDATE eval_runs SET status = ? WHERE id = ?`).run(status, id)
  }

  getEvalRun(id: string): EvalRun | null {
    const row = this.db.prepare(`SELECT * FROM eval_runs WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined
    if (!row) return null
    return this.rowToEvalRun(row)
  }

  listEvalRuns(filter: EvalResultsFilter = {}): EvalRun[] {
    const conditions: string[] = []
    const params: Record<string, unknown> = {}
    if (filter.mode) {
      conditions.push('mode = @mode')
      params.mode = filter.mode
    }
    if (filter.dateFrom) {
      conditions.push('timestamp >= @dateFrom')
      params.dateFrom = filter.dateFrom
    }
    if (filter.dateTo) {
      conditions.push('timestamp <= @dateTo')
      params.dateTo = filter.dateTo
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const limit = filter.limit ?? 100
    const offset = filter.offset ?? 0
    const rows = this.db
      .prepare(
        `SELECT * FROM eval_runs ${where} ORDER BY timestamp DESC LIMIT @limit OFFSET @offset`
      )
      .all({ ...params, limit, offset }) as Record<string, unknown>[]
    return rows.map((r) => this.rowToEvalRun(r))
  }

  private rowToEvalRun(row: Record<string, unknown>): EvalRun {
    return {
      id: row.id as string,
      sessionId: row.session_id as string,
      queryId: row.query_id as string,
      mode: row.mode as EvalRun['mode'],
      inputMessage: row.input_message as string,
      outputResponse: row.output_response as string,
      latencyMs: row.latency_ms as number,
      inputTokens: row.input_tokens as number,
      outputTokens: row.output_tokens as number,
      toolCallCount: row.tool_call_count as number,
      model: row.model as string,
      historyFile: (row.history_file as string) ?? undefined,
      profileId: (row.profile_id as string) ?? null,
      profileIds: JSON.parse((row.profile_ids as string) || '[]') as string[],
      status: row.status as EvalRun['status'],
      timestamp: row.timestamp as string,
    }
  }

  // ─── Eval Results ─────────────────────────────────────────────────────────

  createEvalResult(data: Omit<EvalResult, 'id' | 'createdAt'>): EvalResult {
    if (this.isReadOnly) throw new Error('EvalDB is in read-only mode')
    const id = uuidv4()
    const now = new Date().toISOString()
    this.db
      .prepare(
        `INSERT INTO eval_results
         (id, run_id, eval_id, eval_version, score, raw_score, passed, confidence, reasoning,
          matched_rule, detail, status, error_message, human_override, regression_detected, created_at)
         VALUES (@id, @runId, @evalId, @evalVersion, @score, @rawScore, @passed, @confidence, @reasoning,
                 @matchedRule, @detail, @status, @errorMessage, @humanOverride, @regressionDetected, @createdAt)`
      )
      .run({
        id,
        runId: data.runId,
        evalId: data.evalId,
        evalVersion: data.evalVersion,
        score: data.score,
        rawScore: data.rawScore ?? null,
        passed: data.passed ? 1 : 0,
        confidence: data.confidence ?? null,
        reasoning: data.reasoning ?? null,
        matchedRule: data.matchedRule ?? null,
        detail: data.detail ?? null,
        status: data.status,
        errorMessage: data.errorMessage ?? null,
        humanOverride: data.humanOverride ? JSON.stringify(data.humanOverride) : null,
        regressionDetected: data.regressionDetected ? 1 : 0,
        createdAt: now,
      })
    return { ...data, id, createdAt: now }
  }

  updateEvalResult(id: string, updates: Partial<EvalResult>): void {
    if (this.isReadOnly) return
    const fields: string[] = []
    const params: Record<string, unknown> = { id }
    if (updates.score !== undefined) {
      fields.push('score = @score')
      params.score = updates.score
    }
    if (updates.passed !== undefined) {
      fields.push('passed = @passed')
      params.passed = updates.passed ? 1 : 0
    }
    if (updates.confidence !== undefined) {
      fields.push('confidence = @confidence')
      params.confidence = updates.confidence
    }
    if (updates.reasoning !== undefined) {
      fields.push('reasoning = @reasoning')
      params.reasoning = updates.reasoning
    }
    if (updates.status !== undefined) {
      fields.push('status = @status')
      params.status = updates.status
    }
    if (updates.errorMessage !== undefined) {
      fields.push('error_message = @errorMessage')
      params.errorMessage = updates.errorMessage
    }
    if (updates.humanOverride !== undefined) {
      fields.push('human_override = @humanOverride')
      params.humanOverride = JSON.stringify(updates.humanOverride)
    }
    if (updates.regressionDetected !== undefined) {
      fields.push('regression_detected = @regressionDetected')
      params.regressionDetected = updates.regressionDetected ? 1 : 0
    }
    if (!fields.length) return
    this.db.prepare(`UPDATE eval_results SET ${fields.join(', ')} WHERE id = @id`).run(params)
  }

  /**
   * Writes a human override scoped to a specific profile.
   * Uses a read-modify-write on the JSON `profile_overrides` column so that
   * reviews for different profiles are stored independently.
   */
  updateProfileOverride(resultId: string, profileId: string, override: HumanOverride): void {
    if (this.isReadOnly) return
    const row = this.db
      .prepare('SELECT profile_overrides FROM eval_results WHERE id = ?')
      .get(resultId) as { profile_overrides: string | null } | undefined
    if (!row) return
    const existing: Record<string, HumanOverride> = row.profile_overrides
      ? JSON.parse(row.profile_overrides)
      : {}
    existing[profileId] = override
    this.db
      .prepare('UPDATE eval_results SET profile_overrides = ? WHERE id = ?')
      .run(JSON.stringify(existing), resultId)
  }

  /**
   * Deletes all eval run-time data (runs, results, aggregated scores, pending jobs).
   * Deliberately preserves eval definitions, profiles, and settings — those are
   * user-created configuration, not transient data.
   */
  clearAllData(): void {
    if (this.isReadOnly) return
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM pending_jobs').run()
      this.db.prepare('DELETE FROM aggregated_scores').run()
      this.db.prepare('DELETE FROM eval_results').run()
      this.db.prepare('DELETE FROM eval_runs').run()
    })()
    log.info('EvalDB: all run data cleared (runs, results, scores, jobs)')
  }

  getEvalResultById(id: string): EvalResult | null {
    const row = this.db.prepare('SELECT * FROM eval_results WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined
    return row ? this.rowToEvalResult(row) : null
  }

  getResultsForRun(runId: string): EvalResult[] {
    const rows = this.db
      .prepare(`SELECT * FROM eval_results WHERE run_id = ? ORDER BY created_at`)
      .all(runId) as Record<string, unknown>[]
    return rows.map((r) => this.rowToEvalResult(r))
  }

  listEvalResults(filter: EvalResultsFilter = {}): EvalResult[] {
    const conditions: string[] = []
    const params: Record<string, unknown> = {}
    if (filter.evalId) {
      conditions.push('eval_id = @evalId')
      params.evalId = filter.evalId
    }
    if (filter.passed !== undefined) {
      conditions.push('passed = @passed')
      params.passed = filter.passed ? 1 : 0
    }
    if (filter.regressionOnly) {
      conditions.push('regression_detected = 1')
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
    const limit = filter.limit ?? 100
    const offset = filter.offset ?? 0
    const rows = this.db
      .prepare(
        `SELECT * FROM eval_results ${where} ORDER BY created_at DESC LIMIT @limit OFFSET @offset`
      )
      .all({ ...params, limit, offset }) as Record<string, unknown>[]
    return rows.map((r) => this.rowToEvalResult(r))
  }

  private rowToEvalResult(row: Record<string, unknown>): EvalResult {
    return {
      id: row.id as string,
      runId: row.run_id as string,
      evalId: row.eval_id as string,
      evalVersion: row.eval_version as number,
      score: row.score as number,
      rawScore: (row.raw_score as number) ?? undefined,
      passed: (row.passed as number) === 1,
      confidence: (row.confidence as number) ?? undefined,
      reasoning: (row.reasoning as string) ?? undefined,
      matchedRule: (row.matched_rule as string) ?? undefined,
      detail: (row.detail as string) ?? undefined,
      status: row.status as EvalResult['status'],
      errorMessage: (row.error_message as string) ?? undefined,
      humanOverride: row.human_override ? JSON.parse(row.human_override as string) : undefined,
      profileOverrides: row.profile_overrides
        ? JSON.parse(row.profile_overrides as string)
        : undefined,
      regressionDetected: (row.regression_detected as number) === 1,
      createdAt: row.created_at as string,
    }
  }

  // ─── Aggregated Scores ────────────────────────────────────────────────────

  upsertAggregatedScore(score: AggregatedScore): void {
    if (this.isReadOnly) return
    this.db
      .prepare(
        `INSERT OR REPLACE INTO aggregated_scores
         (run_id, composite_score, passed, critical_failure, breakdown, total_evals, passed_evals, regression_detected, created_at)
         VALUES (@runId, @compositeScore, @passed, @criticalFailure, @breakdown, @totalEvals, @passedEvals, @regressionDetected, @createdAt)`
      )
      .run({
        runId: score.runId,
        compositeScore: score.compositeScore,
        passed: score.passed ? 1 : 0,
        criticalFailure: score.criticalFailure ? 1 : 0,
        breakdown: JSON.stringify(score.breakdown),
        totalEvals: score.totalEvals,
        passedEvals: score.passedEvals,
        regressionDetected: score.regressionDetected ? 1 : 0,
        createdAt: score.createdAt,
      })
  }

  getAggregatedScore(runId: string): AggregatedScore | null {
    const row = this.db.prepare(`SELECT * FROM aggregated_scores WHERE run_id = ?`).get(runId) as
      | Record<string, unknown>
      | undefined
    if (!row) return null
    return this.rowToAggregatedScore(row)
  }

  getRunSummaries(limit = 20): RunSummary[] {
    // Check if profile_id / profile_ids columns exist
    const tableInfo = this.db.pragma('table_info(eval_runs)') as Array<{ name: string }>
    const hasProfileCol = tableInfo.some((c) => c.name === 'profile_id')
    const hasProfileIdsCol = tableInfo.some((c) => c.name === 'profile_ids')
    const profileSel = hasProfileCol ? 'r.profile_id' : 'NULL AS profile_id'
    const profileIdsSel = hasProfileIdsCol ? 'r.profile_ids' : "'[]' AS profile_ids"

    const rows = this.db
      .prepare(
        `SELECT
           r.id          AS run_id,
           r.input_message,
           r.timestamp,
           r.mode,
           ${profileSel},
           ${profileIdsSel},
           a.composite_score,
           a.passed,
           a.critical_failure,
           a.breakdown
         FROM eval_runs r
         JOIN aggregated_scores a ON a.run_id = r.id
         ORDER BY r.timestamp DESC
         LIMIT ?`
      )
      .all(limit) as Array<Record<string, unknown>>
    return rows.map((r) => ({
      runId: r.run_id as string,
      inputMessage: (r.input_message as string) ?? '',
      timestamp: r.timestamp as string,
      mode: r.mode as RunMode,
      profileId: (r.profile_id as string) ?? null,
      profileIds: JSON.parse((r.profile_ids as string) || '[]') as string[],
      compositeScore: r.composite_score as number,
      passed: (r.passed as number) === 1,
      criticalFailure: (r.critical_failure as number) === 1,
      breakdown: JSON.parse((r.breakdown as string) || '[]') as ScoreBreakdown[],
    }))
  }

  /** @deprecated Use getRunSummaries() instead */
  getRecentScores(
    limit = 50
  ): Array<{ runId: string; compositeScore: number; timestamp: string; mode: string }> {
    return this.getRunSummaries(limit).map((s) => ({
      runId: s.runId,
      compositeScore: s.compositeScore,
      timestamp: s.timestamp,
      mode: s.mode,
    }))
  }

  computeRollingStats(evalId: string, days = 7): RollingStats | null {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
    const rows = this.db
      .prepare(
        `SELECT score FROM eval_results
         WHERE eval_id = ? AND created_at >= ? AND status = 'complete'
         ORDER BY created_at`
      )
      .all(evalId, since) as Array<{ score: number }>
    if (rows.length < 3) return null
    const scores = rows.map((r) => r.score)
    const mean = scores.reduce((a, b) => a + b, 0) / scores.length
    const variance = scores.reduce((a, b) => a + Math.pow(b - mean, 2), 0) / scores.length
    const stdDev = Math.sqrt(variance)
    return { evalId, mean, stdDev, sampleCount: scores.length }
  }

  private rowToAggregatedScore(row: Record<string, unknown>): AggregatedScore {
    return {
      runId: row.run_id as string,
      compositeScore: row.composite_score as number,
      passed: (row.passed as number) === 1,
      criticalFailure: (row.critical_failure as number) === 1,
      breakdown: JSON.parse((row.breakdown as string) || '[]') as ScoreBreakdown[],
      totalEvals: row.total_evals as number,
      passedEvals: row.passed_evals as number,
      regressionDetected: (row.regression_detected as number) === 1,
      createdAt: row.created_at as string,
    }
  }

  // ─── Pending Jobs ─────────────────────────────────────────────────────────

  createPendingJob(data: Omit<PendingJob, 'id' | 'retryCount' | 'createdAt'>): PendingJob {
    if (this.isReadOnly) throw new Error('EvalDB is in read-only mode')
    const id = uuidv4()
    const now = new Date().toISOString()
    this.db
      .prepare(
        `INSERT INTO pending_jobs (id, run_id, eval_id, eval_type, status, retry_count, created_at, scheduled_at)
         VALUES (@id, @runId, @evalId, @evalType, @status, 0, @createdAt, @scheduledAt)`
      )
      .run({
        id,
        runId: data.runId,
        evalId: data.evalId,
        evalType: data.evalType,
        status: data.status ?? 'queued',
        createdAt: now,
        scheduledAt: data.scheduledAt ?? null,
      })
    return {
      id,
      runId: data.runId,
      evalId: data.evalId,
      evalType: data.evalType,
      status: data.status ?? 'queued',
      retryCount: 0,
      createdAt: now,
      scheduledAt: data.scheduledAt,
    }
  }

  updatePendingJobStatus(id: string, status: JobStatus, error?: string): void {
    if (this.isReadOnly) return
    this.db
      .prepare(`UPDATE pending_jobs SET status = ?, error = ? WHERE id = ?`)
      .run(status, error ?? null, id)
  }

  incrementJobRetry(id: string): void {
    if (this.isReadOnly) return
    this.db.prepare(`UPDATE pending_jobs SET retry_count = retry_count + 1 WHERE id = ?`).run(id)
  }

  loadRecoverableJobs(): PendingJob[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM pending_jobs WHERE status IN ('queued', 'waiting_for_network') ORDER BY created_at`
      )
      .all() as Record<string, unknown>[]
    return rows.map((r) => this.rowToPendingJob(r))
  }

  /**
   * Count jobs for a run that are still in-flight (running or queued).
   * waiting_for_network jobs are NOT counted — they are deferred and will be
   * re-queued when network is restored, at which point maybeAggregate re-runs.
   */
  countActiveJobsForRun(runId: string): number {
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM pending_jobs
         WHERE run_id = ? AND status IN ('running', 'queued')`
      )
      .get(runId) as { cnt: number }
    return row?.cnt ?? 0
  }

  /** Look up the run_id for a pending job by job id — used by handleError. */
  getRunIdForJob(jobId: string): string | null {
    const row = this.db.prepare(`SELECT run_id FROM pending_jobs WHERE id = ?`).get(jobId) as
      | { run_id: string }
      | undefined
    return row?.run_id ?? null
  }

  private rowToPendingJob(row: Record<string, unknown>): PendingJob {
    return {
      id: row.id as string,
      runId: row.run_id as string,
      evalId: row.eval_id as string,
      evalType: row.eval_type as PendingJob['evalType'],
      status: row.status as JobStatus,
      retryCount: row.retry_count as number,
      createdAt: row.created_at as string,
      scheduledAt: (row.scheduled_at as string) ?? undefined,
      error: (row.error as string) ?? undefined,
    }
  }

  // ─── Profiles ─────────────────────────────────────────────────────────────

  createProfile(data: Omit<EvalProfile, 'id' | 'createdAt' | 'updatedAt'>): EvalProfile {
    if (this.isReadOnly) throw new Error('EvalDB is in read-only mode')
    const id = uuidv4()
    const now = new Date().toISOString()
    this.db
      .prepare(
        `INSERT INTO eval_profiles (id, name, description, evals, pass_threshold, notification_threshold, is_builtin, created_at, updated_at)
         VALUES (@id, @name, @description, @evals, @passThreshold, @notificationThreshold, @isBuiltin, @createdAt, @updatedAt)`
      )
      .run({
        id,
        name: data.name,
        description: data.description ?? null,
        evals: JSON.stringify(data.evals),
        passThreshold: data.passThreshold,
        notificationThreshold: data.notificationThreshold,
        isBuiltin: data.isBuiltin ? 1 : 0,
        createdAt: now,
        updatedAt: now,
      })
    return { ...data, id, createdAt: now, updatedAt: now }
  }

  updateProfile(id: string, updates: Partial<EvalProfile>): void {
    if (this.isReadOnly) return
    const now = new Date().toISOString()
    const fields: string[] = ['updated_at = @updatedAt']
    const params: Record<string, unknown> = { id, updatedAt: now }
    if (updates.name !== undefined) {
      fields.push('name = @name')
      params.name = updates.name
    }
    if (updates.description !== undefined) {
      fields.push('description = @description')
      params.description = updates.description
    }
    if (updates.evals !== undefined) {
      fields.push('evals = @evals')
      params.evals = JSON.stringify(updates.evals)
    }
    if (updates.passThreshold !== undefined) {
      fields.push('pass_threshold = @passThreshold')
      params.passThreshold = updates.passThreshold
    }
    if (updates.notificationThreshold !== undefined) {
      fields.push('notification_threshold = @notificationThreshold')
      params.notificationThreshold = updates.notificationThreshold
    }
    this.db.prepare(`UPDATE eval_profiles SET ${fields.join(', ')} WHERE id = @id`).run(params)
  }

  deleteProfile(id: string): void {
    if (this.isReadOnly) return
    this.db.prepare(`DELETE FROM eval_profiles WHERE id = ? AND is_builtin = 0`).run(id)
  }

  listProfiles(): EvalProfile[] {
    const rows = this.db
      .prepare(`SELECT * FROM eval_profiles ORDER BY is_builtin DESC, name`)
      .all() as Record<string, unknown>[]
    return rows.map((r) => this.rowToProfile(r))
  }

  private rowToProfile(row: Record<string, unknown>): EvalProfile {
    return {
      id: row.id as string,
      name: row.name as string,
      description: (row.description as string) ?? undefined,
      evals: JSON.parse((row.evals as string) || '[]'),
      passThreshold: row.pass_threshold as number,
      notificationThreshold: row.notification_threshold as number,
      isBuiltin: (row.is_builtin as number) === 1,
      createdAt: row.created_at as string,
      updatedAt: row.updated_at as string,
    }
  }

  // ─── A/B Comparison ──────────────────────────────────────────────────────

  /**
   * Returns composite scores for two configurations (A and B) for use in
   * the A/B comparison feature. Each config is defined by either a date
   * range or a profile_id, as specified by ABConfig.mode.
   */
  getScoresForAB(config: ABConfig): { scoresA: number[]; scoresB: number[] } {
    const tableInfo = this.db.pragma('table_info(eval_runs)') as Array<{ name: string }>
    const hasProfileCol = tableInfo.some((c) => c.name === 'profile_id')

    const queryScores = (dateFrom?: string, dateTo?: string, profileId?: string): number[] => {
      const conditions: string[] = []
      const params: Record<string, unknown> = {}
      if (dateFrom) {
        conditions.push('r.timestamp >= @dateFrom')
        params.dateFrom = dateFrom
      }
      if (dateTo) {
        conditions.push('r.timestamp <= @dateTo')
        params.dateTo = dateTo
      }
      if (profileId && hasProfileCol) {
        conditions.push('r.profile_id = @profileId')
        params.profileId = profileId
      }
      const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
      const rows = this.db
        .prepare(
          `SELECT a.composite_score
           FROM aggregated_scores a
           JOIN eval_runs r ON r.id = a.run_id
           ${where}
           ORDER BY r.timestamp`
        )
        .all(params) as Array<{ composite_score: number }>
      return rows.map((r) => r.composite_score)
    }

    if (config.mode === 'time_range') {
      return {
        scoresA: queryScores(config.aDateFrom, config.aDateTo),
        scoresB: queryScores(config.bDateFrom, config.bDateTo),
      }
    }
    // profile mode
    return {
      scoresA: queryScores(undefined, undefined, config.aProfileId),
      scoresB: queryScores(undefined, undefined, config.bProfileId),
    }
  }

  // ─── Retention / cleanup ─────────────────────────────────────────────────

  deleteRun(runId: string): void {
    if (this.isReadOnly) return
    // Grab history file path before deleting the row
    const runRow = this.db.prepare(`SELECT history_file FROM eval_runs WHERE id = ?`).get(runId) as
      | { history_file: string | null }
      | undefined
    this.db.transaction(() => {
      this.db.prepare(`DELETE FROM pending_jobs     WHERE run_id = ?`).run(runId)
      this.db.prepare(`DELETE FROM aggregated_scores WHERE run_id = ?`).run(runId)
      this.db.prepare(`DELETE FROM eval_results     WHERE run_id = ?`).run(runId)
      this.db.prepare(`DELETE FROM eval_runs        WHERE id     = ?`).run(runId)
    })()
    // Clean up associated JSONL history file
    if (runRow?.history_file) {
      try {
        if (existsSync(runRow.history_file)) unlinkSync(runRow.history_file)
      } catch (e) {
        log.warn('EvalDB: failed to delete history file:', runRow.history_file, e)
      }
    }
    log.info('EvalDB: run deleted', runId)
  }

  deleteOldRuns(olderThanDays: number): number {
    if (this.isReadOnly) return 0
    const cutoff = new Date(Date.now() - olderThanDays * 24 * 60 * 60 * 1000).toISOString()
    // Collect history file paths before deleting rows (REQ-09: cleanup associated JSONL files)
    const historyRows = this.db
      .prepare(
        `SELECT history_file FROM eval_runs WHERE timestamp < ? AND history_file IS NOT NULL`
      )
      .all(cutoff) as { history_file: string }[]
    const result = this.db.prepare(`DELETE FROM eval_runs WHERE timestamp < ?`).run(cutoff)
    // Delete associated JSONL history files from disk
    for (const row of historyRows) {
      try {
        if (row.history_file && existsSync(row.history_file)) {
          unlinkSync(row.history_file)
        }
      } catch (e) {
        log.warn('EvalDB: failed to delete history file:', row.history_file, e)
      }
    }
    return result.changes
  }

  vacuum(): void {
    if (this.isReadOnly) return
    try {
      this.db.exec('VACUUM')
    } catch (e) {
      log.warn('EvalDB: VACUUM failed:', e)
    }
  }

  getDbSizeBytes(): number {
    try {
      const { size } = statSync(this.dbPath)
      return size
    } catch {
      return 0
    }
  }

  // ─── Settings helpers ─────────────────────────────────────────────────────

  getSetting<T>(key: string, defaultValue: T): T {
    try {
      const row = this.db.prepare(`SELECT value FROM settings WHERE key = ?`).get(key) as
        | { value: string }
        | undefined
      if (!row) return defaultValue
      return JSON.parse(row.value) as T
    } catch {
      return defaultValue
    }
  }

  setSetting(key: string, value: unknown): void {
    if (this.isReadOnly) return
    // Ensure settings table exists (it's not in our migrations — borrow from mira.db via re-creation)
    try {
      this.db.exec(
        `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`
      )
    } catch {
      /* ignore */
    }
    this.db
      .prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`)
      .run(key, JSON.stringify(value))
  }
}
