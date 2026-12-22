/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * IPC handlers for the Boards feature.
 * Mirrors the pattern from skill-ipc-handlers.ts.
 */

import { ipcMain, type BrowserWindow } from 'electron'
import type { DatabaseManager } from './db'
import type { BoardCacheManager } from './board-cache'
import type { RefreshScheduler } from './board-refresh-scheduler'
import type { NAEManager } from './nae-manager'
import { createConnector } from './connectors/connector-interface'
import { buildBoardQAContext, buildSpecGenerationPrompt } from './board-qa-context'
import { configWithSecrets, migrateBoardSecrets, splitSecrets } from './board-source-secrets'
import { CredentialStore } from './credential-store'
import { IPC } from '../shared/constants'
import { log } from './logger'

function h(
  channel: string,
  fn: (_event: Electron.IpcMainInvokeEvent, args: any) => Promise<any>
): void {
  ipcMain.handle(channel, async (event, args) => {
    try {
      const data = await fn(event, args)
      return { ok: true, data }
    } catch (e) {
      log.error(`Board IPC error [${channel}]:`, e)
      const message = e instanceof Error ? e.message : String(e)
      return { ok: false, error: message }
    }
  })
}

export function setupBoardIpcHandlers(
  mainWindow: BrowserWindow | null,
  db: DatabaseManager,
  cache?: BoardCacheManager,
  scheduler?: RefreshScheduler,
  naeManager?: NAEManager
): void {
  migrateBoardSecrets(db)

  // ─── Board CRUD ───────────────────────────────────────────────────────

  h(IPC.BOARDS_LIST, async () => db.listBoards())

  h(IPC.BOARDS_GET, async (_e, a) => {
    const board = db.getBoard(a.id)
    if (!board) throw new Error(`Board ${a.id} not found`)
    return board
  })

  h(IPC.BOARDS_CREATE, async (_e, a) => db.createBoard(a))

  h(IPC.BOARDS_UPDATE, async (_e, a) => {
    const { id, forceVersion, ...updates } = a
    const board = db.updateBoard(id, updates, { forceVersion: forceVersion === true })
    if (!board) throw new Error(`Board ${id} not found`)
    return board
  })

  h(IPC.BOARDS_DELETE, async (_e, a) => {
    // Stop scheduler + file watchers for this board
    if (scheduler) await scheduler.stopBoard(a.id)
    const sourceIds = db.listBoardSources(a.id).map((s) => s.id)
    db.deleteBoard(a.id)
    CredentialStore.deleteBoardSecrets(sourceIds)
  })

  h(IPC.BOARDS_EXPORT, async (_e, a) => {
    const settings = getBoardSettings()
    if (settings.disableExport) {
      throw new Error("Data export is disabled by your organization's privacy policy")
    }
    const board = db.getBoard(a.id)
    if (!board) throw new Error(`Board ${a.id} not found`)
    const sources = db.listBoardSources(a.id)
    const schedule = db.getBoardSchedule(a.id)
    // Strip credentials from sources before export
    const safeSources = sources.map((s) => ({ ...s, config: {} }))
    return JSON.stringify({ board, sources: safeSources, schedule }, null, 2)
  })

  h(IPC.BOARDS_IMPORT, async (_e, a) => {
    let data: any
    try {
      data = JSON.parse(a.json)
    } catch {
      throw new Error('Invalid JSON — file is not valid JSON')
    }

    // Support both { board: {...} } and flat board objects
    const boardData = data.board || data
    if (!boardData?.name || typeof boardData.name !== 'string') {
      throw new Error('Invalid board: missing required "name" field')
    }
    if (!boardData?.spec || typeof boardData.spec !== 'object') {
      throw new Error('Invalid board: missing required "spec" field')
    }

    const board = db.createBoard({
      name: boardData.name,
      description: boardData.description || '',
      spec: boardData.spec,
      layout: boardData.layout || [],
      tags: boardData.tags || [],
      isBuiltin: false,
    })

    // Import sources if present (without credentials)
    if (Array.isArray(data.sources)) {
      for (const src of data.sources) {
        db.addBoardSource({
          boardId: board.id,
          sourceType: src.sourceType,
          alias: src.alias,
          query: src.query || '',
          schemaHint: src.schemaHint || [],
          cacheMode: src.cacheMode || 'schema-only',
        })
      }
    }

    // Import schedule if present
    if (data.schedule?.cadenceType) {
      db.setBoardSchedule({
        boardId: board.id,
        cadenceType: data.schedule.cadenceType,
        cadenceExpr: data.schedule.cadenceExpr || '',
        isEnabled: data.schedule.isEnabled !== false,
      })
    }

    return board
  })

  h(IPC.BOARDS_DUPLICATE, async (_e, a) => {
    const board = db.getBoard(a.id)
    if (!board) throw new Error(`Board ${a.id} not found`)
    return db.createBoard({
      name: `Copy of ${board.name}`,
      description: board.description,
      spec: board.spec,
      layout: board.layout,
      tags: board.tags,
      isBuiltin: false,
    })
  })

  // ─── Versions ─────────────────────────────────────────────────────────

  h(IPC.BOARDS_LIST_VERSIONS, async (_e, a) => db.listBoardVersions(a.boardId))

  h(IPC.BOARDS_RESTORE_VERSION, async (_e, a) => {
    const board = db.restoreBoardVersion(a.boardId, a.version)
    if (!board) throw new Error(`Version ${a.version} not found for board ${a.boardId}`)
    return board
  })

  h(IPC.BOARDS_PRUNE_VERSIONS, async (_e, a: { boardId: string; keepCount?: number }) => {
    db.pruneBoardVersions(a.boardId, a.keepCount ?? 20)
  })

  // ─── Sources ──────────────────────────────────────────────────────────

  h(IPC.BOARD_SOURCES_LIST, async (_e, a) => db.listBoardSources(a.boardId))

  h(IPC.BOARD_SOURCES_ADD, async (_e, a) => {
    const settings = getBoardSettings()
    // Determine effective cache mode: use provided value, fall back to default from settings
    let effectiveCacheMode = a.cacheMode ?? settings.defaultCacheMode
    // Enforce: disable full cache for external (non-file) sources
    if (
      settings.disableFullCacheExternal &&
      a.sourceType !== 'file' &&
      effectiveCacheMode === 'full'
    ) {
      effectiveCacheMode = 'schema-only'
    }
    const { copySecretsFrom, ...input } = a
    const { publicConfig, secrets } = splitSecrets(input.config)
    const source = db.addBoardSource({ ...input, config: publicConfig })
    if (copySecretsFrom) {
      CredentialStore.saveBoardSecrets(source.id, CredentialStore.getBoardSecrets(copySecretsFrom))
    }
    CredentialStore.saveBoardSecrets(source.id, secrets)
    // For file sources, eagerly ingest into the cache so schema is available for spec generation.
    // Accept both 'filePath' (BoardSourceManager) and legacy 'path' (BoardBuilder) config keys.
    const eagerFilePath = a.config?.filePath ?? a.config?.path
    if (source && a.sourceType === 'file' && eagerFilePath && cache) {
      try {
        const filePath = String(eagerFilePath)
        await cache.ingestFile(
          source.boardId,
          source.id,
          source.alias,
          filePath,
          effectiveCacheMode
        )
        // Persist discovered schema back to DB so AI prompt has column info
        const schema = await cache.schema(source.boardId, source.alias, effectiveCacheMode)
        if (schema.length > 0) {
          db.updateBoardSourceSchema(source.id, schema)
        }
      } catch (e) {
        log.warn(`BOARD_SOURCES_ADD: eager ingest failed for ${a.alias}:`, e)
      }
    }
    return source
  })

  h(IPC.BOARD_SOURCES_UPDATE, async (_e, a) => {
    const updates = { ...a.updates }
    if (updates.config) {
      const { publicConfig, secrets } = splitSecrets(updates.config)
      CredentialStore.saveBoardSecrets(a.sourceId, secrets)
      updates.config = publicConfig
    }
    db.updateBoardSource(a.sourceId, updates)
  })

  h(IPC.BOARD_SOURCES_REMOVE, async (_e, a) => {
    db.removeBoardSource(a.sourceId)
    CredentialStore.deleteBoardSecrets([a.sourceId])
  })

  h(IPC.BOARD_SOURCES_TEST, async (_e, a) => {
    const source = db.listBoardSources(a.boardId || '').find((s) => s.id === a.sourceId)
    if (!source) throw new Error(`Source ${a.sourceId} not found`)
    const connector = createConnector(source.sourceType, configWithSecrets(source), source.query)
    try {
      return await connector.testConnection()
    } finally {
      await connector.dispose()
    }
  })

  h(IPC.BOARD_SOURCES_DISCOVER_SCHEMA, async (_e, a) => {
    const source = db.listBoardSources(a.boardId || '').find((s) => s.id === a.sourceId)
    if (!source) throw new Error(`Source ${a.sourceId} not found`)

    // For file sources, prefer DuckDB cache schema discovery — it supports all file
    // types (CSV, JSON, TSV, Parquet) whereas FileConnector only handles CSV/JSON/TSV.
    // Fall back to connector-level discovery for DB / MCP sources.
    if (source.sourceType === 'file' && cache) {
      // Re-ingest if not yet in cache (e.g. first open after restart)
      const existingSchema = await cache.schema(a.boardId, source.alias, source.cacheMode ?? 'full')
      if (existingSchema.length > 0) {
        db.updateBoardSourceSchema(source.id, existingSchema)
        return existingSchema
      }
      // Attempt to ingest from file then read schema
      const filePath = (source.config.filePath ?? source.config.path) as string | undefined
      if (filePath) {
        await cache.ingestFile(
          a.boardId,
          source.id,
          source.alias,
          filePath,
          source.cacheMode ?? 'full'
        )
        const schema = await cache.schema(a.boardId, source.alias, source.cacheMode ?? 'full')
        if (schema.length > 0) {
          db.updateBoardSourceSchema(source.id, schema)
        }
        return schema
      }
    }

    // Connector-based discovery for DB / MCP sources
    const connector = createConnector(source.sourceType, configWithSecrets(source), source.query)
    try {
      const schema = await connector.discoverSchema()
      if (schema.length > 0) {
        db.updateBoardSourceSchema(source.id, schema)
      }
      return schema
    } finally {
      await connector.dispose()
    }
  })

  // ─── Schedule ─────────────────────────────────────────────────────────

  h(IPC.BOARD_SCHEDULE_GET, async (_e, a) => db.getBoardSchedule(a.boardId))

  h(IPC.BOARD_SCHEDULE_SET, async (_e, a) => db.setBoardSchedule(a))

  h(IPC.BOARD_REFRESH_TRIGGER, async (_e, a) => {
    if (!scheduler) throw new Error('Refresh scheduler not initialized')
    await scheduler.refreshBoard(a.boardId)
  })

  h(IPC.BOARD_REFRESH_STATUS, async (_e, a) => {
    const schedule = db.getBoardSchedule(a.boardId)
    return {
      status: schedule?.lastStatus ?? 'idle',
      lastRefresh: schedule?.lastRunAt,
      nextRefresh: schedule?.nextRunAt,
    }
  })

  // ─── Cache ────────────────────────────────────────────────────────────

  h(IPC.BOARD_CACHE_QUERY, async (_e, a) => {
    if (!cache) return { columns: [], rows: [], rowCount: 0 }
    // Determine cache mode from the board's first source (or default to 'full')
    const sources = db.listBoardSources(a.boardId)
    const cacheMode = sources[0]?.cacheMode ?? 'full'
    try {
      return await cache.query(a.boardId, a.sql, cacheMode)
    } catch (err: any) {
      // If table doesn't exist (cache was purged), return empty result.
      // The viewer's auto-refresh will detect empty data and trigger a refresh.
      const msg = String(err?.message ?? err?.toString?.() ?? JSON.stringify(err))
      const isMissingTable = msg.includes('does not exist') || msg.includes('Catalog Error')
      if (isMissingTable) {
        log.debug(`Cache miss for board ${a.boardId} — table not yet available`)
        return { columns: [], rows: [], rowCount: 0 }
      }
      throw err
    }
  })

  h(IPC.BOARD_CACHE_SCHEMA, async (_e, a) => {
    if (!cache) return []
    const sources = db.listBoardSources(a.boardId)
    const source = sources.find((s) => s.alias === a.alias)
    const cacheMode = source?.cacheMode ?? 'full'
    return await cache.schema(a.boardId, a.alias, cacheMode)
  })

  // ─── Q&A ──────────────────────────────────────────────────────────────

  h(IPC.BOARD_QA_HISTORY, async (_e, a) => db.listBoardQA(a.boardId, a.limit))

  // ─── Session binding ──────────────────────────────────────────────────

  h(IPC.BOARD_APPLY_SESSION, async (_e, a) => {
    db.applyBoardToSession(a.sessionId, a.boardId)
  })

  h(IPC.BOARD_DETACH_SESSION, async (_e, a) => {
    db.detachBoardFromSession(a.sessionId)
  })

  h(IPC.BOARD_GET_SESSION, async (_e, a) => db.getSessionBoard(a.sessionId))

  // ─── Board Settings ──────────────────────────────────────────────────

  const DEFAULT_BOARD_SETTINGS = {
    defaultCacheMode: 'schema-only' as const,
    encryptCache: false,
    autoPurgeDays: 7,
    maxCacheSizeMB: 2048,
    allowQADataSnapshots: false,
    disableFullCacheExternal: false,
    disableExport: false,
  }

  /** Read current board privacy settings (used across multiple handlers). */
  function getBoardSettings(): typeof DEFAULT_BOARD_SETTINGS {
    return db.getSetting('boardSettings', DEFAULT_BOARD_SETTINGS)
  }

  h(IPC.BOARD_SETTINGS_GET, async () => {
    return getBoardSettings()
  })

  h(IPC.BOARD_SETTINGS_SAVE, async (_e, settings) => {
    db.setSetting('boardSettings', settings)
  })

  // ─── Q&A Ask ──────────────────────────────────────────────────────────

  h(IPC.BOARD_QA_ASK, async (_e, a) => {
    if (!naeManager) throw new Error('NAE engine not initialized — cannot ask board questions')
    if (!cache) throw new Error('Board cache not initialized')

    const { boardId, sessionId, question } = a
    const boardContext = await buildBoardQAContext(db, cache, boardId)
    if (!boardContext) throw new Error(`Board ${boardId} not found`)

    // Ensure session is bound to this board
    db.applyBoardToSession(sessionId, boardId)

    // Load prior conversation
    const allDbMessages = db
      .listMessages(sessionId)
      .filter((m: any) => m.role === 'user' || m.role === 'assistant')
    const priorMessages = allDbMessages
      .slice(-40)
      .map((m: any) => ({ role: m.role as 'user' | 'assistant', content: m.content }))

    // Register a one-shot hook: when the answer arrives, persist it to board_qa
    // and emit EVT_BOARD_QA_FINAL so the renderer can reload history immediately
    naeManager.registerFinalHook(sessionId, (payload) => {
      try {
        const settings = getBoardSettings()
        // When Q&A data snapshots are disabled, save text only (no raw data slices)
        const answer = settings.allowQADataSnapshots
          ? { text: payload.content, sourcesUsed: [], queriesUsed: [], reasoningSteps: [] }
          : { text: payload.content, sourcesUsed: [], queriesUsed: [], reasoningSteps: [] }
        db.addBoardQA({
          boardId,
          sessionId,
          question,
          answer,
        })
      } catch (e) {
        log.error('Failed to save board QA to DB:', e)
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(IPC.EVT_BOARD_QA_FINAL, { boardId, sessionId })
      }
    })

    // Send to NAE with board context injected
    naeManager.sendQuery({
      sessionId,
      queryId: a.queryId || `board-qa-${Date.now()}`,
      query: question,
      context: boardContext.contextString,
      priorMessages: priorMessages.length > 0 ? priorMessages : undefined,
    })
  })

  // ─── NL → Spec Generation ────────────────────────────────────────────

  h(IPC.BOARD_GENERATE_SPEC, async (_e, a) => {
    if (!naeManager) throw new Error('NAE engine not initialized — cannot generate board spec')
    if (!cache) throw new Error('Board cache not initialized')

    const { prompt, boardId, sessionId } = a

    // Gather source schemas
    const sources = boardId ? db.listBoardSources(boardId) : []
    const sourceSchemas = sources.map((s) => ({
      alias: s.alias,
      tableName: cache.tableName(boardId ?? '', s.alias),
      schema: s.schemaHint || [],
      sourceType: s.sourceType,
    }))

    // Get existing spec — if present this is a refinement, not a fresh build
    const existingSpec = boardId ? db.getBoard(boardId)?.spec : undefined

    // Only include a prior spec if it has at least one panel (i.e. a real board was built)
    const existingSpecStr = existingSpec?.panels?.length
      ? JSON.stringify(existingSpec, null, 2)
      : undefined

    const specPrompt = buildSpecGenerationPrompt(prompt, sourceSchemas, existingSpecStr)

    // Include up to 10 prior spec-generation turns as conversation context.
    // This lets the model understand the original intent when refining.
    const priorDbMessages = db
      .listMessages(sessionId)
      .filter((m: any) => m.role === 'user' || m.role === 'assistant')
      .slice(-10)
      .map((m: any) => ({ role: m.role as 'user' | 'assistant', content: m.content }))

    // Send to NAE for spec generation — track queryId so we can listen for the response
    const queryId = `board-spec-${Date.now()}`
    naeManager.sendQuery({
      sessionId,
      queryId,
      query: specPrompt,
      priorMessages: priorDbMessages.length > 0 ? priorDbMessages : undefined,
    })
  })
}
