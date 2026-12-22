/**
 * Board Refresh Scheduler — manages automatic data refresh for boards.
 *
 * Supports four cadence types:
 * - cron: POSIX cron expressions (e.g., '0 9 * * 1-5')
 * - interval: millisecond intervals (e.g., '300000' for 5 min)
 * - manual: refresh only on user click
 * - event: triggered by app events (e.g., 'on_app_start')
 *
 * Uses setInterval for interval-based schedules and a simple
 * cron evaluator for cron schedules. File sources are watched via chokidar.
 */

import { BrowserWindow } from 'electron'
import * as chokidar from 'chokidar'
import type { DatabaseManager } from './db'
import type { BoardCacheManager } from './board-cache'
import type { BoardSource, BoardSchedule } from '../shared/board-types'
import { configWithSecrets } from './board-source-secrets'
import { createConnector } from './connectors/connector-interface'
import { IPC } from '../shared/constants'
import { log } from './logger'

interface ScheduleEntry {
  boardId: string
  timer: ReturnType<typeof setInterval> | null
  nextRunAt: number
}

export class RefreshScheduler {
  private schedules = new Map<string, ScheduleEntry>()
  private fileWatchers = new Map<string, chokidar.FSWatcher>()
  private refreshing = new Map<string, Promise<void>>()
  private mainWindow: BrowserWindow | null
  private db: DatabaseManager
  private cache: BoardCacheManager

  constructor(mainWindow: BrowserWindow | null, db: DatabaseManager, cache: BoardCacheManager) {
    this.mainWindow = mainWindow
    this.db = db
    this.cache = cache
  }

  /**
   * Load all enabled schedules from DB and start them.
   */
  async startAll(): Promise<void> {
    const boards = this.db.listBoards()
    for (const board of boards) {
      const schedule = this.db.getBoardSchedule(board.id)
      if (schedule && schedule.isEnabled) {
        this.startSchedule(board.id, schedule)
      }

      // Set up file watchers for file-type sources
      const sources = this.db.listBoardSources(board.id)
      for (const source of sources) {
        if (source.sourceType === 'file' && source.config.filePath) {
          this.watchFile(board.id, source)
        }
      }
    }
    log.info(`RefreshScheduler: started ${this.schedules.size} schedules`)
  }

  /**
   * Start or restart a schedule for a specific board.
   */
  startSchedule(boardId: string, schedule: BoardSchedule): void {
    // Stop existing schedule
    this.stopSchedule(boardId)

    if (!schedule.isEnabled || schedule.cadenceType === 'manual') return

    if (schedule.cadenceType === 'interval') {
      const intervalMs = parseInt(schedule.cadenceExpr, 10)
      if (isNaN(intervalMs) || intervalMs < 10000) {
        log.warn(`RefreshScheduler: invalid interval for board ${boardId}: ${schedule.cadenceExpr}`)
        return
      }

      const timer = setInterval(() => {
        this.refreshBoard(boardId).catch((e) =>
          log.error(`RefreshScheduler: error refreshing board ${boardId}:`, e)
        )
      }, intervalMs)

      const nextRunAt = Date.now() + intervalMs
      this.schedules.set(boardId, { boardId, timer, nextRunAt })
      this.db.updateBoardScheduleStatus(boardId, 'idle', '', nextRunAt)
      log.info(
        `RefreshScheduler: started interval schedule for board ${boardId} (every ${intervalMs}ms)`
      )
    } else if (schedule.cadenceType === 'cron') {
      // Simple cron evaluation: check every minute if pattern matches
      const timer = setInterval(() => {
        if (this.cronMatches(schedule.cadenceExpr)) {
          this.refreshBoard(boardId).catch((e) =>
            log.error(`RefreshScheduler: error refreshing board ${boardId}:`, e)
          )
        }
      }, 60_000)

      this.schedules.set(boardId, {
        boardId,
        timer,
        nextRunAt: this.nextCronRun(schedule.cadenceExpr),
      })
      log.info(
        `RefreshScheduler: started cron schedule for board ${boardId} (${schedule.cadenceExpr})`
      )
    } else if (schedule.cadenceType === 'event') {
      // Event-based: 'on_app_start' triggers a single refresh now
      if (schedule.cadenceExpr === 'on_app_start') {
        this.schedules.set(boardId, { boardId, timer: null, nextRunAt: 0 })
        this.refreshBoard(boardId).catch((e) =>
          log.error(`RefreshScheduler: error refreshing board ${boardId}:`, e)
        )
      }
    }
  }

  /**
   * Stop a schedule for a specific board.
   */
  stopSchedule(boardId: string): void {
    const entry = this.schedules.get(boardId)
    if (entry?.timer) {
      clearInterval(entry.timer)
    }
    this.schedules.delete(boardId)
  }

  /**
   * Stop schedule and all file watchers for a board (e.g., on board delete).
   */
  async stopBoard(boardId: string): Promise<void> {
    this.stopSchedule(boardId)
    // Close all file watchers for this board
    const keysToRemove: string[] = []
    for (const [key, watcher] of this.fileWatchers) {
      if (key.startsWith(`${boardId}:`)) {
        await watcher.close()
        keysToRemove.push(key)
      }
    }
    for (const key of keysToRemove) {
      this.fileWatchers.delete(key)
    }
  }

