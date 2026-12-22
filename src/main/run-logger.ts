/**
 * run-logger.ts
 *
 * Lightweight per-query structured log writer.
 * Writes canonical JSONL log entries to disk for observability and replay.
 * Used by both RLMManager and NAEManager.
 *
 */

import { appendFile, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'

export class RunLogger {
  private readonly filePath: string
  private readonly sessionId: string
  private readonly queryId: string
  private readonly mode: 'rlm' | 'nae'
  private readonly enabled: boolean

  constructor(opts: {
    filePath: string
    sessionId: string
    queryId: string
    mode: 'rlm' | 'nae'
    enabled: boolean
  }) {
    this.filePath = opts.filePath
    this.sessionId = opts.sessionId
    this.queryId = opts.queryId
    this.mode = opts.mode
    this.enabled = opts.enabled

    if (this.enabled) {
      mkdirSync(dirname(this.filePath), { recursive: true })
    }
  }

  /** Append one structured event to the JSONL file. Wraps the payload with
   *  the canonical envelope (schema_version, ts, session_id, query_id, mode). */
  append(event: Record<string, unknown>): void {
    if (!this.enabled) return
    const line =
      JSON.stringify({
        schema_version: '1',
        ts: Date.now() / 1000,
        ts_iso: new Date().toISOString(),
        session_id: this.sessionId,
        query_id: this.queryId,
        mode: this.mode,
        ...event,
      }) + '\n'
    // Non-blocking async write — each query has its own file so there is
    // no cross-query ordering concern. Errors are silently ignored to
    // ensure a disk/permissions failure never affects the response path.
    appendFile(this.filePath, line, 'utf-8', () => {
      /* fire and forget */
    })
  }

  /** No-op today; reserved for future flush/compress. */
  close(): void {
    // intentionally empty
  }
}
