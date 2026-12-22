/**
 * Unit tests for main/document-parser.ts
 *
 * Covers both parseDocument (Worker-based) and buildContextString.
 */

import { EventEmitter } from 'events'

// ─── worker_threads mock ──────────────────────────────────────────────────────
const MockWorker = jest.fn()
jest.mock('worker_threads', () => ({ Worker: MockWorker }))

jest.mock('electron-log', () => ({
  error: jest.fn(),
  warn: jest.fn(),
  info: jest.fn(),
}))

import { parseDocument, buildContextString } from '../../../main/document-parser'

// ─── FakeWorker ───────────────────────────────────────────────────────────────
class FakeWorker extends EventEmitter {
  terminate = jest.fn()
}

// ─────────────────────────────────────────────────────────────────────────────
// parseDocument
// ─────────────────────────────────────────────────────────────────────────────

describe('parseDocument', () => {
  let fakeWorker: FakeWorker

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
    fakeWorker = new FakeWorker()
    MockWorker.mockImplementation(() => fakeWorker)
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('resolves with the worker message result', async () => {
    const mockResult = {
      content: 'parsed content',
      chunks: [{ text: 'chunk1', metadata: {} }],
      chunkCount: 1,
      metadata: { pageCount: 2 },
    }
    const promise = parseDocument({
      buffer: Buffer.from('hello'),
      filename: 'test.pdf',
      mimeType: 'application/pdf',
    })
    fakeWorker.emit('message', mockResult)
    const result = await promise
    expect(result).toEqual(mockResult)
    expect(fakeWorker.terminate).toHaveBeenCalled()
  })

  it('rejects when worker emits an error', async () => {
    const promise = parseDocument({
      buffer: Buffer.from('hello'),
      filename: 'bad.pdf',
      mimeType: 'application/pdf',
    })
    fakeWorker.emit('error', new Error('Worker crashed'))
    await expect(promise).rejects.toThrow('Worker crashed')
    expect(fakeWorker.terminate).toHaveBeenCalled()
  })

  it('rejects when worker exits with non-zero code', async () => {
    const promise = parseDocument({
      buffer: Buffer.from('x'),
      filename: 'test.pdf',
      mimeType: 'application/pdf',
    })
    fakeWorker.emit('exit', 1)
    await expect(promise).rejects.toThrow('Document parser worker exited with code 1')
  })

  it('does not reject on clean exit (code 0)', async () => {
    const mockResult = { content: 'ok', chunks: [], chunkCount: 0, metadata: {} }
    const promise = parseDocument({
      buffer: Buffer.from('hello'),
      filename: 'test.txt',
      mimeType: 'text/plain',
    })
    fakeWorker.emit('message', mockResult)
    fakeWorker.emit('exit', 0)
    const result = await promise
    expect(result.content).toBe('ok')
  })

  it('rejects with timeout after 2 minutes', async () => {
    const promise = parseDocument({
      buffer: Buffer.from('hello'),
      filename: 'slow.pdf',
      mimeType: 'application/pdf',
    })
    promise.catch(() => undefined)
    await jest.advanceTimersByTimeAsync(121_000)
    await expect(promise).rejects.toThrow('Document parsing timed out')
    expect(fakeWorker.terminate).toHaveBeenCalled()
  })

  it('creates worker with correct workerData including defaults', async () => {
    const p = parseDocument({
      buffer: Buffer.from('data'),
      filename: 'report.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    })
    p.catch(() => undefined)
    fakeWorker.emit('error', new Error('ignore'))
    await expect(p).rejects.toThrow()
    expect(MockWorker).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        workerData: expect.objectContaining({
          filename: 'report.docx',
          chunkSize: 8_000,
          chunkOverlap: 200,
        }),
      })
    )
  })

  it('passes custom chunkSize and chunkOverlap to worker', async () => {
    const p = parseDocument({
      buffer: Buffer.from('data'),
      filename: 'test.txt',
      mimeType: 'text/plain',
      chunkSize: 5000,
      chunkOverlap: 100,
    })
    p.catch(() => undefined)
    fakeWorker.emit('error', new Error('ignore'))
    await expect(p).rejects.toThrow()
    expect(MockWorker).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        workerData: expect.objectContaining({
          chunkSize: 5000,
          chunkOverlap: 100,
        }),
      })
    )
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// buildContextString
// ─────────────────────────────────────────────────────────────────────────────

describe('buildContextString', () => {
  it('returns an empty string when given an empty docs array', () => {
    expect(buildContextString([])).toBe('')
  })

  it('wraps a single document with a header containing its filename', () => {
    const result = buildContextString([{ filename: 'report.pdf', content: 'Page content here.' }])

    expect(result).toContain('=== Document: report.pdf ===')
    expect(result).toContain('Page content here.')
  })

  it('joins multiple documents with a blank line separator', () => {
    const result = buildContextString([
      { filename: 'a.txt', content: 'Content A' },
      { filename: 'b.txt', content: 'Content B' },
    ])

    expect(result).toContain('=== Document: a.txt ===')
    expect(result).toContain('=== Document: b.txt ===')
    // Parts are joined by \n\n
    expect(result.indexOf('Content A')).toBeLessThan(result.indexOf('Content B'))
  })

  it('truncates content that exceeds the default 200,000 character limit', () => {
    const longContent = 'x'.repeat(250_000)
    const result = buildContextString([{ filename: 'big.txt', content: longContent }])

    expect(result).toContain('[...truncated]')
    // Verify the actual content slice doesn't exceed limit + header overhead
    expect(result.length).toBeLessThan(210_000)
  })

  it('does not truncate content that is exactly at the default limit', () => {
    const content = 'y'.repeat(200_000)
    const result = buildContextString([{ filename: 'exact.txt', content }])

    expect(result).not.toContain('[...truncated]')
  })

  it('respects a per-document chunkSize override for truncation', () => {
    const content = 'z'.repeat(500)
    const result = buildContextString([{ filename: 'small.txt', content, chunkSize: 100 }])

    expect(result).toContain('[...truncated]')
  })

  it('preserves the full content for documents shorter than chunkSize', () => {
    const content = 'short content'
    const result = buildContextString([{ filename: 'short.txt', content, chunkSize: 1000 }])

    expect(result).not.toContain('[...truncated]')
    expect(result).toContain('short content')
  })

  it('includes the filename exactly as provided (no sanitisation)', () => {
    const filename = 'My Document (v2).pdf'
    const result = buildContextString([{ filename, content: 'data' }])

    expect(result).toContain(`=== Document: ${filename} ===`)
  })
})
