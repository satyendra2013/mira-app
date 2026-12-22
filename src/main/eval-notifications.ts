/**
 * EvalNotifications — desktop notifications for eval events.
 *
 * Fires notifications for:
 *   - Critical eval failure (score 0 due to critical-override rule)
 *   - Score dropped below threshold (regression)
 *   - Worker crash
 *   - AWS throttle lasting > 10 minutes
 */

import { Notification, type BrowserWindow } from 'electron'
import log from 'electron-log'

/** Minimum seconds between identical notification types (de-duplication) */
const DEDUP_WINDOW_MS = 60 * 1000 // 1 minute

export class EvalNotifications {
  private readonly mainWindow: BrowserWindow | null
  private readonly lastFired = new Map<string, number>()

  constructor(mainWindow: BrowserWindow | null) {
    this.mainWindow = mainWindow
  }

  // ─── Public notification methods ─────────────────────────────────────────

  notifyCriticalFailure(runId: string, score: number): void {
    if (!this.canFire('critical')) return
    this.fire(
      '⚠️ Critical Eval Failure',
      `Run ${runId.slice(0, 8)} scored ${(score * 100).toFixed(0)}% — critical rule failed.`,
      'critical'
    )
  }

  notifyRegression(evalName: string, score: number, baseline: number): void {
    if (!this.canFire(`regression:${evalName}`)) return
    this.fire(
      '📉 Eval Regression Detected',
      `${evalName} dropped to ${(score * 100).toFixed(1)}% (baseline: ${(baseline * 100).toFixed(1)}%).`,
      `regression:${evalName}`
    )
  }

  notifyWorkerCrash(): void {
    if (!this.canFire('crash')) return
    this.fire(
      '🔴 Eval Worker Crashed',
      'The eval worker crashed and is being restarted automatically.',
      'crash'
    )
  }

  notifyThrottleProlonged(minutesThrottled: number): void {
    if (!this.canFire('throttle')) return
    this.fire(
      '🐢 AWS Throttling',
      `LLM judge has been throttled for ${minutesThrottled} minutes. Evals are queued.`,
      'throttle'
    )
  }

  notifyScoreBelowThreshold(evalName: string, score: number, threshold: number): void {
    if (!this.canFire(`threshold:${evalName}`)) return
    this.fire(
      '⚡ Eval Below Threshold',
      `${evalName} score ${(score * 100).toFixed(1)}% is below threshold ${(threshold * 100).toFixed(1)}%.`,
      `threshold:${evalName}`
    )
  }

  // ─── Private helpers ──────────────────────────────────────────────────────

  private canFire(key: string): boolean {
    const last = this.lastFired.get(key) ?? 0
    return Date.now() - last >= DEDUP_WINDOW_MS
  }

  private fire(title: string, body: string, dedupKey: string): void {
    this.lastFired.set(dedupKey, Date.now())

    if (!Notification.isSupported()) {
      log.info(`[EvalNotification] ${title}: ${body}`)
      return
    }

    try {
      const n = new Notification({ title, body, silent: false })
      n.on('click', () => {
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
          this.mainWindow.show()
          this.mainWindow.focus()
          this.mainWindow.webContents.send('app:deep-link', { action: 'open-evals' })
        }
      })
      n.show()
    } catch (e) {
      log.warn('[EvalNotification] Failed to show notification:', e)
    }
  }
}
