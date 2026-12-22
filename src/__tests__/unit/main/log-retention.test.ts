/**
 * Unit tests for main/log-retention.ts
 *
 * Covers:
 *  - deleteLogFilesOlderThan: deletes old .jsonl, skips recent, skips non-jsonl,
 *    accumulates freedBytes, handles missing dir, handles stat errors, recurses
 *  - computeLogDirSize: sums only .jsonl files, handles missing dir
 *  - initLogDirs: creates rlm and nae subdirs
 *  - LogRetention: start/stop lifecycle, runCleanup honours retentionDays=0,
 *    logs when files deleted, logs error on failure
 */

jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))

const mockReaddirSync = jest.fn()
const mockStatSync = jest.fn()
const mockRmSync = jest.fn()
const mockMkdirSync = jest.fn()

jest.mock('node:fs', () => ({
  readdirSync: (...args: any[]) => mockReaddirSync(...args),
  statSync: (...args: any[]) => mockStatSync(...args),
  rmSync: (...args: any[]) => mockRmSync(...args),
  mkdirSync: (...args: any[]) => mockMkdirSync(...args),
}))

import {
  deleteLogFilesOlderThan,
  computeLogDirSize,
  initLogDirs,
  LogRetention,
} from '../../../main/log-retention'

const BASE = '/userData'
const LOGS_DIR = `${BASE}/logs`

function makeEvalDb(retentionDays = 7) {
  return { getSetting: jest.fn().mockReturnValue(retentionDays) }
}

function fileStat(mtimeMs: number, size = 100) {
  return { isDirectory: () => false, mtimeMs, size }
}

function dirStat() {
  return { isDirectory: () => true, mtimeMs: Date.now(), size: 0 }
}

beforeEach(() => {
  jest.clearAllMocks()
})

// ─── deleteLogFilesOlderThan ──────────────────────────────────────────────────

