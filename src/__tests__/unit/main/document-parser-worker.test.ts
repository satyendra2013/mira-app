/**
 * Unit tests for the document-parser Worker logic (CSV branch).
 *
 * The worker is structured as a self-invoking async function that reads
 * workerData and posts results via parentPort.  We test it by mocking
 * worker_threads to inject controlled input and capture the postMessage call.
 */

// ─── worker_threads mock ──────────────────────────────────────────────────────

const mockPostMessage = jest.fn()
let workerDataStore: Record<string, unknown> = {}

jest.mock('worker_threads', () => ({
  get workerData() {
    return workerDataStore
  },
  parentPort: { postMessage: mockPostMessage },
}))

// Suppress pdf-parse and mammoth so only the CSV/text branches are relevant
jest.mock('pdf-parse/lib/pdf-parse.js', () => ({ default: jest.fn() }))
jest.mock('mammoth', () => ({ extractRawText: jest.fn() }))
jest.mock('electron-log', () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn() }))

// ─── Helper to run the worker with given input ────────────────────────────────

async function runWorker(input: {
  filename: string
  mimeType: string
  content: string
  chunkSize?: number
  chunkOverlap?: number
}): Promise<ReturnType<typeof mockPostMessage>['mock']['calls'][0][0]> {
  jest.resetModules()
  mockPostMessage.mockReset()

  workerDataStore = {
    buffer: Buffer.from(input.content, 'utf8'),
    filename: input.filename,
    mimeType: input.mimeType,
    chunkSize: input.chunkSize ?? 8000,
    chunkOverlap: input.chunkOverlap ?? 200,
  }

  // Re-require the worker to trigger its run() call with fresh workerData
  require('../../../workers/document-parser.worker')

  // Wait for the async run() to complete
  await new Promise((resolve) => setTimeout(resolve, 50))

  expect(mockPostMessage).toHaveBeenCalledTimes(1)
  return mockPostMessage.mock.calls[0][0]
}

// ─── CSV branch ───────────────────────────────────────────────────────────────

describe('document-parser worker — CSV parsing', () => {
  it('stores only the header row as content (not the full file)', async () => {
    const csv = 'col1,col2,col3\nrow1a,row1b,row1c\nrow2a,row2b,row2c\n'
    const result = await runWorker({ filename: 'data.csv', mimeType: 'text/csv', content: csv })

    // Content should be just the header line, not the full CSV
    expect(result.content).toBe('col1,col2,col3')
  })

  it('sets metadata.headers as parsed array from the first line', async () => {
    const csv = 'col1,col2,col3\nrow1a,row1b,row1c\n'
    const result = await runWorker({ filename: 'data.csv', mimeType: 'text/csv', content: csv })

    expect(result.metadata.headers).toEqual(['col1', 'col2', 'col3'])
  })

  it('sets metadata.rows to the number of data rows (excluding header)', async () => {
    const csv = 'a,b\n1,2\n3,4\n5,6\n'
    const result = await runWorker({ filename: 'data.csv', mimeType: 'text/csv', content: csv })

    expect(result.metadata.rows).toBe(3)
  })

  it('returns empty content and no metadata.headers for an empty CSV', async () => {
    const result = await runWorker({ filename: 'empty.csv', mimeType: 'text/csv', content: '' })

    expect(result.content).toBe('')
    expect(result.metadata.headers).toBeUndefined()
    expect(result.metadata.rows).toBeUndefined()
  })

  it('handles CSV identified by file extension when mimeType is generic', async () => {
    const csv = 'x,y\n1,2\n'
    const result = await runWorker({
      filename: 'export.csv',
      mimeType: 'application/octet-stream',
      content: csv,
    })

    // Extension-based detection: should still only store header
    expect(result.content).toBe('x,y')
    expect(result.metadata.headers).toEqual(['x', 'y'])
  })

  it('trims whitespace from header column names', async () => {
    const csv = ' col1 , col2 , col3 \ndata\n'
    const result = await runWorker({ filename: 'spaces.csv', mimeType: 'text/csv', content: csv })

    expect(result.metadata.headers).toEqual(['col1', 'col2', 'col3'])
  })

  it('does not include the full CSV rows in content', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => `row${i}a,row${i}b`).join('\n')
    const csv = `header1,header2\n${rows}\n`
    const result = await runWorker({ filename: 'large.csv', mimeType: 'text/csv', content: csv })

    expect(result.content).not.toContain('row0a')
    expect(result.content).toBe('header1,header2')
    expect(result.metadata.rows).toBe(100)
  })
})

// ─── Plain text branch (sanity check — full content preserved) ────────────────

describe('document-parser worker — plain text parsing', () => {
  it('stores the full content for plain text files', async () => {
    const text = 'Hello, world! This is a plain text file.'
    const result = await runWorker({ filename: 'notes.txt', mimeType: 'text/plain', content: text })

    expect(result.content).toBe(text)
  })
})
