/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * SQLite database manager using better-sqlite3.
 * Handles schema creation, migrations, and all query functions.
 */

import Database from 'better-sqlite3'
import { app } from 'electron'
import { join } from 'path'
import { v4 as uuidv4 } from 'uuid'
import log from 'electron-log'

import type { Session, Message, Document, AppSettings } from '../shared/types'
import type { McpServerConfig } from '../shared/mcp-types'
import type {
  Skill,
  SkillVersion,
  SkillCategory,
  SkillModelOverrides,
  SkillScope,
  Workflow,
  WorkflowStep,
  WorkflowVersion,
  SessionWorkflow,
  WorkflowTrigger,
  OutputFormat,
  OnSuccess,
  OnFailure,
  StepType,
} from '../shared/skill-types'
import type {
  Board,
  BoardVersion,
  BoardSpec,
  BoardSource,
  BoardSourceType,
  BoardSchedule,
  BoardQA,
  LayoutItem,
  ColumnSchema,
  CadenceType,
  ScheduleStatus,
  CacheMode,
} from '../shared/board-types'
import {
  DB_FILENAME,
  RLM_DEFAULT_MODEL_ID,
  NAE_DEFAULT_PROVIDER,
  NAE_DEFAULT_MODEL_ID,
  NAE_DEFAULT_CONTEXT_BUDGET,
  NAE_DEFAULT_MAX_OUTPUT_TOKENS,
  NAE_DEFAULT_COMPACTION_WARN_THRESHOLD,
  NAE_DEFAULT_MAX_SUB_AGENTS,
  NAE_DEFAULT_SUB_AGENT_PARALLELISM,
  NAE_DEFAULT_MCP_TOOL_TIMEOUT,
} from '../shared/constants'

export class DatabaseManager {
  private db!: Database.Database
  private dbPath: string

  constructor() {
    this.dbPath = join(app.getPath('userData'), DB_FILENAME)
  }

  async initialize(): Promise<void> {
    this.db = new Database(this.dbPath)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.db.pragma('synchronous = NORMAL')
    this.applyMigrations()
    log.info(`Database initialized at: ${this.dbPath}`)
  }

  private applyMigrations(): void {
    const userVersion = (this.db.pragma('user_version', { simple: true }) as number) || 0
    if (userVersion < 1) this.migrateV1()
    if (userVersion < 2) this.migrateV2()
    if (userVersion < 3) this.migrateV3()
    if (userVersion < 4) this.migrateV4()
    if (userVersion < 5) this.migrateV5()
    if (userVersion < 6) this.migrateV6()
    if (userVersion < 7) this.migrateV7()
    if (userVersion < 8) this.migrateV8()
    if (userVersion < 9) this.migrateV9()
    if (userVersion < 10) this.migrateV10()
  }