describe('deleteLogFilesOlderThan', () => {
  it('returns { deleted: 0, freedBytes: 0 } when directory read throws', () => {
    mockReaddirSync.mockImplementation(() => {
      throw new Error('ENOENT')
    })
    expect(deleteLogFilesOlderThan(LOGS_DIR, Date.now())).toEqual({ deleted: 0, freedBytes: 0 })
  })

  it('returns { deleted: 0, freedBytes: 0 } for empty directory', () => {
    mockReaddirSync.mockReturnValue([])
    expect(deleteLogFilesOlderThan(LOGS_DIR, Date.now())).toEqual({ deleted: 0, freedBytes: 0 })
  })

  it('deletes a .jsonl file older than cutoff', () => {
    const oldTime = Date.now() - 10 * 24 * 60 * 60 * 1000
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000
    mockReaddirSync.mockReturnValue(['q1.jsonl'])
    mockStatSync.mockReturnValue(fileStat(oldTime, 200))
    const result = deleteLogFilesOlderThan(LOGS_DIR, cutoff)
    expect(result.deleted).toBe(1)
    expect(result.freedBytes).toBe(200)
    expect(mockRmSync).toHaveBeenCalledWith(`${LOGS_DIR}/q1.jsonl`, { force: true })
  })

  it('does not delete a .jsonl file newer than cutoff', () => {
    const recentTime = Date.now()
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000
    mockReaddirSync.mockReturnValue(['q1.jsonl'])
    mockStatSync.mockReturnValue(fileStat(recentTime, 200))
    expect(deleteLogFilesOlderThan(LOGS_DIR, cutoff).deleted).toBe(0)
    expect(mockRmSync).not.toHaveBeenCalled()
  })

  it('ignores non-.jsonl files', () => {
    mockReaddirSync.mockReturnValue(['README.txt', 'data.json', 'image.png'])
    mockStatSync.mockReturnValue(fileStat(0, 999))
    expect(deleteLogFilesOlderThan(LOGS_DIR, Date.now()).deleted).toBe(0)
    expect(mockRmSync).not.toHaveBeenCalled()
  })

  it('accumulates deleted count and freedBytes across multiple files', () => {
    const oldTime = Date.now() - 20 * 24 * 60 * 60 * 1000
    mockReaddirSync.mockReturnValue(['q1.jsonl', 'q2.jsonl', 'q3.jsonl'])
    mockStatSync.mockReturnValue(fileStat(oldTime, 100))
    const result = deleteLogFilesOlderThan(LOGS_DIR, Date.now() - 7 * 24 * 60 * 60 * 1000)
    expect(result.deleted).toBe(3)
    expect(result.freedBytes).toBe(300)
  })

  it('recurses into subdirectories', () => {
    const oldTime = Date.now() - 10 * 24 * 60 * 60 * 1000
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000
    mockReaddirSync.mockImplementation((d: string) => {
      if (d === LOGS_DIR) return ['session1']
      if (d === `${LOGS_DIR}/session1`) return ['q1.jsonl']
      return []
    })
    mockStatSync.mockImplementation((p: string) => {
      if (p === `${LOGS_DIR}/session1`) return dirStat()
      return fileStat(oldTime, 150)
    })
    const result = deleteLogFilesOlderThan(LOGS_DIR, cutoff)
    expect(result.deleted).toBe(1)
    expect(result.freedBytes).toBe(150)
  })

  it('skips files that disappear between readdir and stat', () => {
    mockReaddirSync.mockReturnValue(['q1.jsonl'])
    mockStatSync.mockImplementation(() => {
      throw new Error('ENOENT')
    })
    expect(deleteLogFilesOlderThan(LOGS_DIR, Date.now())).toEqual({ deleted: 0, freedBytes: 0 })
  })

  it('handles error when checking/removing parent dir gracefully', () => {
    const oldTime = Date.now() - 10 * 24 * 60 * 60 * 1000
    mockReaddirSync.mockImplementation((d: string) => {
      if (d === LOGS_DIR) return ['session1']
      if (d === `${LOGS_DIR}/session1`) return ['q1.jsonl']
      throw new Error('already gone') // parent readdirSync throws
    })
    mockStatSync.mockImplementation((p: string) => {
      if (p === `${LOGS_DIR}/session1`) return dirStat()
      return fileStat(oldTime, 100)
    })
    expect(() =>
      deleteLogFilesOlderThan(LOGS_DIR, Date.now() - 7 * 24 * 60 * 60 * 1000)
    ).not.toThrow()
  })

  it('attempts to remove empty parent dir after deletion', () => {
    const oldTime = Date.now() - 10 * 24 * 60 * 60 * 1000
    // Walk calls: readdirSync(LOGS_DIR) → ['session1'], readdirSync(session1) → ['q1.jsonl']
    // Parent-check call: readdirSync(session1) → [] (empty after deletion)
    let readdirCallCount = 0
    mockReaddirSync.mockImplementation((d: string) => {
      readdirCallCount++
      if (readdirCallCount === 1) return ['session1'] // walkFiles: root
      if (readdirCallCount === 2) return ['q1.jsonl'] // walkFiles: session1
      return [] // parent check: empty
    })
    mockStatSync.mockImplementation((p: string) => {
      if (p === `${LOGS_DIR}/session1`) return dirStat()
      return fileStat(oldTime, 100)
    })
    deleteLogFilesOlderThan(LOGS_DIR, Date.now() - 7 * 24 * 60 * 60 * 1000)
    expect(mockRmSync).toHaveBeenCalledWith(`${LOGS_DIR}/session1/q1.jsonl`, { force: true })
    expect(mockRmSync).toHaveBeenCalledWith(`${LOGS_DIR}/session1`, {
      recursive: true,
      force: true,
    })
  })
})

// ─── computeLogDirSize ────────────────────────────────────────────────────────

