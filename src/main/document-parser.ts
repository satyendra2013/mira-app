/**
 * Document parser dispatcher.
 * Dispatches parsing jobs to a worker_threads worker so the main process
 * is never blocked by I/O or CPU-intensive parsing.
 */

import { Worker } from 'worker_threads'
import { join } from 'path'
import log from 'electron-log'

import type { DocumentChunk } from '../shared/types'

export interface ParseResult {
  content: string
  chunks: DocumentChunk[]
  chunkCount: number
  metadata: Record<string, unknown>
}

export interface ParseRequest {
  buffer: Buffer
  filename: string
  mimeType: string
  chunkSize?: number
  chunkOverlap?: number
}

export async function parseDocument(req: ParseRequest): Promise<ParseResult> {
  return new Promise<ParseResult>((resolve, reject) => {
    // Worker is always compiled alongside the main process into out/main/
    // __dirname resolves to out/main/ in both dev and prod builds.
    const workerPath = join(__dirname, 'document-parser.worker.js')

    const worker = new Worker(workerPath, {
      workerData: {
        buffer: req.buffer,
        filename: req.filename,
        mimeType: req.mimeType,
        chunkSize: req.chunkSize ?? 8_000,
        chunkOverlap: req.chunkOverlap ?? 200,
      },
    })

    worker.on('message', (result: ParseResult) => {
      resolve(result)
      worker.terminate()
    })

    worker.on('error', (err) => {
      log.error('Document parser worker error:', err)
      reject(err)
      worker.terminate()
    })

    worker.on('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`Document parser worker exited with code ${code}`))
      }
    })

    // 2-minute timeout
    setTimeout(() => {
      reject(new Error('Document parsing timed out'))
      worker.terminate()
    }, 120_000)
  })
}

/**
 * Build a combined context string from a list of (content, filename) pairs.
 * Used to assemble the `context` field sent to the RLM bridge.
 */
export function buildContextString(
  docs: Array<{ filename: string; content: string; chunkSize?: number }>
): string {
  const parts: string[] = []
  for (const { filename, content, chunkSize } of docs) {
    const maxLen = chunkSize ?? 200_000
    const truncated =
      content.length > maxLen ? content.slice(0, maxLen) + '\n\n[...truncated]' : content
    parts.push(`=== Document: ${filename} ===\n${truncated}`)
  }
  return parts.join('\n\n')
}
