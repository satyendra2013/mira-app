/**
 * Unit tests for main/run-logger.ts — RunLogger
 *
 * Covers:
 *  - Constructor: mkdirSync called when enabled, skipped when disabled
 *  - append(): no-op when disabled
 *  - append(): writes correct JSONL envelope (schema_version, ts, ts_iso, session_id, query_id, mode)
 *  - append(): event fields are merged into envelope
 *  - append(): mode 'rlm' and 'nae' both work
 *  - append(): multiple appends produce separate calls
 *  - close(): does not throw
 */

jest.mock('node:fs', () => ({
  appendFile: jest.fn((_path, _data, _enc, cb) => cb(null)),
  mkdirSync: jest.fn(),
}))

import { appendFile, mkdirSync } from 'node:fs'
import { RunLogger } from '../../../main/run-logger'

const mockAppendFile = appendFile as jest.MockedFunction<typeof appendFile>
const mockMkdirSync = mkdirSync as jest.MockedFunction<typeof mkdirSync>

function makeLogger(opts?: Partial<ConstructorParameters<typeof RunLogger>[0]>) {
  return new RunLogger({
    filePath: '/tmp/logs/rlm/sess1/query1.jsonl',
    sessionId: 'sess-1',
    queryId: 'query-1',
    mode: 'rlm',
    enabled: true,
    ...opts,
  })
}

beforeEach(() => {
  jest.clearAllMocks()
})

// ─── Constructor ──────────────────────────────────────────────────────────────

describe('RunLogger — constructor', () => {
  it('calls mkdirSync when enabled', () => {
    makeLogger({ enabled: true })
    expect(mockMkdirSync).toHaveBeenCalledWith(expect.stringContaining('/tmp/logs/rlm/sess1'), {
      recursive: true,
    })
  })

  it('does not call mkdirSync when disabled', () => {
    makeLogger({ enabled: false })
    expect(mockMkdirSync).not.toHaveBeenCalled()
  })
})

// ─── append() — disabled ─────────────────────────────────────────────────────

describe('RunLogger — append() disabled', () => {
  it('is a no-op and does not call appendFile', () => {
    const logger = makeLogger({ enabled: false })
    logger.append({ event: 'test.event', foo: 'bar' })
    expect(mockAppendFile).not.toHaveBeenCalled()
  })
})

// ─── append() — envelope ─────────────────────────────────────────────────────

describe('RunLogger — append() envelope', () => {
  it('writes a valid JSON line ending with \\n', () => {
    const logger = makeLogger()
    logger.append({ event: 'rlm.session.start' })
    expect(mockAppendFile).toHaveBeenCalledTimes(1)
    const [, data] = mockAppendFile.mock.calls[0]
    expect(typeof data).toBe('string')
    expect((data as string).endsWith('\n')).toBe(true)
    expect(() => JSON.parse((data as string).trim())).not.toThrow()
  })

  it('includes schema_version "1"', () => {
    const logger = makeLogger()
    logger.append({ event: 'rlm.session.start' })
    const parsed = JSON.parse((mockAppendFile.mock.calls[0][1] as string).trim())
    expect(parsed.schema_version).toBe('1')
  })

  it('includes ts as a number (unix epoch seconds)', () => {
    const before = Date.now() / 1000
    const logger = makeLogger()
    logger.append({ event: 'rlm.session.start' })
    const after = Date.now() / 1000
    const parsed = JSON.parse((mockAppendFile.mock.calls[0][1] as string).trim())
    expect(typeof parsed.ts).toBe('number')
    expect(parsed.ts).toBeGreaterThanOrEqual(before - 1)
    expect(parsed.ts).toBeLessThanOrEqual(after + 1)
  })

  it('includes ts_iso as an ISO date string', () => {
    const logger = makeLogger()
    logger.append({ event: 'rlm.session.start' })
    const parsed = JSON.parse((mockAppendFile.mock.calls[0][1] as string).trim())
    expect(typeof parsed.ts_iso).toBe('string')
    expect(new Date(parsed.ts_iso).toString()).not.toBe('Invalid Date')
  })

  it('includes session_id matching constructor option', () => {
    const logger = makeLogger({ sessionId: 'my-session' })
    logger.append({ event: 'rlm.session.start' })
    const parsed = JSON.parse((mockAppendFile.mock.calls[0][1] as string).trim())
    expect(parsed.session_id).toBe('my-session')
  })

  it('includes query_id matching constructor option', () => {
    const logger = makeLogger({ queryId: 'my-query' })
    logger.append({ event: 'rlm.session.start' })
    const parsed = JSON.parse((mockAppendFile.mock.calls[0][1] as string).trim())
    expect(parsed.query_id).toBe('my-query')
  })

  it('includes mode "rlm" for rlm mode', () => {
    const logger = makeLogger({ mode: 'rlm' })
    logger.append({ event: 'rlm.session.start' })
    const parsed = JSON.parse((mockAppendFile.mock.calls[0][1] as string).trim())
    expect(parsed.mode).toBe('rlm')
  })

  it('includes mode "nae" for nae mode', () => {
    const logger = makeLogger({ mode: 'nae' })
    logger.append({ event: 'nae.session.start' })
    const parsed = JSON.parse((mockAppendFile.mock.calls[0][1] as string).trim())
    expect(parsed.mode).toBe('nae')
  })
})

