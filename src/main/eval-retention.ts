/**
 * eval-retention.ts
 * Background cleanup job for the eval database.
 *
 * Responsibilities:
 *   - Delete eval_runs older than retentionDays (default 90)
 *   - Run VACUUM once per week
 *   - Guard against disk usage > 500 MB (skip VACUUM, warn)
 *   - Run once at startup (after 30 s delay) and daily thereafter
 */

import log from 'electron-log'
import type { EvalDatabaseManager } from './eval-db'

const STARTUP_DELAY_MS = 30 * 1000 // 30 seconds after boot
const DAILY_INTERVAL_MS = 24 * 60 * 60 * 1000 // 24 hours
const VACUUM_INTERVAL_MS = 7 * DAILY_INTERVAL_MS // once per week
const MAX_DB_SIZE_BYTES = 500 * 1024 * 1024 // 500 MB

export class EvalRetention {
  private readonly evalDb: EvalDatabaseManager
  private dailyTimer: NodeJS.Timeout | null = null
  private lastVacuum = 0

  constructor(evalDb: EvalDatabaseManager) {
    this.evalDb = evalDb
  }

  start(): void {
    // First run after short startup delay
    setTimeout(() => {
      void this.runCleanup()
      // Then daily
      this.dailyTimer = setInterval(() => {
        void this.runCleanup()
      }, DAILY_INTERVAL_MS)
      if (this.dailyTimer.unref) this.dailyTimer.unref()
    }, STARTUP_DELAY_MS)
  }

  stop(): void {
    if (this.dailyTimer) {
      clearInterval(this.dailyTimer)
      this.dailyTimer = null
    }
  }

  private async runCleanup(): Promise<void> {
    try {
      const retentionDays = this.evalDb.getSetting<number>('eval.retentionDays', 90)
      const deleted = this.evalDb.deleteOldRuns(retentionDays)
      if (deleted > 0) {
        log.info(`EvalRetention: deleted ${deleted} runs older than ${retentionDays} days`)
      }

      // VACUUM only if: weekly interval elapsed AND db is under size guard
      const now = Date.now()
      if (now - this.lastVacuum >= VACUUM_INTERVAL_MS) {
        const sizeBytes = this.evalDb.getDbSizeBytes()
        if (sizeBytes > MAX_DB_SIZE_BYTES) {
          log.warn(
            `EvalRetention: DB size ${(sizeBytes / 1024 / 1024).toFixed(1)} MB exceeds ${MAX_DB_SIZE_BYTES / 1024 / 1024} MB — skipping VACUUM`
          )
        } else {
          log.info(`EvalRetention: running VACUUM (db=${(sizeBytes / 1024 / 1024).toFixed(1)} MB)`)
          this.evalDb.vacuum()
          this.lastVacuum = now
        }
      }
    } catch (e) {
      log.error('EvalRetention: cleanup failed:', e)
    }
  }
}