  private migrateV1(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT 'New Chat',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        model_id TEXT,
        is_pinned INTEGER NOT NULL DEFAULT 0,
        tags TEXT NOT NULL DEFAULT '[]',
        document_ids TEXT NOT NULL DEFAULT '[]'
      );

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('user','assistant','system')),
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        metadata TEXT NOT NULL DEFAULT '{}',
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, created_at);

      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        filename TEXT NOT NULL,
        file_path TEXT,
        file_size INTEGER NOT NULL,
        mime_type TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        chunk_count INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        parse_status TEXT NOT NULL DEFAULT 'pending',
        parse_error TEXT,
        metadata TEXT NOT NULL DEFAULT '{}'
      );

      CREATE TABLE IF NOT EXISTS session_documents (
        session_id TEXT NOT NULL,
        document_id TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (session_id, document_id),
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
        FOREIGN KEY (document_id) REFERENCES documents(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      PRAGMA user_version = 1;
    `)
    log.info('Applied DB migration v1')
  }

  private migrateV2(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS mcp_servers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        transport TEXT NOT NULL CHECK(transport IN ('stdio','sse')),
        command TEXT,
        args TEXT NOT NULL DEFAULT '[]',
        url TEXT,
        is_global INTEGER NOT NULL DEFAULT 0,
        is_enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS session_mcp_servers (
        session_id TEXT NOT NULL,
        mcp_server_id TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (session_id, mcp_server_id),
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
        FOREIGN KEY (mcp_server_id) REFERENCES mcp_servers(id) ON DELETE CASCADE
      );

      PRAGMA user_version = 2;
    `)
    log.info('Applied DB migration v2')
  }

  close(): void {
    if (this.db?.open) this.db.close()
  }

  // ─── Sessions ──────────────────────────────────────────────────────────────

  listSessions(): Session[] {
    const rows = this.db
      .prepare(
        `SELECT s.*,
          COUNT(m.id) as message_count,
          MAX(m.content) as last_message
         FROM sessions s
         LEFT JOIN messages m ON m.session_id = s.id AND m.role != 'system'
         WHERE s.id NOT LIKE 'board-qa-%'
           AND s.id NOT LIKE 'explain-%'
           AND s.id NOT LIKE 'board-spec-%'
           AND s.id NOT LIKE 'summary-pane%'
           AND s.id NOT IN (SELECT session_id FROM session_board)
         GROUP BY s.id
         ORDER BY s.is_pinned DESC, s.updated_at DESC`
      )
      .all() as any[]

    return rows.map(this.rowToSession)
  }

  getSession(sessionId: string): Session | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId) as any
    return row ? this.rowToSession(row) : null
  }

  createSession(title?: string): Session {
    const now = new Date().toISOString()
    const session: Session = {
      id: uuidv4(),
      title: title || 'New Chat',
      createdAt: now,
      updatedAt: now,
      pinned: false,
      tags: [],
      documentIds: [],
      sessionType: 'chat',
    }
    this.db
      .prepare(
        `INSERT INTO sessions (id, title, created_at, updated_at, is_pinned, tags, document_ids, session_type)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(session.id, session.title, Date.now(), Date.now(), 0, '[]', '[]', 'chat')
    return session
  }

  updateSession(
    sessionId: string,
    updates: {
      title?: string
      pinned?: boolean
      tags?: string[]
      documentIds?: string[]
      sessionType?: Session['sessionType']
      skillName?: string | null
      workflowName?: string | null
    }
  ): Session | null {
    const existing = this.getSession(sessionId)
    if (!existing) return null

    // Only merge fields that are explicitly provided — never let `undefined` values
    // from the IPC args spread over and wipe existing NOT NULL columns (e.g. tags).
    const merged: Session = {
      ...existing,
      ...(updates.title !== undefined && { title: updates.title }),
      ...(updates.pinned !== undefined && { pinned: updates.pinned }),
      ...(updates.tags !== undefined && { tags: updates.tags }),
      ...(updates.documentIds !== undefined && { documentIds: updates.documentIds }),
      ...(updates.sessionType !== undefined && { sessionType: updates.sessionType }),
      ...(updates.skillName !== undefined && { skillName: updates.skillName ?? undefined }),
      ...(updates.workflowName !== undefined && {
        workflowName: updates.workflowName ?? undefined,
      }),
      updatedAt: new Date().toISOString(),
    }
    this.db
      .prepare(
        `UPDATE sessions
         SET title = ?, is_pinned = ?, tags = ?, document_ids = ?, updated_at = ?,
             session_type = ?, skill_name = ?, workflow_name = ?
         WHERE id = ?`
      )
      .run(
        merged.title,
        merged.pinned ? 1 : 0,
        JSON.stringify(merged.tags),
        JSON.stringify(merged.documentIds),
        Date.now(),
        merged.sessionType ?? 'chat',
        merged.skillName ?? null,
        merged.workflowName ?? null,
        sessionId
      )
    return merged
  }

  touchSession(sessionId: string): void {
    this.db.prepare('UPDATE sessions SET updated_at = ? WHERE id = ?').run(Date.now(), sessionId)
  }

  deleteSession(sessionId: string): void {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId)
  }

  clearAllSessions(): void {
    this.db.exec('DELETE FROM sessions')
    this.db.exec('DELETE FROM conversation_summaries')
  }

  private rowToSession(row: any): Session {
    return {
      id: row.id,
      title: row.title,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
      modelId: row.model_id ?? undefined,
      pinned: row.is_pinned === 1,
      tags: JSON.parse(row.tags || '[]'),
      documentIds: JSON.parse(row.document_ids || '[]'),
      messageCount: row.message_count,
      lastMessage: row.last_message ?? undefined,
      sessionType: (row.session_type as Session['sessionType']) ?? 'chat',
      skillName: row.skill_name ?? undefined,
      workflowName: row.workflow_name ?? undefined,
    }
  }

  // ─── Messages ─────────────────────────────────────────────────────────────

  listMessages(sessionId: string): Message[] {
    const rows = this.db
      .prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY created_at ASC')
      .all(sessionId) as any[]
    return rows.map(this.rowToMessage)
  }

  addMessage(
    sessionId: string,
    role: Message['role'],
    content: string,
    metadata: Message['metadata'] = {}
  ): Message {
    const message: Message = {
      id: uuidv4(),
      sessionId,
      role,
      content,
      createdAt: new Date().toISOString(),
      metadata,
    }
    this.db
      .prepare(
        `INSERT INTO messages (id, session_id, role, content, created_at, metadata)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        message.id,
        message.sessionId,
        message.role,
        message.content,
        Date.now(),
        JSON.stringify(message.metadata)
      )
    this.touchSession(sessionId)
    return message
  }

  deleteMessage(messageId: string): void {
    this.db.prepare('DELETE FROM messages WHERE id = ?').run(messageId)
  }

  updateMessageMetadata(messageId: string, metadata: Record<string, unknown>): void {
    const row = this.db.prepare('SELECT metadata FROM messages WHERE id = ?').get(messageId) as any
    if (!row) return
    const existing = JSON.parse(row.metadata || '{}')
    const merged = { ...existing, ...metadata }
    this.db
      .prepare('UPDATE messages SET metadata = ? WHERE id = ?')
      .run(JSON.stringify(merged), messageId)
  }

  private rowToMessage(row: any): Message {
    return {
      id: row.id,
      sessionId: row.session_id,
      role: row.role,
      content: row.content,
      createdAt: new Date(row.created_at).toISOString(),
      metadata: JSON.parse(row.metadata || '{}') || undefined,
    }
  }

  // ─── Documents ────────────────────────────────────────────────────────────

  listDocuments(): Document[] {
    const rows = this.db.prepare('SELECT * FROM documents ORDER BY created_at DESC').all() as any[]
    return rows.map(this.rowToDocument)
  }

  getDocument(documentId: string): Document | null {
    const row = this.db.prepare('SELECT * FROM documents WHERE id = ?').get(documentId) as any
    return row ? this.rowToDocument(row) : null
  }

  createDocument(data: {
    filename: string
    filePath?: string
    size: number
    mimeType: string
    content: string
    chunkCount?: number
    parseStatus?: Document['parseStatus']
    parseError?: string
    metadata?: Record<string, unknown>
  }): Document & { content: string } {
    const now = new Date().toISOString()
    const doc = {
      ...data,
      id: uuidv4(),
      createdAt: now,
      parseStatus: (data.parseStatus ?? 'pending') as Document['parseStatus'],
      chunkCount: data.chunkCount ?? 0,
      content: data.content,
    }
    this.db
      .prepare(
        `INSERT INTO documents
         (id, filename, file_path, file_size, mime_type, content, chunk_count,
          created_at, parse_status, parse_error, metadata)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        doc.id,
        doc.filename,
        doc.filePath ?? null,
        doc.size,
        doc.mimeType,
        doc.content,
        doc.chunkCount,
        Date.now(),
        doc.parseStatus,
        doc.parseError ?? null,
        JSON.stringify(doc.metadata ?? {})
      )
    return doc
  }

  updateDocumentParsed(
    documentId: string,
    content: string,
    chunkCount: number,
    status: Document['parseStatus'],
    error?: string
  ): void {
    this.db
      .prepare(
        `UPDATE documents
         SET content = ?, chunk_count = ?, parse_status = ?, parse_error = ?
         WHERE id = ?`
      )
      .run(content, chunkCount, status, error ?? null, documentId)
  }

  deleteDocument(documentId: string): void {
    this.db.prepare('DELETE FROM documents WHERE id = ?').run(documentId)
  }

  private rowToDocument(row: any): Document & { content: string } {
    const status = row.parse_status === 'ready' ? 'done' : row.parse_status
    const content: string = row.content || ''
    return {
      id: row.id,
      filename: row.filename,
      filePath: row.file_path ?? undefined,
      size: row.file_size,
      mimeType: row.mime_type,
      content,
      parseStatus: status as Document['parseStatus'],
      parseError: row.parse_error ?? undefined,
      contentLength: content.length || undefined,
      preview: content.slice(0, 400) || undefined,
      chunkCount: row.chunk_count || undefined,
      createdAt: new Date(row.created_at).toISOString(),
      metadata: JSON.parse(row.metadata || '{}') || undefined,
    }
  }

  // ─── Session ↔ Document associations ─────────────────────────────────────

  attachDocumentToSession(sessionId: string, documentId: string, isActive = true): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO session_documents (session_id, document_id, is_active, created_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(sessionId, documentId, isActive ? 1 : 0, Date.now())
  }

  getSessionDocuments(
    sessionId: string
  ): Array<{ document: Document & { content: string }; isActive: boolean }> {
    const rows = this.db
      .prepare(
        `SELECT d.*, sd.is_active
         FROM documents d
         JOIN session_documents sd ON sd.document_id = d.id
         WHERE sd.session_id = ?
         ORDER BY sd.created_at ASC`
      )
      .all(sessionId) as any[]

    return rows.map((row) => ({
      document: this.rowToDocument(row),
      isActive: row.is_active === 1,
    }))
  }

  // ─── Settings ─────────────────────────────────────────────────────────────

  getSetting<T>(key: string, fallback: T): T {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as any
    if (!row) return fallback
    try {
      return JSON.parse(row.value) as T
    } catch {
      return fallback
    }
  }

  setSetting(key: string, value: unknown): void {
    this.db
      .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
      .run(key, JSON.stringify(value))
  }

  getSettings(): AppSettings {
    return this.getSetting<AppSettings>('app_settings', {
      rlm: {
        pythonPath: '',
        rlmPath: '',
        provider: 'bedrock',
        modelId: RLM_DEFAULT_MODEL_ID,
        awsRegion: 'eu-west-1',
        baseUrl: '',
        maxIterations: 30,
        temperature: 0.7,
        maxTokens: 4096,
        verboseMode: false,
      },
      nae: {
        enabled: true,
        provider: NAE_DEFAULT_PROVIDER,
        modelId: NAE_DEFAULT_MODEL_ID,
        contextBudgetCeiling: NAE_DEFAULT_CONTEXT_BUDGET,
        maxOutputTokens: NAE_DEFAULT_MAX_OUTPUT_TOKENS,
        compactionWarnThreshold: NAE_DEFAULT_COMPACTION_WARN_THRESHOLD,
        maxSubAgents: NAE_DEFAULT_MAX_SUB_AGENTS,
        subAgentParallelism: NAE_DEFAULT_SUB_AGENT_PARALLELISM,
        mcpToolTimeout: NAE_DEFAULT_MCP_TOOL_TIMEOUT,
      },
      preferences: {
        theme: 'system',
        fontSize: 'medium',
        sendOnEnter: true,
        showIterations: true,
        logLevel: 'info',
        autoScroll: true,
        compactMode: false,
      },
    })
  }

  saveSettings(settings: AppSettings): void {
    this.setSetting('app_settings', settings)
  }

  // ─── Reset ────────────────────────────────────────────────────────────────

  clearAllData(): void {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM session_mcp_servers').run()
      this.db.prepare('DELETE FROM session_documents').run()
      this.db.prepare('DELETE FROM messages').run()
      this.db.prepare('DELETE FROM sessions').run()
      this.db.prepare('DELETE FROM documents').run()
    })()
    log.info('All user data cleared (sessions, messages, documents, mcp sessions)')
  }

  // ─── MCP Servers ───────────────────────────────────────────────────────────────────

  listMcpServers(): McpServerConfig[] {
    const rows = this.db.prepare('SELECT * FROM mcp_servers ORDER BY created_at ASC').all() as any[]
    return rows.map(this.rowToMcpServer)
  }

  getMcpServer(id: string): McpServerConfig | null {
    const row = this.db.prepare('SELECT * FROM mcp_servers WHERE id = ?').get(id) as any
    return row ? this.rowToMcpServer(row) : null
  }

  createMcpServer(data: {
    name: string
    transport: 'stdio' | 'sse'
    command?: string
    args?: string[]
    url?: string
    isGlobal?: boolean
    isEnabled?: boolean
  }): McpServerConfig {
    const server: McpServerConfig = {
      id: uuidv4(),
      name: data.name,
      transport: data.transport,
      command: data.command,
      args: data.args ?? [],
      url: data.url,
      isGlobal: data.isGlobal ?? false,
      isEnabled: data.isEnabled ?? true,
      createdAt: new Date().toISOString(),
    }
    this.db
      .prepare(
        `INSERT INTO mcp_servers (id, name, transport, command, args, url, is_global, is_enabled, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        server.id,
        server.name,
        server.transport,
        server.command ?? null,
        JSON.stringify(server.args),
        server.url ?? null,
        server.isGlobal ? 1 : 0,
        server.isEnabled ? 1 : 0,
        Date.now()
      )
    return server
  }

  updateMcpServer(
    id: string,
    updates: Partial<Omit<McpServerConfig, 'id' | 'createdAt'>>
  ): McpServerConfig | null {
    const existing = this.getMcpServer(id)
    if (!existing) return null
    const merged: McpServerConfig = {
      ...existing,
      ...(updates.name !== undefined && { name: updates.name }),
      ...(updates.transport !== undefined && { transport: updates.transport }),
      ...(updates.command !== undefined && { command: updates.command }),
      ...(updates.args !== undefined && { args: updates.args }),
      ...(updates.url !== undefined && { url: updates.url }),
      ...(updates.isGlobal !== undefined && { isGlobal: updates.isGlobal }),
      ...(updates.isEnabled !== undefined && { isEnabled: updates.isEnabled }),
    }
    this.db
      .prepare(
        `UPDATE mcp_servers
         SET name = ?, transport = ?, command = ?, args = ?, url = ?, is_global = ?, is_enabled = ?
         WHERE id = ?`
      )
      .run(
        merged.name,
        merged.transport,
        merged.command ?? null,
        JSON.stringify(merged.args),
        merged.url ?? null,
        merged.isGlobal ? 1 : 0,
        merged.isEnabled ? 1 : 0,
        id
      )
    return merged
  }

  deleteMcpServer(id: string): void {
    this.db.prepare('DELETE FROM mcp_servers WHERE id = ?').run(id)
  }

  toggleMcpServer(id: string, enabled: boolean): void {
    this.db.prepare('UPDATE mcp_servers SET is_enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id)
  }

  attachMcpToSession(sessionId: string, serverId: string, isActive = true): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO session_mcp_servers (session_id, mcp_server_id, is_active, created_at)
         VALUES (?, ?, ?, ?)`
      )
      .run(sessionId, serverId, isActive ? 1 : 0, Date.now())
  }

  getSessionMcpServers(sessionId: string): Array<{ server: McpServerConfig; isActive: boolean }> {
    const rows = this.db
      .prepare(
        `SELECT m.*, sm.is_active
         FROM mcp_servers m
         JOIN session_mcp_servers sm ON sm.mcp_server_id = m.id
         WHERE sm.session_id = ?
         ORDER BY sm.created_at ASC`
      )
      .all(sessionId) as any[]
    return rows.map((row) => ({
      server: this.rowToMcpServer(row),
      isActive: row.is_active === 1,
    }))
  }

  private rowToMcpServer(row: any): McpServerConfig {
    return {
      id: row.id,
      name: row.name,
      transport: row.transport as 'stdio' | 'sse',
      command: row.command ?? undefined,
      args: JSON.parse(row.args || '[]'),
      url: row.url ?? undefined,
      isGlobal: row.is_global === 1,
      isEnabled: row.is_enabled === 1,
      createdAt: new Date(row.created_at).toISOString(),
    }
  }

  // ─── Migration V3: Skills & Workflows ──────────────────────────────────────

  private migrateV3(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS skills (
        id               TEXT PRIMARY KEY,
        name             TEXT NOT NULL,
        description      TEXT NOT NULL DEFAULT '',
        category         TEXT NOT NULL DEFAULT 'Custom',
        icon             TEXT NOT NULL DEFAULT '🎭',
        color            TEXT NOT NULL DEFAULT '#a855f7',
        instructions     TEXT NOT NULL DEFAULT '',
        model_overrides  TEXT NOT NULL DEFAULT '{}',
        mcp_allowlist    TEXT NOT NULL DEFAULT '[]',
        doc_templates    TEXT NOT NULL DEFAULT '[]',
        scope            TEXT NOT NULL DEFAULT 'session',
        is_enabled       INTEGER NOT NULL DEFAULT 1,
        is_builtin       INTEGER NOT NULL DEFAULT 0,
        current_version  INTEGER NOT NULL DEFAULT 1,
        created_at       INTEGER NOT NULL,
        updated_at       INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS skill_versions (
        id          TEXT PRIMARY KEY,
        skill_id    TEXT NOT NULL,
        version     INTEGER NOT NULL,
        snapshot    TEXT NOT NULL,
        created_at  INTEGER NOT NULL,
        FOREIGN KEY (skill_id) REFERENCES skills(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS session_skill (
        session_id  TEXT PRIMARY KEY,
        skill_id    TEXT NOT NULL,
        applied_at  INTEGER NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE,
        FOREIGN KEY (skill_id)   REFERENCES skills(id)   ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS workflows (
        id               TEXT PRIMARY KEY,
        name             TEXT NOT NULL,
        description      TEXT NOT NULL DEFAULT '',
        skill_id         TEXT,
        trigger          TEXT NOT NULL DEFAULT 'manual',
        is_enabled       INTEGER NOT NULL DEFAULT 1,
        current_version  INTEGER NOT NULL DEFAULT 1,
        created_at       INTEGER NOT NULL,
        updated_at       INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workflow_versions (
        id           TEXT PRIMARY KEY,
        workflow_id  TEXT NOT NULL,
        version      INTEGER NOT NULL,
        snapshot     TEXT NOT NULL,
        created_at   INTEGER NOT NULL,
        FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS workflow_steps (
        id               TEXT PRIMARY KEY,
        workflow_id      TEXT NOT NULL,
        step_order       INTEGER NOT NULL,
        name             TEXT NOT NULL,
        description      TEXT NOT NULL DEFAULT '',
        prompt_template  TEXT NOT NULL DEFAULT '',
        output_format    TEXT NOT NULL DEFAULT 'text',
        on_success       TEXT NOT NULL DEFAULT 'continue',
        on_failure       TEXT NOT NULL DEFAULT 'retry:2',
        created_at       INTEGER NOT NULL,
        FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS session_workflow (
        session_id    TEXT PRIMARY KEY,
        workflow_id   TEXT NOT NULL,
        current_step  INTEGER NOT NULL DEFAULT 0,
        status        TEXT NOT NULL DEFAULT 'idle',
        started_at    INTEGER,
        FOREIGN KEY (session_id)  REFERENCES sessions(id)   ON DELETE CASCADE,
        FOREIGN KEY (workflow_id) REFERENCES workflows(id)  ON DELETE CASCADE
      );

      PRAGMA user_version = 3;
    `)
    log.info('Applied DB migration v3 (Skills & Workflows)')
  }

  // ─── Migration V4: Step Types & Condition Expressions ────────────────────────

  private migrateV4(): void {
    // Safe ALTER TABLE — SQLite only supports ADD COLUMN
    try {
      this.db.exec(`ALTER TABLE workflow_steps ADD COLUMN step_type TEXT NOT NULL DEFAULT 'prompt'`)
    } catch (_) {
      /* column already exists */
    }
    try {
      this.db.exec(`ALTER TABLE workflow_steps ADD COLUMN condition_expr TEXT NOT NULL DEFAULT ''`)
    } catch (_) {
      /* column already exists */
    }
    this.db.exec(`PRAGMA user_version = 4`)
    log.info('Applied DB migration v4 (Step types & condition expressions)')
  }

  // ─── Migration V5: Session type metadata ─────────────────────────────────

  private migrateV5(): void {
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN session_type TEXT NOT NULL DEFAULT 'chat'`)
    } catch (_) {
      /* column already exists */
    }
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN skill_name TEXT`)
    } catch (_) {
      /* column already exists */
    }
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN workflow_name TEXT`)
    } catch (_) {
      /* column already exists */
    }
    this.db.exec(`PRAGMA user_version = 5`)
    log.info('Applied DB migration v5 (Session type metadata)')
  }

  // ─── Migration V6: Skill last_used_at + Workflow tags ────────────────────

  private migrateV6(): void {
    try {
      this.db.exec(`ALTER TABLE skills ADD COLUMN last_used_at INTEGER DEFAULT NULL`)
    } catch (_) {
      /* column already exists */
    }
    try {
      this.db.exec(`ALTER TABLE workflows ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'`)
    } catch (_) {
      /* column already exists */
    }
    this.db.exec(`PRAGMA user_version = 6`)
    log.info('Applied DB migration v6 (Skill last_used_at + Workflow tags)')
  }

  // ─── Migration V7: Workflow is_builtin flag ───────────────────────────────

  private migrateV7(): void {
    try {
      this.db.exec(`ALTER TABLE workflows ADD COLUMN is_builtin INTEGER NOT NULL DEFAULT 0`)
    } catch (_) {
      /* column already exists */
    }
    this.db.exec(`PRAGMA user_version = 7`)
    log.info('Applied DB migration v7 (Workflow is_builtin flag)')
  }

  // ─── Skills ────────────────────────────────────────────────────────────────

  private rowToSkill(row: any): Skill {
    return {
      id: row.id,
      name: row.name,
      description: row.description || '',
      category: (row.category || 'Custom') as SkillCategory,
      icon: row.icon || '🎭',
      color: row.color || '#a855f7',
      instructions: row.instructions || '',
      modelOverrides: JSON.parse(row.model_overrides || '{}') as SkillModelOverrides,
      mcpAllowlist: JSON.parse(row.mcp_allowlist || '[]') as string[],
      documentTemplates: JSON.parse(row.doc_templates || '[]') as string[],
      scope: (row.scope || 'session') as SkillScope,
      isEnabled: row.is_enabled === 1,
      isBuiltin: row.is_builtin === 1,
      currentVersion: row.current_version || 1,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
      lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : undefined,
    }
  }

  listSkills(): Skill[] {
    const rows = this.db.prepare('SELECT * FROM skills ORDER BY created_at ASC').all() as any[]
    return rows.map((r) => this.rowToSkill(r))
  }

  getSkill(id: string): Skill | null {
    const row = this.db.prepare('SELECT * FROM skills WHERE id = ?').get(id) as any
    return row ? this.rowToSkill(row) : null
  }

  createSkill(data: {
    name: string
    description?: string
    category?: SkillCategory
    icon?: string
    color?: string
    instructions?: string
    modelOverrides?: Partial<SkillModelOverrides>
    mcpAllowlist?: string[]
    documentTemplates?: string[]
    scope?: SkillScope
    isBuiltin?: boolean
  }): Skill {
    const now = Date.now()
    const skill: Skill = {
      id: uuidv4(),
      name: data.name,
      description: data.description || '',
      category: data.category || 'Custom',
      icon: data.icon || '🎭',
      color: data.color || '#a855f7',
      instructions: data.instructions || '',
      modelOverrides: {
        temperatureEnabled: false,
        maxIterationsEnabled: false,
        maxTokensEnabled: false,
        ...data.modelOverrides,
      },
      mcpAllowlist: data.mcpAllowlist || [],
      documentTemplates: data.documentTemplates || [],
      scope: data.scope || 'session',
      isEnabled: true,
      isBuiltin: data.isBuiltin || false,
      currentVersion: 1,
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    }
    this.db
      .prepare(
        `INSERT INTO skills
         (id, name, description, category, icon, color, instructions,
          model_overrides, mcp_allowlist, doc_templates, scope,
          is_enabled, is_builtin, current_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        skill.id,
        skill.name,
        skill.description,
        skill.category,
        skill.icon,
        skill.color,
        skill.instructions,
        JSON.stringify(skill.modelOverrides),
        JSON.stringify(skill.mcpAllowlist),
        JSON.stringify(skill.documentTemplates),
        skill.scope,
        skill.isEnabled ? 1 : 0,
        skill.isBuiltin ? 1 : 0,
        skill.currentVersion,
        now,
        now
      )
    // Save initial version
    this._saveSkillVersion(skill)
    return skill
  }

  /**
   * Only create a new version snapshot if at least MIN_VERSION_GAP_MS has elapsed
   * since the last snapshot, OR forceVersion is true (explicit Save button click).
   * This prevents auto-save every 2 s from flooding the version history.
   */
  private _shouldCreateVersion(
    tableName: string,
    idColumn: string,
    id: string,
    forceVersion = false,
    minGapMs = 30 * 60 * 1000 // 30 minutes
  ): boolean {
    if (forceVersion) return true
    const last = this.db
      .prepare(
        `SELECT created_at FROM ${tableName} WHERE ${idColumn} = ? ORDER BY version DESC LIMIT 1`
      )
      .get(id) as { created_at: number } | undefined
    if (!last) return true
    return Date.now() - last.created_at >= minGapMs
  }

  updateSkill(
    id: string,
    updates: Partial<Omit<Skill, 'id' | 'createdAt' | 'isBuiltin' | 'currentVersion'>>,
    options?: { forceVersion?: boolean }
  ): Skill | null {
    const existing = this.getSkill(id)
    if (!existing) return null
    const merged: Skill = {
      ...existing,
      ...updates,
      id: existing.id,
      isBuiltin: existing.isBuiltin,
      updatedAt: new Date().toISOString(),
    }
    // Only bump version if instructions or model overrides changed
    const instructionsChanged =
      updates.instructions !== undefined && updates.instructions !== existing.instructions
    const overridesChanged = updates.modelOverrides !== undefined
    if (
      (instructionsChanged || overridesChanged) &&
      this._shouldCreateVersion('skill_versions', 'skill_id', id, options?.forceVersion)
    ) {
      merged.currentVersion = existing.currentVersion + 1
      this._saveSkillVersion(merged)
      this._pruneSkillVersions(id)
    }
    this.db
      .prepare(
        `UPDATE skills SET name=?, description=?, category=?, icon=?, color=?,
         instructions=?, model_overrides=?, mcp_allowlist=?, doc_templates=?,
         scope=?, is_enabled=?, current_version=?, updated_at=? WHERE id=?`
      )
      .run(
        merged.name,
        merged.description,
        merged.category,
        merged.icon,
        merged.color,
        merged.instructions,
        JSON.stringify(merged.modelOverrides),
        JSON.stringify(merged.mcpAllowlist),
        JSON.stringify(merged.documentTemplates),
        merged.scope,
        merged.isEnabled ? 1 : 0,
        merged.currentVersion,
        Date.now(),
        id
      )
    return merged
  }

  deleteSkill(id: string): void {
    this.db.prepare('DELETE FROM skills WHERE id = ?').run(id)
  }

  private _saveSkillVersion(skill: Skill): void {
    const { currentVersion: _cv, ...snapshot } = skill
    this.db
      .prepare(
        `INSERT INTO skill_versions (id, skill_id, version, snapshot, created_at) VALUES (?, ?, ?, ?, ?)`
      )
      .run(uuidv4(), skill.id, skill.currentVersion, JSON.stringify(snapshot), Date.now())
  }

  private _pruneSkillVersions(skillId: string, maxVersions = 20): void {
    const rows = this.db
      .prepare('SELECT id FROM skill_versions WHERE skill_id = ? ORDER BY version DESC')
      .all(skillId) as any[]
    if (rows.length > maxVersions) {
      const toDelete = rows.slice(maxVersions).map((r) => r.id)
      const placeholders = toDelete.map(() => '?').join(',')
      this.db.prepare(`DELETE FROM skill_versions WHERE id IN (${placeholders})`).run(...toDelete)
    }
  }

  listSkillVersions(skillId: string): SkillVersion[] {
    const rows = this.db
      .prepare('SELECT * FROM skill_versions WHERE skill_id = ? ORDER BY version DESC')
      .all(skillId) as any[]
    return rows.map(
      (r) =>
        ({
          id: r.id,
          skillId: r.skill_id,
          version: r.version,
          snapshot: JSON.parse(r.snapshot),
          createdAt: new Date(r.created_at).toISOString(),
        }) as SkillVersion
    )
  }

  /** 3.5: Manually prune all but the N most-recent skill versions. Returns remaining count. */
  pruneSkillVersions(skillId: string, keep = 5): number {
    const rows = this.db
      .prepare('SELECT id FROM skill_versions WHERE skill_id = ? ORDER BY version DESC')
      .all(skillId) as any[]
    if (rows.length <= keep) return rows.length
    const toDelete = rows.slice(keep).map((r: any) => r.id)
    const placeholders = toDelete.map(() => '?').join(',')
    this.db.prepare(`DELETE FROM skill_versions WHERE id IN (${placeholders})`).run(...toDelete)
    return keep
  }

  restoreSkillVersion(skillId: string, version: number): Skill | null {
    const vRow = this.db
      .prepare('SELECT * FROM skill_versions WHERE skill_id = ? AND version = ?')
      .get(skillId, version) as any
    if (!vRow) return null
    const snapshot = JSON.parse(vRow.snapshot) as Omit<Skill, 'currentVersion'>
    return this.updateSkill(skillId, { ...snapshot, instructions: snapshot.instructions })
  }

  // ─── Session ↔ Skill ──────────────────────────────────────────────────────

  getSessionSkill(sessionId: string): Skill | null {
    const row = this.db
      .prepare(
        `SELECT s.* FROM skills s JOIN session_skill ss ON ss.skill_id = s.id WHERE ss.session_id = ?`
      )
      .get(sessionId) as any
    return row ? this.rowToSkill(row) : null
  }

  applySkillToSession(sessionId: string, skillId: string): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO session_skill (session_id, skill_id, applied_at) VALUES (?, ?, ?)`
      )
      .run(sessionId, skillId, Date.now())
  }

  stampSkillLastUsed(skillId: string): void {
    this.db.prepare('UPDATE skills SET last_used_at = ? WHERE id = ?').run(Date.now(), skillId)
  }

  detachSkillFromSession(sessionId: string): void {
    this.db.prepare('DELETE FROM session_skill WHERE session_id = ?').run(sessionId)
  }

  // ─── Workflows ────────────────────────────────────────────────────────────

  private rowToWorkflow(row: any, steps: WorkflowStep[]): Workflow {
    return {
      id: row.id,
      name: row.name,
      description: row.description || '',
      skillId: row.skill_id || null,
      trigger: (row.trigger || 'manual') as WorkflowTrigger,
      isEnabled: row.is_enabled === 1,
      isBuiltin: row.is_builtin === 1,
      currentVersion: row.current_version || 1,
      steps,
      tags: JSON.parse(row.tags || '[]') as string[],
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
    }
  }

  private rowToStep(row: any): WorkflowStep {
    return {
      id: row.id,
      workflowId: row.workflow_id,
      stepOrder: row.step_order,
      name: row.name,
      description: row.description || '',
      stepType: (row.step_type || 'prompt') as StepType,
      conditionExpr: row.condition_expr || '',
      promptTemplate: row.prompt_template || '',
      outputFormat: (row.output_format || 'text') as OutputFormat,
      onSuccess: (row.on_success || 'continue') as OnSuccess,
      onFailure: (row.on_failure || 'retry:2') as OnFailure,
      createdAt: new Date(row.created_at).toISOString(),
    }
  }

  private _getStepsForWorkflow(workflowId: string): WorkflowStep[] {
    const rows = this.db
      .prepare('SELECT * FROM workflow_steps WHERE workflow_id = ? ORDER BY step_order ASC')
      .all(workflowId) as any[]
    return rows.map((r) => this.rowToStep(r))
  }

  listWorkflows(): Workflow[] {
    const rows = this.db.prepare('SELECT * FROM workflows ORDER BY created_at ASC').all() as any[]
    return rows.map((r) => this.rowToWorkflow(r, this._getStepsForWorkflow(r.id)))
  }

  getWorkflow(id: string): Workflow | null {
    const row = this.db.prepare('SELECT * FROM workflows WHERE id = ?').get(id) as any
    if (!row) return null
    return this.rowToWorkflow(row, this._getStepsForWorkflow(id))
  }

  createWorkflow(data: {
    name: string
    description?: string
    skillId?: string | null
    trigger?: WorkflowTrigger
    tags?: string[]
    isBuiltin?: boolean
  }): Workflow {
    const now = Date.now()
    const wf: Workflow = {
      id: uuidv4(),
      name: data.name,
      description: data.description || '',
      skillId: data.skillId || null,
      trigger: data.trigger || 'manual',
      isEnabled: true,
      isBuiltin: data.isBuiltin ?? false,
      currentVersion: 1,
      steps: [],
      tags: data.tags || [],
      createdAt: new Date(now).toISOString(),
      updatedAt: new Date(now).toISOString(),
    }
    this.db
      .prepare(
        `INSERT INTO workflows (id, name, description, skill_id, trigger, is_enabled, is_builtin, current_version, tags, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        wf.id,
        wf.name,
        wf.description,
        wf.skillId,
        wf.trigger,
        1,
        wf.isBuiltin ? 1 : 0,
        1,
        JSON.stringify(wf.tags),
        now,
        now
      )
    this._saveWorkflowVersion(wf)
    return wf
  }

  updateWorkflow(
    id: string,
    updates: Partial<Omit<Workflow, 'id' | 'createdAt' | 'steps' | 'currentVersion'>>,
    options?: { forceVersion?: boolean }
  ): Workflow | null {
    const existing = this.getWorkflow(id)
    if (!existing) return null
    // Only bump version when meaningful content fields actually changed —
    // mirroring the updateSkill pattern. Auto-saves that only touch
    // isEnabled / trigger will NOT create a new version snapshot.
    const contentChanged =
      (updates.name !== undefined && updates.name !== existing.name) ||
      (updates.description !== undefined && updates.description !== existing.description) ||
      (updates.skillId !== undefined && updates.skillId !== existing.skillId)
    // forceVersion (manual Save button) always creates a snapshot;
    // auto-saves only version when meaningful content changed AND enough time passed.
    const shouldVersion =
      (contentChanged || options?.forceVersion === true) &&
      this._shouldCreateVersion('workflow_versions', 'workflow_id', id, options?.forceVersion)
    const merged: Workflow = {
      ...existing,
      ...updates,
      id: existing.id,
      updatedAt: new Date().toISOString(),
      currentVersion: shouldVersion ? existing.currentVersion + 1 : existing.currentVersion,
    }
    this.db
      .prepare(
        `UPDATE workflows SET name=?, description=?, skill_id=?, trigger=?, is_enabled=?, current_version=?, tags=?, updated_at=? WHERE id=?`
      )
      .run(
        merged.name,
        merged.description,
        merged.skillId,
        merged.trigger,
        merged.isEnabled ? 1 : 0,
        merged.currentVersion,
        JSON.stringify(merged.tags ?? []),
        Date.now(),
        id
      )
    if (shouldVersion) {
      this._saveWorkflowVersion(merged)
      this._pruneWorkflowVersions(id)
    }
    return merged
  }

  deleteWorkflow(id: string): void {
    const wf = this.getWorkflow(id)
    if (wf?.isBuiltin) throw new Error(`Cannot delete built-in workflow: "${wf.name}"`)
    this.db.prepare('DELETE FROM workflows WHERE id = ?').run(id)
  }

  private _saveWorkflowVersion(wf: Workflow): void {
    const { currentVersion: _cv, ...snapshot } = wf
    this.db
      .prepare(
        `INSERT INTO workflow_versions (id, workflow_id, version, snapshot, created_at) VALUES (?, ?, ?, ?, ?)`
      )
      .run(uuidv4(), wf.id, wf.currentVersion, JSON.stringify(snapshot), Date.now())
  }

  private _pruneWorkflowVersions(workflowId: string, maxVersions = 20): void {
    const rows = this.db
      .prepare('SELECT id FROM workflow_versions WHERE workflow_id = ? ORDER BY version DESC')
      .all(workflowId) as any[]
    if (rows.length > maxVersions) {
      const toDelete = rows.slice(maxVersions).map((r) => r.id)
      const placeholders = toDelete.map(() => '?').join(',')
      this.db
        .prepare(`DELETE FROM workflow_versions WHERE id IN (${placeholders})`)
        .run(...toDelete)
    }
  }

  listWorkflowVersions(workflowId: string): WorkflowVersion[] {
    const rows = this.db
      .prepare('SELECT * FROM workflow_versions WHERE workflow_id = ? ORDER BY version DESC')
      .all(workflowId) as any[]
    return rows.map(
      (r) =>
        ({
          id: r.id,
          workflowId: r.workflow_id,
          version: r.version,
          snapshot: JSON.parse(r.snapshot),
          createdAt: new Date(r.created_at).toISOString(),
        }) as WorkflowVersion
    )
  }

  /** 3.5: Manually prune all but the N most-recent workflow versions. Returns remaining count. */
  pruneWorkflowVersions(workflowId: string, keep = 5): number {
    const rows = this.db
      .prepare('SELECT id FROM workflow_versions WHERE workflow_id = ? ORDER BY version DESC')
      .all(workflowId) as any[]
    if (rows.length <= keep) return rows.length
    const toDelete = rows.slice(keep).map((r: any) => r.id)
    const placeholders = toDelete.map(() => '?').join(',')
    this.db.prepare(`DELETE FROM workflow_versions WHERE id IN (${placeholders})`).run(...toDelete)
    return keep
  }

  restoreWorkflowVersion(workflowId: string, version: number): Workflow | null {
    const vRow = this.db
      .prepare('SELECT * FROM workflow_versions WHERE workflow_id = ? AND version = ?')
      .get(workflowId, version) as any
    if (!vRow) return null
    const snapshot = JSON.parse(vRow.snapshot) as Omit<Workflow, 'currentVersion'>
    // Restore steps
    this.db.prepare('DELETE FROM workflow_steps WHERE workflow_id = ?').run(workflowId)
    for (const step of snapshot.steps || []) {
      this.db
        .prepare(
          `INSERT INTO workflow_steps (id, workflow_id, step_order, name, description, step_type, condition_expr, prompt_template, output_format, on_success, on_failure, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          step.id,
          workflowId,
          step.stepOrder,
          step.name,
          step.description,
          step.stepType || 'prompt',
          step.conditionExpr || '',
          step.promptTemplate,
          step.outputFormat,
          step.onSuccess,
          step.onFailure,
          Date.now()
        )
    }
    return this.updateWorkflow(workflowId, {
      name: snapshot.name,
      description: snapshot.description,
      skillId: snapshot.skillId,
      trigger: snapshot.trigger,
      isEnabled: snapshot.isEnabled,
    })
  }

  // ─── Workflow Steps ────────────────────────────────────────────────────────

  addWorkflowStep(data: {
    workflowId: string
    name: string
    description?: string
    stepType?: StepType
    conditionExpr?: string
    promptTemplate?: string
    outputFormat?: OutputFormat
    onSuccess?: OnSuccess
    onFailure?: OnFailure
  }): WorkflowStep {
    const existing = this._getStepsForWorkflow(data.workflowId)
    const maxOrder = existing.length > 0 ? Math.max(...existing.map((s) => s.stepOrder)) : -1
    const step: WorkflowStep = {
      id: uuidv4(),
      workflowId: data.workflowId,
      stepOrder: maxOrder + 1,
      name: data.name,
      description: data.description || '',
      stepType: data.stepType || 'prompt',
      conditionExpr: data.conditionExpr || '',
      promptTemplate: data.promptTemplate || '',
      outputFormat: data.outputFormat || 'text',
      onSuccess: data.onSuccess || 'continue',
      onFailure: data.onFailure || 'retry:2',
      createdAt: new Date().toISOString(),
    }
    this.db
      .prepare(
        `INSERT INTO workflow_steps (id, workflow_id, step_order, name, description, step_type, condition_expr, prompt_template, output_format, on_success, on_failure, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        step.id,
        step.workflowId,
        step.stepOrder,
        step.name,
        step.description,
        step.stepType,
        step.conditionExpr,
        step.promptTemplate,
        step.outputFormat,
        step.onSuccess,
        step.onFailure,
        Date.now()
      )
    return step
  }

  updateWorkflowStep(
    stepId: string,
    updates: Partial<Omit<WorkflowStep, 'id' | 'workflowId' | 'stepOrder' | 'createdAt'>>
  ): WorkflowStep | null {
    const row = this.db.prepare('SELECT * FROM workflow_steps WHERE id = ?').get(stepId) as any
    if (!row) return null
    const existing = this.rowToStep(row)
    const merged = { ...existing, ...updates }
    this.db
      .prepare(
        `UPDATE workflow_steps SET name=?, description=?, step_type=?, condition_expr=?, prompt_template=?, output_format=?, on_success=?, on_failure=? WHERE id=?`
      )
      .run(
        merged.name,
        merged.description,
        merged.stepType,
        merged.conditionExpr,
        merged.promptTemplate,
        merged.outputFormat,
        merged.onSuccess,
        merged.onFailure,
        stepId
      )
    return merged
  }

  deleteWorkflowStep(stepId: string): void {
    this.db.prepare('DELETE FROM workflow_steps WHERE id = ?').run(stepId)
  }

  reorderWorkflowSteps(workflowId: string, orderedIds: string[]): void {
    const stmt = this.db.prepare(
      'UPDATE workflow_steps SET step_order = ? WHERE id = ? AND workflow_id = ?'
    )
    for (let i = 0; i < orderedIds.length; i++) {
      stmt.run(i, orderedIds[i], workflowId)
    }
  }

  // ─── Session ↔ Workflow ────────────────────────────────────────────────────

  getSessionWorkflow(sessionId: string): SessionWorkflow | null {
    const row = this.db
      .prepare('SELECT * FROM session_workflow WHERE session_id = ?')
      .get(sessionId) as any
    if (!row) return null
    return {
      sessionId: row.session_id,
      workflowId: row.workflow_id,
      currentStep: row.current_step,
      status: row.status,
      startedAt: row.started_at ? new Date(row.started_at).toISOString() : null,
    }
  }

  applyWorkflowToSession(sessionId: string, workflowId: string): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO session_workflow (session_id, workflow_id, current_step, status, started_at)
         VALUES (?, ?, 0, 'idle', NULL)`
      )
      .run(sessionId, workflowId)
  }

  detachWorkflowFromSession(sessionId: string): void {
    this.db.prepare('DELETE FROM session_workflow WHERE session_id = ?').run(sessionId)
  }

  advanceWorkflowStep(sessionId: string): SessionWorkflow | null {
    const sw = this.getSessionWorkflow(sessionId)
    if (!sw) return null
    const wf = this.getWorkflow(sw.workflowId)
    if (!wf) return null
    const nextStep = sw.currentStep + 1
    const isComplete = nextStep >= wf.steps.length
    const newStatus = isComplete ? 'completed' : 'running'
    this.db
      .prepare(`UPDATE session_workflow SET current_step = ?, status = ? WHERE session_id = ?`)
      .run(isComplete ? sw.currentStep : nextStep, newStatus, sessionId)
    return this.getSessionWorkflow(sessionId)
  }

  updateWorkflowSessionStatus(sessionId: string, status: SessionWorkflow['status']): void {
    this.db
      .prepare('UPDATE session_workflow SET status = ? WHERE session_id = ?')
      .run(status, sessionId)
  }

  /** Reset a completed workflow session back to idle at step 0 so it can run again. */
  resetWorkflowSession(sessionId: string): SessionWorkflow | null {
    this.db
      .prepare(`UPDATE session_workflow SET status = 'idle', current_step = 0 WHERE session_id = ?`)
      .run(sessionId)
    return this.getSessionWorkflow(sessionId)
  }

  // ─── Migration V8: Boards ───────────────────────────────────────────────

  private migrateV8(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS boards (
        id            TEXT PRIMARY KEY,
        name          TEXT NOT NULL,
        description   TEXT NOT NULL DEFAULT '',
        spec          TEXT NOT NULL,
        layout        TEXT NOT NULL DEFAULT '[]',
        tags          TEXT NOT NULL DEFAULT '[]',
        is_builtin    INTEGER NOT NULL DEFAULT 0,
        current_version INTEGER NOT NULL DEFAULT 1,
        created_at    INTEGER NOT NULL,
        updated_at    INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS board_versions (
        id            TEXT PRIMARY KEY,
        board_id      TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        version       INTEGER NOT NULL,
        spec          TEXT NOT NULL,
        layout        TEXT NOT NULL,
        snapshot_at   INTEGER NOT NULL,
        label         TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS board_sources (
        id            TEXT PRIMARY KEY,
        board_id      TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        source_type   TEXT NOT NULL,
        config        TEXT NOT NULL DEFAULT '{}',
        query         TEXT NOT NULL DEFAULT '',
        alias         TEXT NOT NULL,
        schema_hint   TEXT NOT NULL DEFAULT '[]',
        cache_mode    TEXT NOT NULL DEFAULT 'schema-only',
        created_at    INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS board_schedules (
        id            TEXT PRIMARY KEY,
        board_id      TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        cadence_type  TEXT NOT NULL DEFAULT 'manual',
        cadence_expr  TEXT NOT NULL DEFAULT '',
        is_enabled    INTEGER NOT NULL DEFAULT 1,
        last_run_at   INTEGER,
        next_run_at   INTEGER,
        last_status   TEXT NOT NULL DEFAULT 'idle',
        last_error    TEXT NOT NULL DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS session_board (
        session_id    TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
        board_id      TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        PRIMARY KEY (session_id, board_id)
      );

      CREATE TABLE IF NOT EXISTS board_qa (
        id            TEXT PRIMARY KEY,
        board_id      TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
        session_id    TEXT,
        question      TEXT NOT NULL,
        answer        TEXT NOT NULL DEFAULT '{}',
        data_snapshot TEXT NOT NULL DEFAULT '',
        created_at    INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_board_versions_board ON board_versions(board_id, version);
      CREATE INDEX IF NOT EXISTS idx_board_sources_board ON board_sources(board_id);
      CREATE INDEX IF NOT EXISTS idx_board_qa_board ON board_qa(board_id, created_at);

      PRAGMA user_version = 8;
    `)
    log.info('Applied DB migration v8 (Boards)')
  }

  // ─── Boards ─────────────────────────────────────────────────────────────

  // ─── Migration V9: NAE task state persistence ────────────────────────

  private migrateV9(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS task_states (
        session_id    TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        task_state    TEXT NOT NULL,
        updated_at    INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_task_states_session ON task_states(session_id);

      PRAGMA user_version = 9;
    `)
    log.info('Applied DB migration v9 (NAE task state persistence)')
  }

  // ─── Task state (NAE) ─────────────────────────────────────────────────

  getTaskState(sessionId: string): Record<string, unknown> | null {
    const row = this.db
      .prepare('SELECT task_state FROM task_states WHERE session_id = ?')
      .get(sessionId) as any
    if (!row?.task_state) return null
    try {
      return JSON.parse(row.task_state) as Record<string, unknown>
    } catch {
      return null
    }
  }

  saveTaskState(sessionId: string, taskState: Record<string, unknown>): void {
    const json = JSON.stringify(taskState)
    this.db
      .prepare(
        `INSERT INTO task_states (session_id, task_state, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           task_state = excluded.task_state,
           updated_at = excluded.updated_at`
      )
      .run(sessionId, json, Date.now())
  }

  deleteTaskState(sessionId: string): void {
    this.db.prepare('DELETE FROM task_states WHERE session_id = ?').run(sessionId)
  }

  // ─── Migration V10: NAE conversation summaries ────────────────────────

  private migrateV10(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversation_summaries (
        session_id          TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
        rolling_summary     TEXT NOT NULL DEFAULT '',
        recent_turns_json   TEXT NOT NULL DEFAULT '[]',
        updated_at          INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_conversation_summaries_session ON conversation_summaries(session_id);

      PRAGMA user_version = 10;
    `)
    log.info('Applied DB migration v10 (NAE conversation summaries)')
  }

  // ─── Conversation summaries (NAE) ─────────────────────────────────────

  getConversationSummary(
    sessionId: string
  ): { rollingSummary: string; recentTurnsJson: string } | null {
    const row = this.db
      .prepare(
        'SELECT rolling_summary, recent_turns_json FROM conversation_summaries WHERE session_id = ?'
      )
      .get(sessionId) as any
    if (!row) return null
    return {
      rollingSummary: row.rolling_summary ?? '',
      recentTurnsJson: row.recent_turns_json ?? '[]',
    }
  }

  saveConversationSummary(
    sessionId: string,
    rollingSummary: string,
    recentTurnsJson: string
  ): void {
    this.db
      .prepare(
        `INSERT INTO conversation_summaries (session_id, rolling_summary, recent_turns_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           rolling_summary = excluded.rolling_summary,
           recent_turns_json = excluded.recent_turns_json,
           updated_at = excluded.updated_at`
      )
      .run(sessionId, rollingSummary, recentTurnsJson, Date.now())
  }

  deleteConversationSummary(sessionId: string): void {
    this.db.prepare('DELETE FROM conversation_summaries WHERE session_id = ?').run(sessionId)
  }

  private rowToBoard(row: any): Board {
    return {
      id: row.id,
      name: row.name,
      description: row.description || '',
      spec: JSON.parse(row.spec || '{"panels":[]}') as BoardSpec,
      layout: JSON.parse(row.layout || '[]') as LayoutItem[],
      tags: JSON.parse(row.tags || '[]') as string[],
      isBuiltin: row.is_builtin === 1,
      currentVersion: row.current_version || 1,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
    }
  }

  listBoards(): Board[] {
    const rows = this.db.prepare('SELECT * FROM boards ORDER BY updated_at DESC').all()
    return rows.map((r: any) => this.rowToBoard(r))
  }

  getBoard(id: string): Board | null {
    const row = this.db.prepare('SELECT * FROM boards WHERE id = ?').get(id) as any
    return row ? this.rowToBoard(row) : null
  }

  createBoard(data: {
    name: string
    description?: string
    spec: BoardSpec
    layout?: LayoutItem[]
    tags?: string[]
    isBuiltin?: boolean
  }): Board {
    const id = uuidv4()
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO boards (id, name, description, spec, layout, tags, is_builtin, current_version, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
      )
      .run(
        id,
        data.name,
        data.description ?? '',
        JSON.stringify(data.spec),
        JSON.stringify(data.layout ?? []),
        JSON.stringify(data.tags ?? []),
        data.isBuiltin ? 1 : 0,
        now,
        now
      )
    this._saveBoardVersion(id)
    return this.getBoard(id)!
  }

  updateBoard(
    id: string,
    updates: Partial<Omit<Board, 'id' | 'createdAt' | 'currentVersion'>>,
    options?: { forceVersion?: boolean }
  ): Board | null {
    const board = this.getBoard(id)
    if (!board) return null
    const now = Date.now()
    const sets: string[] = ['updated_at = ?']
    const vals: any[] = [now]

    if (updates.name !== undefined) {
      sets.push('name = ?')
      vals.push(updates.name)
    }
    if (updates.description !== undefined) {
      sets.push('description = ?')
      vals.push(updates.description)
    }
    if (updates.spec !== undefined) {
      sets.push('spec = ?')
      vals.push(JSON.stringify(updates.spec))
    }
    if (updates.layout !== undefined) {
      sets.push('layout = ?')
      vals.push(JSON.stringify(updates.layout))
    }
    if (updates.tags !== undefined) {
      sets.push('tags = ?')
      vals.push(JSON.stringify(updates.tags))
    }

    vals.push(id)
    this.db.prepare(`UPDATE boards SET ${sets.join(', ')} WHERE id = ?`).run(...vals)

    // Auto-version on meaningful changes
    const specChanged = updates.spec !== undefined
    const layoutChanged = updates.layout !== undefined
    if (specChanged || layoutChanged || options?.forceVersion) {
      this._saveBoardVersion(id)
    }

    return this.getBoard(id)
  }

  deleteBoard(id: string): void {
    this.db.prepare('DELETE FROM boards WHERE id = ?').run(id)
  }

  private _saveBoardVersion(boardId: string): void {
    const board = this.getBoard(boardId)
    if (!board) return

    const versions = this.listBoardVersions(boardId)
    const nextVersion = versions.length > 0 ? Math.max(...versions.map((v) => v.version)) + 1 : 1

    const vId = uuidv4()
    this.db
      .prepare(
        `INSERT INTO board_versions (id, board_id, version, spec, layout, snapshot_at, label)
         VALUES (?, ?, ?, ?, ?, ?, '')`
      )
      .run(
        vId,
        boardId,
        nextVersion,
        JSON.stringify(board.spec),
        JSON.stringify(board.layout),
        Date.now()
      )

    this.db.prepare('UPDATE boards SET current_version = ? WHERE id = ?').run(nextVersion, boardId)

    // Auto-prune to keep only latest 20
    this.pruneBoardVersions(boardId, 20)
  }

  listBoardVersions(boardId: string): BoardVersion[] {
    const rows = this.db
      .prepare('SELECT * FROM board_versions WHERE board_id = ? ORDER BY version DESC')
      .all(boardId) as any[]
    return rows.map((r) => ({
      id: r.id,
      boardId: r.board_id,
      version: r.version,
      spec: JSON.parse(r.spec) as BoardSpec,
      layout: JSON.parse(r.layout) as LayoutItem[],
      snapshotAt: new Date(r.snapshot_at).toISOString(),
      label: r.label || '',
    }))
  }

  restoreBoardVersion(boardId: string, version: number): Board | null {
    const row = this.db
      .prepare('SELECT * FROM board_versions WHERE board_id = ? AND version = ?')
      .get(boardId, version) as any
    if (!row) return null
    return this.updateBoard(
      boardId,
      {
        spec: JSON.parse(row.spec),
        layout: JSON.parse(row.layout),
      },
      { forceVersion: true }
    )
  }

  pruneBoardVersions(boardId: string, keep: number = 20): number {
    const count = (
      this.db
        .prepare('SELECT COUNT(*) as cnt FROM board_versions WHERE board_id = ?')
        .get(boardId) as any
    ).cnt
    if (count <= keep) return 0
    const toDelete = count - keep
    this.db
      .prepare(
        `DELETE FROM board_versions WHERE id IN (
          SELECT id FROM board_versions WHERE board_id = ? ORDER BY version ASC LIMIT ?
        )`
      )
      .run(boardId, toDelete)
    return toDelete
  }

  // ─── Board Sources ─────────────────────────────────────────────────────

  listBoardSources(boardId: string): BoardSource[] {
    const rows = this.db
      .prepare('SELECT * FROM board_sources WHERE board_id = ? ORDER BY created_at ASC')
      .all(boardId) as any[]
    return rows.map((r) => ({
      id: r.id,
      boardId: r.board_id,
      sourceType: r.source_type as BoardSourceType,
      config: JSON.parse(r.config || '{}'),
      query: r.query || '',
      alias: r.alias,
      schemaHint: JSON.parse(r.schema_hint || '[]') as ColumnSchema[],
      cacheMode: (r.cache_mode || 'schema-only') as CacheMode,
      createdAt: new Date(r.created_at).toISOString(),
    }))
  }

  addBoardSource(data: {
    boardId: string
    sourceType: BoardSourceType
    config?: Record<string, unknown>
    query?: string
    alias: string
    schemaHint?: ColumnSchema[]
    cacheMode?: CacheMode
  }): BoardSource {
    const id = uuidv4()
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO board_sources (id, board_id, source_type, config, query, alias, schema_hint, cache_mode, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        data.boardId,
        data.sourceType,
        JSON.stringify(data.config ?? {}),
        data.query ?? '',
        data.alias,
        JSON.stringify(data.schemaHint ?? []),
        data.cacheMode ?? 'schema-only',
        now
      )
    return this.listBoardSources(data.boardId).find((s) => s.id === id)!
  }

  removeBoardSource(sourceId: string): void {
    this.db.prepare('DELETE FROM board_sources WHERE id = ?').run(sourceId)
  }

  updateBoardSource(
    sourceId: string,
    updates: {
      config?: Record<string, unknown>
      query?: string
      alias?: string
      cacheMode?: string
    }
  ): void {
    const sets: string[] = []
    const args: unknown[] = []
    if (updates.config !== undefined) {
      sets.push('config = ?')
      args.push(JSON.stringify(updates.config))
    }
    if (updates.query !== undefined) {
      sets.push('query = ?')
      args.push(updates.query)
    }
    if (updates.alias !== undefined) {
      sets.push('alias = ?')
      args.push(updates.alias)
    }
    if (updates.cacheMode !== undefined) {
      sets.push('cache_mode = ?')
      args.push(updates.cacheMode)
    }
    if (sets.length === 0) return
    args.push(sourceId)
    this.db.prepare(`UPDATE board_sources SET ${sets.join(', ')} WHERE id = ?`).run(...args)
  }

  updateBoardSourceSchema(sourceId: string, schemaHint: ColumnSchema[]): void {
    this.db
      .prepare('UPDATE board_sources SET schema_hint = ? WHERE id = ?')
      .run(JSON.stringify(schemaHint), sourceId)
  }

  // ─── Board Schedules ───────────────────────────────────────────────────

  getBoardSchedule(boardId: string): BoardSchedule | null {
    const row = this.db
      .prepare('SELECT * FROM board_schedules WHERE board_id = ?')
      .get(boardId) as any
    if (!row) return null
    return {
      id: row.id,
      boardId: row.board_id,
      cadenceType: row.cadence_type as CadenceType,
      cadenceExpr: row.cadence_expr,
      isEnabled: row.is_enabled === 1,
      lastRunAt: row.last_run_at ? new Date(row.last_run_at).toISOString() : undefined,
      nextRunAt: row.next_run_at ? new Date(row.next_run_at).toISOString() : undefined,
      lastStatus: (row.last_status || 'idle') as ScheduleStatus,
      lastError: row.last_error || '',
    }
  }

  setBoardSchedule(data: {
    boardId: string
    cadenceType: CadenceType
    cadenceExpr: string
    isEnabled?: boolean
  }): BoardSchedule {
    const existing = this.getBoardSchedule(data.boardId)
    if (existing) {
      this.db
        .prepare(
          `UPDATE board_schedules SET cadence_type = ?, cadence_expr = ?, is_enabled = ? WHERE board_id = ?`
        )
        .run(data.cadenceType, data.cadenceExpr, data.isEnabled === false ? 0 : 1, data.boardId)
    } else {
      const id = uuidv4()
      this.db
        .prepare(
          `INSERT INTO board_schedules (id, board_id, cadence_type, cadence_expr, is_enabled)
           VALUES (?, ?, ?, ?, ?)`
        )
        .run(id, data.boardId, data.cadenceType, data.cadenceExpr, data.isEnabled === false ? 0 : 1)
    }
    return this.getBoardSchedule(data.boardId)!
  }

  updateBoardScheduleStatus(
    boardId: string,
    status: ScheduleStatus,
    error?: string,
    nextRunAt?: number
  ): void {
    const sets = ['last_status = ?']
    const vals: any[] = [status]
    if (status === 'success' || status === 'error') {
      sets.push('last_run_at = ?')
      vals.push(Date.now())
    }
    if (error !== undefined) {
      sets.push('last_error = ?')
      vals.push(error)
    }
    if (nextRunAt !== undefined) {
      sets.push('next_run_at = ?')
      vals.push(nextRunAt)
    }
    vals.push(boardId)
    this.db.prepare(`UPDATE board_schedules SET ${sets.join(', ')} WHERE board_id = ?`).run(...vals)
  }

  // ─── Board Q&A ─────────────────────────────────────────────────────────

  addBoardQA(data: {
    boardId: string
    sessionId?: string
    question: string
    answer: Record<string, unknown>
    dataSnapshot?: unknown
  }): BoardQA {
    const id = uuidv4()
    const now = Date.now()
    this.db
      .prepare(
        `INSERT INTO board_qa (id, board_id, session_id, question, answer, data_snapshot, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        data.boardId,
        data.sessionId ?? null,
        data.question,
        JSON.stringify(data.answer),
        data.dataSnapshot ? JSON.stringify(data.dataSnapshot) : '',
        now
      )
    return this.listBoardQA(data.boardId, 1)[0]
  }

  listBoardQA(boardId: string, limit: number = 50): BoardQA[] {
    const rows = this.db
      .prepare('SELECT * FROM board_qa WHERE board_id = ? ORDER BY created_at ASC LIMIT ?')
      .all(boardId, limit) as any[]
    return rows.map((r) => ({
      id: r.id,
      boardId: r.board_id,
      sessionId: r.session_id || undefined,
      question: r.question,
      answer: JSON.parse(r.answer || '{}'),
      dataSnapshot: r.data_snapshot ? JSON.parse(r.data_snapshot) : undefined,
      createdAt: new Date(r.created_at).toISOString(),
    }))
  }

  // ─── Board ↔ Session Binding ───────────────────────────────────────────

  applyBoardToSession(sessionId: string, boardId: string): void {
    // Ensure the session row exists (explain/summary panels use synthetic session IDs
    // that are never created via the standard session flow, so we auto-create them).
    const now = Date.now()
    this.db
      .prepare(
        `INSERT OR IGNORE INTO sessions (id, title, created_at, updated_at)
         VALUES (?, 'Board QA', ?, ?)`
      )
      .run(sessionId, now, now)
    this.db.prepare('DELETE FROM session_board WHERE session_id = ?').run(sessionId)
    this.db
      .prepare('INSERT INTO session_board (session_id, board_id) VALUES (?, ?)')
      .run(sessionId, boardId)
  }

  detachBoardFromSession(sessionId: string): void {
    this.db.prepare('DELETE FROM session_board WHERE session_id = ?').run(sessionId)
  }

  getSessionBoard(sessionId: string): Board | null {
    const row = this.db
      .prepare(
        `SELECT b.* FROM boards b
         JOIN session_board sb ON b.id = sb.board_id
         WHERE sb.session_id = ?`
      )
      .get(sessionId) as any
    return row ? this.rowToBoard(row) : null
  }
}
