/**
 * Unit tests for main/eval-retention.ts — EvalRetention
 */

jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))

import { EvalRetention } from '../../../main/eval-retention'

function makeEvalDb() {
  return {
    getSetting: jest.fn().mockReturnValue(90),
    deleteOldRuns: jest.fn().mockReturnValue(0),
    getDbSizeBytes: jest.fn().mockReturnValue(0),
    vacuum: jest.fn(),
  }
}

describe('EvalRetention — start/stop', () => {
  it('stop() clears the timer', () => {
    const evalDb = makeEvalDb()
    const retention = new EvalRetention(evalDb as any)
    jest.useFakeTimers()
    retention.start()
    retention.stop()
    jest.useRealTimers()
    // Should not throw
  })

  it('stop() is safe to call before start()', () => {
    const evalDb = makeEvalDb()
    const retention = new EvalRetention(evalDb as any)
    expect(() => retention.stop()).not.toThrow()
  })
})

describe('EvalRetention — runCleanup', () => {
  it('deletes old runs and logs when deleted > 0', async () => {
    const evalDb = makeEvalDb()
    evalDb.deleteOldRuns.mockReturnValue(5)
    evalDb.getDbSizeBytes.mockReturnValue(100)
    const retention = new EvalRetention(evalDb as any)
    await (retention as any).runCleanup()
    expect(evalDb.deleteOldRuns).toHaveBeenCalledWith(90)
  })

  it('runs VACUUM when weekly interval has elapsed and db is under size guard', async () => {
    const evalDb = makeEvalDb()
    evalDb.getDbSizeBytes.mockReturnValue(100) // under 500MB
    const retention = new EvalRetention(evalDb as any)
    ;(retention as any).lastVacuum = 0 // force weekly interval check to pass
    await (retention as any).runCleanup()
    expect(evalDb.vacuum).toHaveBeenCalled()
  })

  it('skips VACUUM when db size exceeds MAX_DB_SIZE_BYTES', async () => {
    const evalDb = makeEvalDb()
    evalDb.getDbSizeBytes.mockReturnValue(600 * 1024 * 1024) // 600 MB > 500 MB limit
    const retention = new EvalRetention(evalDb as any)
    ;(retention as any).lastVacuum = 0
    await (retention as any).runCleanup()
    expect(evalDb.vacuum).not.toHaveBeenCalled()
  })

  it('skips VACUUM when weekly interval has not elapsed', async () => {
    const evalDb = makeEvalDb()
    evalDb.getDbSizeBytes.mockReturnValue(100)
    const retention = new EvalRetention(evalDb as any)
    ;(retention as any).lastVacuum = Date.now() // just vacuumed
    await (retention as any).runCleanup()
    expect(evalDb.vacuum).not.toHaveBeenCalled()
  })

  it('logs error and does not throw when cleanup fails', async () => {
    const evalDb = makeEvalDb()
    evalDb.deleteOldRuns.mockImplementation(() => {
      throw new Error('db error')
    })
    const retention = new EvalRetention(evalDb as any)
    await expect((retention as any).runCleanup()).resolves.not.toThrow()
  })
})

describe('EvalRetention — start triggers cleanup after delay', () => {
  it('calls runCleanup when startup delay fires', async () => {
    const evalDb = makeEvalDb()
    const retention = new EvalRetention(evalDb as any)
    const cleanupSpy = jest.spyOn(retention as any, 'runCleanup').mockResolvedValue(undefined)
    jest.useFakeTimers()
    retention.start()
    await jest.advanceTimersByTimeAsync(31_000) // > 30s startup delay
    jest.useRealTimers()
    expect(cleanupSpy).toHaveBeenCalled()
    retention.stop()
  })
})
