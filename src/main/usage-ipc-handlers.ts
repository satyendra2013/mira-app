/**
 * Usage tracking IPC handlers.
 * Exposes query methods from UsageTracker to the renderer process.
 */

import { ipcMain } from 'electron'
import { getUsageTracker } from './usage-tracker'
import type { DatabaseManager } from './db'
import log from 'electron-log'

/* eslint-disable @typescript-eslint/no-explicit-any */

function ok<T>(data: T) {
  return { ok: true, data }
}
function err(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  return { ok: false, error: message }
}

// ─── Period helpers ───────────────────────────────────────────────────────────

function getPeriodBounds(period: 'today' | 'week' | 'month'): { start: number; end: number } {
  const now = new Date()
  const end = now.getTime()
  let start: number

  switch (period) {
    case 'today': {
      const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
      start = dayStart.getTime()
      break
    }
    case 'week': {
      const day = now.getDay()
      const diff = now.getDate() - day + (day === 0 ? -6 : 1) // Monday start
      const weekStart = new Date(now.getFullYear(), now.getMonth(), diff)
      start = weekStart.getTime()
      break
    }
    case 'month': {
      const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
      start = monthStart.getTime()
      break
    }
    default:
      start = end - 30 * 24 * 60 * 60 * 1000
  }

  return { start, end }
}

// ─── Handler Registration ─────────────────────────────────────────────────────