describe('computeLogDirSize', () => {
  it('returns 0 for an empty directory', () => {
    mockReaddirSync.mockReturnValue([])
    expect(computeLogDirSize(LOGS_DIR)).toBe(0)
  })

  it('sums size of .jsonl files only', () => {
    mockReaddirSync.mockReturnValue(['q1.jsonl', 'q2.jsonl', 'notes.txt'])
    mockStatSync.mockImplementation((p: string) => {
      if (p.endsWith('.jsonl')) return fileStat(Date.now(), 500)
      return fileStat(Date.now(), 999)
    })
    expect(computeLogDirSize(LOGS_DIR)).toBe(1000) // 2 × 500
  })

  it('returns 0 when directory read throws', () => {
    mockReaddirSync.mockImplementation(() => {
      throw new Error('ENOENT')
    })
    expect(computeLogDirSize(LOGS_DIR)).toBe(0)
  })

  it('skips files whose stat throws', () => {
    mockReaddirSync.mockReturnValue(['q1.jsonl'])
    mockStatSync.mockImplementation(() => {
      throw new Error('gone')
    })
    expect(computeLogDirSize(LOGS_DIR)).toBe(0)
  })
})

// ─── initLogDirs ──────────────────────────────────────────────────────────────

describe('initLogDirs', () => {
  it('creates logs/rlm and logs/nae under userData', () => {
    initLogDirs(BASE)
    expect(mockMkdirSync).toHaveBeenCalledWith(`${BASE}/logs/rlm`, { recursive: true })
    expect(mockMkdirSync).toHaveBeenCalledWith(`${BASE}/logs/nae`, { recursive: true })
  })

  it('calls mkdirSync exactly twice', () => {
    initLogDirs(BASE)
    expect(mockMkdirSync).toHaveBeenCalledTimes(2)
  })
})

// ─── LogRetention — lifecycle ─────────────────────────────────────────────────

describe('LogRetention — start/stop', () => {
  it('stop() is safe to call before start()', () => {
    const retention = new LogRetention(makeEvalDb() as any, BASE)
    expect(() => retention.stop()).not.toThrow()
  })

  it('stop() after start() does not throw', () => {
    const retention = new LogRetention(makeEvalDb() as any, BASE)
    jest.useFakeTimers()
    retention.start()
    expect(() => retention.stop()).not.toThrow()
    jest.useRealTimers()
  })

  it('start() triggers runCleanup after 30s startup delay', async () => {
    const retention = new LogRetention(makeEvalDb() as any, BASE)
    const spy = jest.spyOn(retention as any, 'runCleanup').mockResolvedValue(undefined)
    jest.useFakeTimers()
    retention.start()
    await jest.advanceTimersByTimeAsync(31_000)
    jest.useRealTimers()
    expect(spy).toHaveBeenCalled()
    retention.stop()
  })
})

describe('LogRetention — runCleanup', () => {
  it('skips deletion when retentionDays is 0 (keep forever)', async () => {
    const retention = new LogRetention(makeEvalDb(0) as any, BASE)
    mockReaddirSync.mockReturnValue([])
    await (retention as any).runCleanup()
    expect(mockRmSync).not.toHaveBeenCalled()
  })

  it('deletes old logs and emits info log when files are deleted', async () => {
    const log = require('electron-log')
    const oldTime = Date.now() - 20 * 24 * 60 * 60 * 1000
    mockReaddirSync.mockReturnValue(['q1.jsonl'])
    mockStatSync.mockReturnValue(fileStat(oldTime, 100))
    const retention = new LogRetention(makeEvalDb(7) as any, BASE)
    await (retention as any).runCleanup()
    expect(log.info).toHaveBeenCalledWith(expect.stringContaining('LogRetention: deleted'))
  })

  it('does not log info when no files were deleted', async () => {
    const log = require('electron-log')
    mockReaddirSync.mockReturnValue(['q1.jsonl'])
    mockStatSync.mockReturnValue(fileStat(Date.now(), 100))
    const retention = new LogRetention(makeEvalDb(7) as any, BASE)
    await (retention as any).runCleanup()
    expect(log.info).not.toHaveBeenCalledWith(expect.stringContaining('LogRetention: deleted'))
  })

  it('logs error and does not throw when getSetting throws', async () => {
    const log = require('electron-log')
    const evalDb = {
      getSetting: jest.fn().mockImplementation(() => {
        throw new Error('db down')
      }),
    }
    const retention = new LogRetention(evalDb as any, BASE)
    await expect((retention as any).runCleanup()).resolves.not.toThrow()
    expect(log.error).toHaveBeenCalledWith('LogRetention: cleanup failed:', expect.any(Error))
  })
})