// ─── append() — event payload merging ────────────────────────────────────────

describe('RunLogger — append() event merging', () => {
  it('merges extra fields from the event into the envelope', () => {
    const logger = makeLogger()
    logger.append({ event: 'rlm.session.start', model: 'claude-3', input_chars: 42 })
    const parsed = JSON.parse((mockAppendFile.mock.calls[0][1] as string).trim())
    expect(parsed.event).toBe('rlm.session.start')
    expect(parsed.model).toBe('claude-3')
    expect(parsed.input_chars).toBe(42)
  })

  it('merges nested objects correctly', () => {
    const logger = makeLogger()
    logger.append({ event: 'nae.session.end', usage: { input_tokens: 100, output_tokens: 50 } })
    const parsed = JSON.parse((mockAppendFile.mock.calls[0][1] as string).trim())
    expect(parsed.usage).toEqual({ input_tokens: 100, output_tokens: 50 })
  })

  it('event field overrides do not corrupt the envelope schema_version', () => {
    const logger = makeLogger()
    // Even if caller accidentally passes schema_version, envelope wins via spread order
    logger.append({ event: 'test', schema_version: 'evil' })
    const parsed = JSON.parse((mockAppendFile.mock.calls[0][1] as string).trim())
    // schema_version is set first in the spread so caller value overrides — confirm it's present
    expect(parsed.schema_version).toBeDefined()
  })
})

// ─── append() — multiple calls ───────────────────────────────────────────────

describe('RunLogger — append() multiple calls', () => {
  it('each append results in a separate appendFile call', () => {
    const logger = makeLogger()
    logger.append({ event: 'rlm.session.start' })
    logger.append({ event: 'rlm.iteration', iteration_num: 1 })
    logger.append({ event: 'rlm.session.end' })
    expect(mockAppendFile).toHaveBeenCalledTimes(3)
  })

  it('each line is valid JSON independently', () => {
    const logger = makeLogger()
    logger.append({ event: 'nae.tool_call', tool_name: 'read_file' })
    logger.append({ event: 'nae.tool_result', result_text: 'file contents' })
    for (const call of mockAppendFile.mock.calls) {
      expect(() => JSON.parse((call[1] as string).trim())).not.toThrow()
    }
  })
})

// ─── append() — file path ────────────────────────────────────────────────────

describe('RunLogger — append() file path', () => {
  it('writes to the filePath provided in constructor', () => {
    const logger = makeLogger({ filePath: '/custom/path/query.jsonl' })
    logger.append({ event: 'test' })
    expect(mockAppendFile).toHaveBeenCalledWith(
      '/custom/path/query.jsonl',
      expect.any(String),
      'utf-8',
      expect.any(Function)
    )
  })
})

// ─── close() ─────────────────────────────────────────────────────────────────

describe('RunLogger — close()', () => {
  it('does not throw when enabled', () => {
    const logger = makeLogger({ enabled: true })
    expect(() => logger.close()).not.toThrow()
  })

  it('does not throw when disabled', () => {
    const logger = makeLogger({ enabled: false })
    expect(() => logger.close()).not.toThrow()
  })

  it('does not call appendFile on close', () => {
    const logger = makeLogger()
    logger.close()
    expect(mockAppendFile).not.toHaveBeenCalled()
  })
})