export function setupUsageIpcHandlers(db?: DatabaseManager): void {
  const tracker = getUsageTracker()

  // Helper: resolve session titles from main DB
  function enrichSessionNames(sessions: { sessionId: string; sessionName: string }[]) {
    if (!db) return
    for (const s of sessions) {
      try {
        const session = db.getSession(s.sessionId)
        if (session?.title && session.title !== 'New Chat') {
          s.sessionName = session.title
        }
      } catch {
        /* ignore */
      }
    }
  }

  ipcMain.handle('usage:get-summary', async (_event, args: any) => {
    try {
      const period = args?.period || 'month'
      const { start, end } = getPeriodBounds(period)
      return ok(tracker.getSummary(start, end))
    } catch (e) {
      log.warn('[Usage IPC] get-summary error:', e)
      return err(e)
    }
  })

  ipcMain.handle('usage:get-daily-trend', async (_event, args: any) => {
    try {
      const period = args?.period || 'month'
      const { start, end } = getPeriodBounds(period)
      return ok(tracker.getDailyTrend(start, end))
    } catch (e) {
      log.warn('[Usage IPC] get-daily-trend error:', e)
      return err(e)
    }
  })

  ipcMain.handle('usage:get-by-feature', async (_event, args: any) => {
    try {
      const period = args?.period || 'month'
      const { start, end } = getPeriodBounds(period)
      return ok(tracker.getByFeature(start, end))
    } catch (e) {
      log.warn('[Usage IPC] get-by-feature error:', e)
      return err(e)
    }
  })

  ipcMain.handle('usage:get-by-model', async (_event, args: any) => {
    try {
      const period = args?.period || 'month'
      const { start, end } = getPeriodBounds(period)
      return ok(tracker.getByModel(start, end))
    } catch (e) {
      log.warn('[Usage IPC] get-by-model error:', e)
      return err(e)
    }
  })

  ipcMain.handle('usage:get-token-split', async (_event, args: any) => {
    try {
      const period = args?.period || 'month'
      const { start, end } = getPeriodBounds(period)
      return ok(tracker.getTokenSplit(start, end))
    } catch (e) {
      log.warn('[Usage IPC] get-token-split error:', e)
      return err(e)
    }
  })

  ipcMain.handle('usage:get-session-costs', async (_event, args: any) => {
    try {
      const period = args?.period || 'month'
      const feature = args?.feature
      const { start, end } = getPeriodBounds(period)
      const sessions = tracker.getSessionCosts(start, end, feature)
      enrichSessionNames(sessions)
      return ok(sessions)
    } catch (e) {
      log.warn('[Usage IPC] get-session-costs error:', e)
      return err(e)
    }
  })

  ipcMain.handle('usage:get-session-detail', async (_event, args: any) => {
    try {
      const sessionId = args?.sessionId
      if (!sessionId) return err('sessionId required')
      const detail = tracker.getSessionDetail(sessionId) as any[]

      // Enrich with user message snippets from main DB
      if (db) {
        try {
          const messages = db.listMessages(sessionId)
          // Each usage event corresponds to an AI response.
          // Pair with the preceding user message to get context.
          const userMessages = messages.filter((m: any) => m.role === 'user')

          if (userMessages.length > 0) {
            for (let i = 0; i < detail.length && i < userMessages.length; i++) {
              const content = userMessages[i]?.content || ''
              detail[i].messageSnippet = content.slice(0, 80) + (content.length > 80 ? '...' : '')
            }
          } else {
            // Board QA sessions store questions in board_qa table, not messages
            try {
              const boardQAs = (db as any).db
                .prepare(
                  'SELECT question FROM board_qa WHERE session_id = ? ORDER BY created_at ASC'
                )
                .all(sessionId) as { question: string }[]
              for (let i = 0; i < detail.length && i < boardQAs.length; i++) {
                const q = boardQAs[i]?.question || ''
                detail[i].messageSnippet = q.slice(0, 80) + (q.length > 80 ? '...' : '')
              }
            } catch {
              /* board_qa table may not exist or session has no QA entries */
            }
          }
        } catch {
          /* ignore — main DB may not have this session */
        }
      }

      return ok(detail)
    } catch (e) {
      log.warn('[Usage IPC] get-session-detail error:', e)
      return err(e)
    }
  })

  ipcMain.handle('usage:get-recent-events', async (_event, args: any) => {
    try {
      const limit = args?.limit || 20
      return ok(tracker.getRecentEvents(limit))
    } catch (e) {
      log.warn('[Usage IPC] get-recent-events error:', e)
      return err(e)
    }
  })

  ipcMain.handle('usage:get-session-cost', async (_event, args: any) => {
    try {
      const sessionId = args?.sessionId
      if (!sessionId) return err('sessionId required')
      return ok(tracker.getSessionTotalCost(sessionId))
    } catch (e) {
      log.warn('[Usage IPC] get-session-cost error:', e)
      return err(e)
    }
  })

  ipcMain.handle('usage:export-csv', async (_event, args: any) => {
    try {
      const period = args?.period || 'month'
      const { start, end } = getPeriodBounds(period)
      return ok(tracker.exportCsv(start, end))
    } catch (e) {
      log.warn('[Usage IPC] export-csv error:', e)
      return err(e)
    }
  })

  // ─── Model Pricing CRUD ─────────────────────────────────────────────────────

  ipcMain.handle('usage:list-model-pricing', async () => {
    try {
      return ok(tracker.listModelPricing())
    } catch (e) {
      log.warn('[Usage IPC] list-model-pricing error:', e)
      return err(e)
    }
  })

  ipcMain.handle('usage:upsert-model-pricing', async (_event, args: any) => {
    try {
      const { provider, modelId, inputPer1m, outputPer1m } = args
      if (!provider || !modelId) return err('provider and modelId required')
      if (typeof inputPer1m !== 'number' || typeof outputPer1m !== 'number')
        return err('inputPer1m and outputPer1m must be numbers')
      tracker.upsertModelPricing(provider, modelId, inputPer1m, outputPer1m)
      return ok(undefined)
    } catch (e) {
      log.warn('[Usage IPC] upsert-model-pricing error:', e)
      return err(e)
    }
  })

  ipcMain.handle('usage:delete-model-pricing', async (_event, args: any) => {
    try {
      const { provider, modelId } = args
      if (!provider || !modelId) return err('provider and modelId required')
      tracker.deleteModelPricing(provider, modelId)
      return ok(undefined)
    } catch (e) {
      log.warn('[Usage IPC] delete-model-pricing error:', e)
      return err(e)
    }
  })

  ipcMain.handle('usage:list-used-models', async () => {
    try {
      return ok(tracker.listUsedModels())
    } catch (e) {
      log.warn('[Usage IPC] list-used-models error:', e)
      return err(e)
    }
  })

  log.info('[Usage IPC] Handlers registered')
}