  /**
   * Watch a file source for changes.
   */
  watchFile(boardId: string, source: BoardSource): void {
    const filePath = source.config.filePath as string
    if (!filePath) return

    const key = `${boardId}:${source.id}`
    // Avoid duplicate watchers
    if (this.fileWatchers.has(key)) return

    const watcher = chokidar.watch(filePath, {
      persistent: true,
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 1000, pollInterval: 200 },
    })

    watcher.on('change', () => {
      log.info(
        `RefreshScheduler: file changed, refreshing source ${source.alias} for board ${boardId}`
      )
      this.refreshSource(boardId, source).catch((e) =>
        log.error(`RefreshScheduler: file refresh error for ${source.alias}:`, e)
      )
    })

    this.fileWatchers.set(key, watcher)
  }

  /**
   * Manually trigger a refresh for a board. Deduplicates concurrent calls.
   */
  async refreshBoard(boardId: string): Promise<void> {
    // If already refreshing this board, await the in-flight promise
    const existing = this.refreshing.get(boardId)
    if (existing) return existing

    const promise = this._doRefreshBoard(boardId).finally(() => {
      this.refreshing.delete(boardId)
    })
    this.refreshing.set(boardId, promise)
    return promise
  }

  private async _doRefreshBoard(boardId: string): Promise<void> {
    const board = this.db.getBoard(boardId)
    if (!board) {
      log.warn(`RefreshScheduler: board ${boardId} not found`)
      return
    }

    const sources = this.db.listBoardSources(boardId)
    if (sources.length === 0) {
      log.info(`RefreshScheduler: no sources for board ${boardId}, skipping refresh`)
      return
    }

    this.db.updateBoardScheduleStatus(boardId, 'running')
    this.emitProgress(boardId, 'all', 'fetching')

    try {
      for (const source of sources) {
        await this.refreshSource(boardId, source)
      }

      const now = Date.now()
      const entry = this.schedules.get(boardId)
      const nextRunAt = entry ? entry.nextRunAt : undefined
      this.db.updateBoardScheduleStatus(boardId, 'success', '', nextRunAt)

      this.emitRefreshComplete(boardId, now, 'success')
      log.info(`RefreshScheduler: board ${boardId} refreshed successfully`)
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      this.db.updateBoardScheduleStatus(boardId, 'error', error)
      this.emitRefreshComplete(boardId, Date.now(), 'error', error)
      log.error(`RefreshScheduler: board ${boardId} refresh failed:`, e)
    }
  }

  /**
   * Refresh a single data source.
   */
  private async refreshSource(boardId: string, source: BoardSource): Promise<void> {
    this.emitProgress(boardId, source.alias, 'fetching')

    try {
      const connector = createConnector(source.sourceType, configWithSecrets(source), source.query)

      try {
        // For file sources, try direct file ingestion via DuckDB (faster for CSV/JSON).
        // Accept both 'filePath' (BoardSourceManager) and legacy 'path' (BoardBuilder) config keys.
        const resolvedFilePath = (source.config.filePath ?? source.config.path) as
          | string
          | undefined
        if (source.sourceType === 'file' && resolvedFilePath) {
          const filePath = resolvedFilePath
          await this.cache.ingestFile(boardId, source.id, source.alias, filePath, source.cacheMode)
        } else {
          // Fetch data via connector
          const data = await connector.fetchData(source.query)
          await this.cache.ingest(
            boardId,
            source.id,
            source.alias,
            data.columns,
            data.rows,
            source.cacheMode
          )
        }

        // Update schema hint
        const schema = await this.cache.schema(boardId, source.alias, source.cacheMode)
        if (schema.length > 0) {
          this.db.updateBoardSourceSchema(source.id, schema)
        }

        this.emitProgress(boardId, source.alias, 'done')
      } finally {
        await connector.dispose()
      }
    } catch (e) {
      log.error(`RefreshScheduler: source ${source.alias} refresh failed:`, e)
      this.emitProgress(boardId, source.alias, 'done')
      throw e
    }
  }

  private emitRefreshComplete(
    boardId: string,
    timestamp: number,
    status: 'success' | 'error',
    error?: string
  ): void {
    this.mainWindow?.webContents.send(IPC.EVT_BOARD_REFRESH_COMPLETE, {
      boardId,
      timestamp,
      status,
      error,
    })
  }

  private emitProgress(boardId: string, sourceAlias: string, status: string): void {
    this.mainWindow?.webContents.send(IPC.EVT_BOARD_REFRESH_PROGRESS, {
      boardId,
      sourceAlias,
      status,
    })
  }

  /**
   * Simple cron matcher — checks if a cron expression matches the current minute.
   * Supports: minute hour day-of-month month day-of-week
   */
  private cronMatches(expr: string): boolean {
    const parts = expr.trim().split(/\s+/)
    if (parts.length < 5) return false

    const now = new Date()
    const fields = [
      now.getMinutes(),
      now.getHours(),
      now.getDate(),
      now.getMonth() + 1,
      now.getDay(), // 0=Sunday
    ]

    for (let i = 0; i < 5; i++) {
      if (!this.cronFieldMatches(parts[i], fields[i])) return false
    }
    return true
  }

  private cronFieldMatches(pattern: string, value: number): boolean {
    if (pattern === '*') return true

    // Handle lists: 1,2,3
    const parts = pattern.split(',')
    for (const part of parts) {
      // Handle ranges: 1-5
      if (part.includes('-')) {
        const [start, end] = part.split('-').map(Number)
        if (value >= start && value <= end) return true
      }
      // Handle step: */5
      else if (part.includes('/')) {
        const [base, step] = part.split('/')
        const stepNum = Number(step)
        if (base === '*' && value % stepNum === 0) return true
      }
      // Handle exact
      else if (Number(part) === value) return true
    }
    return false
  }

  private nextCronRun(expr: string): number {
    // Approximate: check next 1440 minutes (24 hours) to find next match
    const now = Date.now()
    for (let i = 1; i <= 1440; i++) {
      const testTime = new Date(now + i * 60_000)
      const parts = expr.trim().split(/\s+/)
      if (parts.length < 5) return 0

      const fields = [
        testTime.getMinutes(),
        testTime.getHours(),
        testTime.getDate(),
        testTime.getMonth() + 1,
        testTime.getDay(),
      ]

      let matches = true
      for (let j = 0; j < 5; j++) {
        if (!this.cronFieldMatches(parts[j], fields[j])) {
          matches = false
          break
        }
      }
      if (matches) return testTime.getTime()
    }
    return 0
  }

  /**
   * Stop all schedules and file watchers.
   */
  async stopAll(): Promise<void> {
    for (const [, entry] of this.schedules) {
      if (entry.timer) clearInterval(entry.timer)
    }
    this.schedules.clear()

    for (const [, watcher] of this.fileWatchers) {
      await watcher.close()
    }
    this.fileWatchers.clear()

    if (this.purgeTimer) {
      clearInterval(this.purgeTimer)
      this.purgeTimer = null
    }

    log.info('RefreshScheduler: stopped all schedules')
  }

  // ─── Auto-purge & Cache Size Enforcement ───────────────────────────────

  private purgeTimer: ReturnType<typeof setInterval> | null = null

  /**
   * Start a periodic timer (every hour) that enforces:
   * - autoPurgeDays: drop cache for boards inactive > N days
   * - maxCacheSizeMB: evict oldest cache tables if DB exceeds limit
   */
  startPurgeEnforcement(): void {
    // Run immediately on startup, then every hour
    this.enforcePurgeAndSize().catch((e) => log.warn('Purge enforcement error:', e))
    this.purgeTimer = setInterval(
      () => this.enforcePurgeAndSize().catch((e) => log.warn('Purge enforcement error:', e)),
      60 * 60 * 1000 // every hour
    )
  }

  private async enforcePurgeAndSize(): Promise<void> {
    const settings = this.db.getSetting('boardSettings', {
      defaultCacheMode: 'schema-only',
      encryptCache: false,
      autoPurgeDays: 7,
      maxCacheSizeMB: 2048,
      allowQADataSnapshots: false,
      disableFullCacheExternal: false,
      disableExport: false,
    })

    // Auto-purge: drop cache for boards not updated in > N days
    if (settings.autoPurgeDays > 0) {
      const cutoffMs = Date.now() - settings.autoPurgeDays * 24 * 60 * 60 * 1000
      const boards = this.db.listBoards()
      for (const board of boards) {
        const lastActivity = new Date(board.updatedAt).getTime()
        if (lastActivity < cutoffMs) {
          try {
            await this.cache.dropBoard(board.id)
            log.info(`Purge: dropped cache for inactive board ${board.id} (${board.name})`)
          } catch {
            // Cache may not exist — ignore
          }
        }
      }
    }

    // Max cache size enforcement
    if (settings.maxCacheSizeMB > 0) {
      try {
        const sizeBytes = await this.cache.getDiskSize()
        const limitBytes = settings.maxCacheSizeMB * 1024 * 1024
        if (sizeBytes > limitBytes) {
          log.warn(
            `Cache size ${Math.round(sizeBytes / 1024 / 1024)}MB exceeds limit ${settings.maxCacheSizeMB}MB — evicting oldest boards`
          )
          // Evict oldest boards until under limit
          const boards = this.db
            .listBoards()
            .sort((a, b) => new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime())
          for (const board of boards) {
            if ((await this.cache.getDiskSize()) <= limitBytes) break
            try {
              await this.cache.dropBoard(board.id)
              log.info(`Size enforcement: evicted cache for board ${board.id} (${board.name})`)
            } catch {
              // ignore
            }
          }
        }
      } catch (e) {
        log.warn('Cache size check failed:', e)
      }
    }
  }
}
