/**
 * EvalCapture — intercepts every RLM 'final' response and enqueues it for evaluation.
 *
 * Inserted into RLMManager.handleBridgeMessage() case 'final' as a one-line call.
 * Must be < 5 ms — writes one DB row and pushes to in-memory queue synchronously.
 * Failure NEVER blocks the agent response.
 */

import { join } from 'node:path'
import { mkdirSync, writeFileSync } from 'node:fs'
import { app } from 'electron'
import log from 'electron-log'
import type { EvalDatabaseManager } from './eval-db'
import type { RunMode } from '../shared/eval-types'

export interface FinalPayload {
  sessionId: string
  queryId: string
  content: string
  usage?: { inputTokens: number; outputTokens: number }
  executionTime?: number
  iterations?: number
  model?: string
  mode?: RunMode
  inputMessage?: string
  toolCallCount?: number
}

export type CaptureCallback = (payload: {
  runId: string
  sessionId: string
  queryId: string
  evalIds: string[]
}) => void

export class EvalCapture {
  private readonly evalDb: EvalDatabaseManager
  private onCapture: CaptureCallback | null = null
  private enabled: boolean

  constructor(evalDb: EvalDatabaseManager) {
    this.evalDb = evalDb
    // Seed from persisted setting; default false so new users start with evals off
    this.enabled = evalDb.getSetting<boolean>('eval.enabled', false)
  }

  setEnabled(value: boolean): void {
    this.enabled = value
    log.info(`EvalCapture: auto-capture ${value ? 'enabled' : 'disabled'}`)
  }

  setOnCapture(cb: CaptureCallback): void {
    this.onCapture = cb
  }

  /**
   * Called from RLMManager case 'final'.
   * Must complete in < 5 ms. Never throws.
   * Returns the runId if an eval run was created, null otherwise.
   */
  capture(payload: FinalPayload, mode: RunMode = 'chat'): string | null {
    // Short-circuit immediately when the user has disabled auto-evaluation
    if (!this.enabled) return null
    try {
      const start = Date.now()

      const activeEvals = this.evalDb
        .listActiveEvalDefinitions()
        .filter((e) => e.scope === 'all' || e.scope === mode)

      if (activeEvals.length === 0) return null

      const run = this.evalDb.createEvalRun({
        sessionId: payload.sessionId,
        queryId: payload.queryId,
        mode,
        inputMessage: payload.inputMessage ?? '',
        outputResponse: payload.content ?? '',
        latencyMs: (payload.executionTime ?? 0) * 1000,
        inputTokens: payload.usage?.inputTokens ?? 0,
        outputTokens: payload.usage?.outputTokens ?? 0,
        toolCallCount: payload.toolCallCount ?? 0,
        model: payload.model ?? '',
        // Collect ALL active profile IDs; fall back to legacy single key for older installs
        ...(() => {
          const ids = this.evalDb.getSetting<string[] | null>('eval.activeProfileIds', null)
          if (Array.isArray(ids) && ids.length > 0) {
            return { profileId: ids[0] ?? null, profileIds: ids }
          }
          const legacy = this.evalDb.getSetting<string | null>('eval.activeProfileId', null)
          return { profileId: legacy, profileIds: legacy ? [legacy] : [] }
        })(),
        timestamp: new Date().toISOString(),
      })

      const evalIds: string[] = []
      for (const evalDef of activeEvals) {
        this.evalDb.createPendingJob({
          runId: run.id,
          evalId: evalDef.id,
          evalType: evalDef.type,
          status: 'queued',
        })
        evalIds.push(evalDef.id)
      }

      const elapsed = Date.now() - start
      if (elapsed > 5) {
        log.warn(`EvalCapture: capture took ${elapsed}ms (target < 5ms)`)
      }

      // Notify the worker manager to pick up new jobs
      if (this.onCapture) {
        this.onCapture({
          runId: run.id,
          sessionId: payload.sessionId,
          queryId: payload.queryId,
          evalIds,
        })
      }

      return run.id
    } catch (e) {
      // NEVER block the agent response
      log.error('EvalCapture: error (non-blocking):', e)
      return null
    }
  }

  /**
   * Write multi-turn conversation history to a JSONL file for LLM judge context.
   * Called asynchronously — does not add to capture latency.
   */
  writeHistoryFile(
    runId: string,
    messages: Array<{ role: string; content: string }>
  ): string | null {
    try {
      const dir = join(app.getPath('userData'), 'eval-runs', 'history')
      mkdirSync(dir, { recursive: true })
      const filePath = join(dir, `${runId}.jsonl`)
      const content = messages.map((m) => JSON.stringify(m)).join('\n')
      writeFileSync(filePath, content, 'utf-8')
      return filePath
    } catch (e) {
      log.error('EvalCapture: failed to write history file:', e)
      return null
    }
  }
}
