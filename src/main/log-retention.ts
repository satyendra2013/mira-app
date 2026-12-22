/**
 * log-retention.ts
 *
 * Background cleanup job for structured run logs.
 * Mirrors EvalRetention — runs 30 s after startup, then daily.
 * Deletes log files older than the configured retentionDays setting.
 *
 */

import { readdirSync, statSync, rmSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import log from 'electron-log'
import type { EvalDatabaseManager } from './eval-db'

const STARTUP_DELAY_MS = 30 * 1000
const DAILY_INTERVAL_MS = 24 * 60 * 60 * 1000

/** Walk a directory recursively and return all file paths. */
function walkFiles(dir: string): string[] {
  const results: string[] = []
  let entries: string[]
  try {
    entries = readdirSync(dir)
  } catch {
    return results
  }
  for (const entry of entries) {
    const full = join(dir, entry)
    try {
      const stat = statSync(full)
      if (stat.isDirectory()) {
        results.push(...walkFiles(full))
      } else {
        results.push(full)
      }
    } catch {
      // file disappeared — skip
    }
  }
  return results
}

/** Delete .jsonl files whose mtime is older than cutoffMs. Returns { deleted, freedBytes }. */
export function deleteLogFilesOlderThan(
  logsDir: string,
  cutoffMs: number
): { deleted: number; freedBytes: number } {
  let deleted = 0
  let freedBytes = 0
  const files = walkFiles(logsDir)
  for (const filePath of files) {
    if (!filePath.endsWith('.jsonl')) continue
    try {
      const stat = statSync(filePath)
      if (stat.mtimeMs < cutoffMs) {
        freedBytes += stat.size
        rmSync(filePath, { force: true })
        deleted++
        // Remove empty parent directories
        try {
          const parent = join(filePath, '..')
          const siblings = readdirSync(parent)
          if (siblings.length === 0) rmSync(parent, { recursive: true, force: true })
        } catch {
          // not empty or already gone — ok
        }
      }
    } catch {
      // file disappeared — skip
    }
  }
  return { deleted, freedBytes }
}

/** Compute total bytes used by all .jsonl files under logsDir. */
export function computeLogDirSize(logsDir: string): number {
  let total = 0
  for (const filePath of walkFiles(logsDir)) {
    if (!filePath.endsWith('.jsonl')) continue
    try {
      total += statSync(filePath).size
    } catch {
      // skip
    }
  }
  return total
}

export class LogRetention {
  private readonly evalDb: EvalDatabaseManager
  private readonly logsDir: string
  private dailyTimer: NodeJS.Timeout | null = null

  constructor(evalDb: EvalDatabaseManager, userDataPath: string) {
    this.evalDb = evalDb
    this.logsDir = join(userDataPath, 'logs')
  }

  start(): void {
    setTimeout(() => {
      void this.runCleanup()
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
      const retentionDays = this.evalDb.getSetting<number>('logging.retentionDays', 7)
      if (retentionDays === 0) return // keep forever
      const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000
      const { deleted } = deleteLogFilesOlderThan(this.logsDir, cutoff)
      if (deleted > 0) {
        log.info(`LogRetention: deleted ${deleted} log files older than ${retentionDays} days`)
      }
    } catch (e) {
      log.error('LogRetention: cleanup failed:', e)
    }
  }
}

/** Ensure the base log directory structure exists. */
export function initLogDirs(userDataPath: string): void {
  mkdirSync(join(userDataPath, 'logs', 'rlm'), { recursive: true })
  mkdirSync(join(userDataPath, 'logs', 'nae'), { recursive: true })
}
