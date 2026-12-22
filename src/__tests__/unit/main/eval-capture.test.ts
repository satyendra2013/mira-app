/**
 * Unit tests for main/eval-capture.ts — EvalCapture
 */

jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
jest.mock('electron', () => ({
  app: { getPath: jest.fn().mockReturnValue('/tmp'), on: jest.fn() },
}))
jest.mock('node:fs', () => ({
  mkdirSync: jest.fn(),
  writeFileSync: jest.fn(),
}))

import { EvalCapture } from '../../../main/eval-capture'

// ─── Mock EvalDb ─────────────────────────────────────────────────────────────

function makeEvalDb() {
  return {
    getSetting: jest.fn().mockReturnValue(false),
    listActiveEvalDefinitions: jest.fn().mockReturnValue([]),
    createEvalRun: jest.fn().mockReturnValue({ id: 'run-1' }),
    createPendingJob: jest.fn(),
  }
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('EvalCapture — disabled', () => {
  it('returns null immediately when disabled', () => {
    const evalDb = makeEvalDb()
    evalDb.getSetting.mockReturnValue(false)
    const capture = new EvalCapture(evalDb as any)
    const result = capture.capture({ sessionId: 's1', queryId: 'q1', content: 'hello' })
    expect(result).toBeNull()
    expect(evalDb.listActiveEvalDefinitions).not.toHaveBeenCalled()
  })

  it('returns null after setEnabled(false)', () => {
    const evalDb = makeEvalDb()
    evalDb.getSetting.mockReturnValue(true)
    const capture = new EvalCapture(evalDb as any)
    capture.setEnabled(false)
    expect(capture.capture({ sessionId: 's1', queryId: 'q1', content: 'hi' })).toBeNull()
  })
})

describe('EvalCapture — enabled with no active evals', () => {
  it('returns null when no active eval definitions', () => {
    const evalDb = makeEvalDb()
    evalDb.getSetting.mockReturnValue(true)
    evalDb.listActiveEvalDefinitions.mockReturnValue([])
    const capture = new EvalCapture(evalDb as any)
    capture.setEnabled(true)
    expect(capture.capture({ sessionId: 's1', queryId: 'q1', content: 'hi' })).toBeNull()
    expect(evalDb.createEvalRun).not.toHaveBeenCalled()
  })
})

describe('EvalCapture — enabled with active evals', () => {
  it('creates an eval run and pending jobs, returns runId', () => {
    const evalDb = makeEvalDb()
    evalDb.getSetting.mockReturnValue(true)
    evalDb.listActiveEvalDefinitions.mockReturnValue([
      { id: 'e1', type: 'rule', scope: 'all' },
      { id: 'e2', type: 'llm_judge', scope: 'chat' },
    ])
    const capture = new EvalCapture(evalDb as any)
    capture.setEnabled(true)
    const runId = capture.capture({
      sessionId: 's1',
      queryId: 'q1',
      content: 'response',
      usage: { inputTokens: 10, outputTokens: 5 },
      executionTime: 0.5,
      model: 'claude',
      inputMessage: 'question',
      toolCallCount: 1,
    })
    expect(runId).toBe('run-1')
    expect(evalDb.createEvalRun).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: 's1', queryId: 'q1' })
    )
    expect(evalDb.createPendingJob).toHaveBeenCalledTimes(2)
  })

  it('calls onCapture callback with runId and evalIds', () => {
    const evalDb = makeEvalDb()
    evalDb.getSetting.mockReturnValue(true)
    evalDb.listActiveEvalDefinitions.mockReturnValue([{ id: 'e1', type: 'rule', scope: 'all' }])
    const capture = new EvalCapture(evalDb as any)
    capture.setEnabled(true)
    const onCapture = jest.fn()
    capture.setOnCapture(onCapture)
    capture.capture({ sessionId: 's1', queryId: 'q1', content: 'hi' })
    expect(onCapture).toHaveBeenCalledWith({
      runId: 'run-1',
      sessionId: 's1',
      queryId: 'q1',
      evalIds: ['e1'],
    })
  })

  it('uses activeProfileIds from settings when available', () => {
    const evalDb = makeEvalDb()
    evalDb.getSetting.mockImplementation((key: string) => {
      if (key === 'eval.enabled') return true
      if (key === 'eval.activeProfileIds') return ['p1', 'p2']
      return null
    })
    evalDb.listActiveEvalDefinitions.mockReturnValue([{ id: 'e1', type: 'rule', scope: 'all' }])
    const capture = new EvalCapture(evalDb as any)
    capture.setEnabled(true)
    capture.capture({ sessionId: 's1', queryId: 'q1', content: 'hi' })
    expect(evalDb.createEvalRun).toHaveBeenCalledWith(
      expect.objectContaining({ profileIds: ['p1', 'p2'] })
    )
  })

  it('falls back to legacy activeProfileId setting', () => {
    const evalDb = makeEvalDb()
    evalDb.getSetting.mockImplementation((key: string) => {
      if (key === 'eval.enabled') return true
      if (key === 'eval.activeProfileIds') return null
      if (key === 'eval.activeProfileId') return 'p-legacy'
      return null
    })
    evalDb.listActiveEvalDefinitions.mockReturnValue([{ id: 'e1', type: 'rule', scope: 'all' }])
    const capture = new EvalCapture(evalDb as any)
    capture.setEnabled(true)
    capture.capture({ sessionId: 's1', queryId: 'q1', content: 'hi' })
    expect(evalDb.createEvalRun).toHaveBeenCalledWith(
      expect.objectContaining({ profileId: 'p-legacy', profileIds: ['p-legacy'] })
    )
  })

  it('never throws on error — returns null', () => {
    const evalDb = makeEvalDb()
    evalDb.getSetting.mockReturnValue(true)
    evalDb.listActiveEvalDefinitions.mockImplementation(() => {
      throw new Error('db fail')
    })
    const capture = new EvalCapture(evalDb as any)
    capture.setEnabled(true)
    expect(() => capture.capture({ sessionId: 's1', queryId: 'q1', content: 'hi' })).not.toThrow()
    expect(capture.capture({ sessionId: 's1', queryId: 'q1', content: 'hi' })).toBeNull()
  })

  it('filters evals by mode scope', () => {
    const evalDb = makeEvalDb()
    evalDb.getSetting.mockReturnValue(true)
    evalDb.listActiveEvalDefinitions.mockReturnValue([
      { id: 'e1', type: 'rule', scope: 'all' },
      { id: 'e2', type: 'rule', scope: 'workflow' }, // won't match 'chat'
    ])
    const capture = new EvalCapture(evalDb as any)
    capture.setEnabled(true)
    capture.capture({ sessionId: 's1', queryId: 'q1', content: 'hi' }, 'chat')
    // e2 scope=workflow won't match mode=chat, only e1 (scope=all) is kept
    expect(evalDb.createPendingJob).toHaveBeenCalledTimes(1)
  })
})

describe('EvalCapture — writeHistoryFile', () => {
  it('writes JSONL file and returns path', () => {
    const { mkdirSync, writeFileSync } = require('node:fs')
    const evalDb = makeEvalDb()
    const capture = new EvalCapture(evalDb as any)
    const path = capture.writeHistoryFile('run-123', [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
    ])
    expect(mkdirSync).toHaveBeenCalled()
    expect(writeFileSync).toHaveBeenCalled()
    expect(path).toContain('run-123')
  })

  it('returns null and logs error on failure', () => {
    const { writeFileSync } = require('node:fs')
    ;(writeFileSync as jest.Mock).mockImplementationOnce(() => {
      throw new Error('disk err')
    })
    const evalDb = makeEvalDb()
    const capture = new EvalCapture(evalDb as any)
    const result = capture.writeHistoryFile('run-fail', [{ role: 'user', content: 'x' }])
    expect(result).toBeNull()
  })
})
