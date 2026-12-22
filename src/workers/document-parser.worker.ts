/**
 * Document parser worker (runs in worker_threads).
 * Parses PDF, DOCX, TXT, MD, CSV, and other text formats.
 * Sends the result back via parentPort.postMessage().
 */

import { workerData, parentPort } from 'worker_threads'

interface WorkerInput {
  buffer: Buffer | ArrayBuffer
  filename: string
  mimeType: string
  chunkSize: number
  chunkOverlap: number
}

interface DocumentChunk {
  index: number
  content: string
  charStart: number
  charEnd: number
}

interface ParseResult {
  content: string
  chunks: DocumentChunk[]
  chunkCount: number
  metadata: Record<string, unknown>
}

async function run(): Promise<void> {
  const {
    buffer: rawBuffer,
    filename,
    mimeType,
    chunkSize,
    chunkOverlap,
  } = workerData as WorkerInput

  const buffer = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer)
  let content = ''
  const metadata: Record<string, unknown> = {}

  try {
    const ext = filename.toLowerCase().split('.').pop() || ''

    // PDF
    if (mimeType === 'application/pdf' || ext === 'pdf') {
      try {
        const pdfParse = await import('pdf-parse/lib/pdf-parse.js').then((m) => m.default || m)
        const result = await pdfParse(buffer)
        content = result.text
        metadata.pages = result.numpages
        metadata.info = result.info
      } catch (e) {
        content = `[PDF parse error: ${e instanceof Error ? e.message : String(e)}]`
      }
    }

    // DOCX
    else if (
      mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      ext === 'docx'
    ) {
      try {
        const mammoth = await import('mammoth')
        const result = await mammoth.extractRawText({ buffer })
        content = result.value
        metadata.messages = result.messages
      } catch (e) {
        content = `[DOCX parse error: ${e instanceof Error ? e.message : String(e)}]`
      }
    }

    // CSV — store only schema metadata, not the full content.
    // NAE reads the file directly from disk via code_interpreter using the
    // injected file_path, so loading all rows into the DB / context window
    // is unnecessary and would cause context overflow for large files.
    else if (mimeType === 'text/csv' || ext === 'csv') {
      const raw = buffer.toString('utf8')
      const lines = raw.split('\n').filter(Boolean)
      if (lines.length > 0) {
        const headers = lines[0].split(',').map((h) => h.trim())
        metadata.headers = headers
        metadata.rows = lines.length - 1
        // Minimal content: just the header row so the UI can show a preview
        content = lines[0]
      }
      // Leave content as '' if the file is empty — no chunking needed either way
    }

    // JSON — pretty print for readability
    else if (ext === 'json' || mimeType === 'application/json') {
      const raw = buffer.toString('utf8')
      try {
        content = JSON.stringify(JSON.parse(raw), null, 2)
      } catch {
        content = raw
      }
    }

    // Plain text (TXT, MD, PY, JS, TS, HTML, etc.)
    else {
      content = buffer.toString('utf8')
    }
  } catch (e) {
    content = `[Parse error: ${e instanceof Error ? e.message : String(e)}]`
  }

  // Chunk the content
  const chunks = chunkText(content, chunkSize, chunkOverlap)
  metadata.charCount = content.length
  metadata.wordCount = content.split(/\s+/).filter(Boolean).length

  const result: ParseResult = {
    content,
    chunks,
    chunkCount: chunks.length,
    metadata,
  }

  parentPort?.postMessage(result)
}

function chunkText(text: string, chunkSize: number, overlap: number): DocumentChunk[] {
  if (!text || chunkSize <= 0) return []

  const chunks: DocumentChunk[] = []
  let start = 0
  let index = 0

  while (start < text.length) {
    const end = Math.min(start + chunkSize, text.length)
    chunks.push({
      index,
      content: text.slice(start, end),
      charStart: start,
      charEnd: end,
    })
    if (end === text.length) break
    start = end - overlap
    index++
  }

  return chunks
}

run().catch((err) => {
  parentPort?.postMessage({
    content: `[Worker error: ${err.message}]`,
    chunks: [],
    chunkCount: 0,
    metadata: { error: err.message },
  })
})
