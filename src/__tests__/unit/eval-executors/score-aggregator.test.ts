/**
 * Unit tests for score-aggregator.ts
 *
 * Tests the weighted composite score computation, critical-failure override,
 * human-override scoring, and regression detection.
 */

import { computeAggregatedScore } from '../../../main/eval-executors/score-aggregator'
import type { EvalDefinition, EvalResult } from '../../../shared/eval-types'

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeDef(partial: Partial<EvalDefinition> = {}): EvalDefinition {
  return {
    id: 'eval-1',
    name: 'Test Eval',
    type: 'rule',
    status: 'active',
    scope: 'chat',
    priority: 'normal',
    weight: 1,
    version: 1,
    config: { ruleType: 'keyword_contains', keywords: [] },
    profileIds: [],
    hasPassingTest: true,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...partial,
  }
}

function makeResult(partial: Partial<EvalResult> = {}): EvalResult {
  return {
    id: 'result-1',
    runId: 'run-1',
    evalId: 'eval-1',
    evalVersion: 1,
    status: 'complete',
    score: 1.0,
    passed: true,
    detail: '',
    regressionDetected: false,
    createdAt: new Date().toISOString(),
    ...partial,
  }
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('computeAggregatedScore', () => {
  describe('empty results', () => {
    it('returns a zero composite score when no results are provided', () => {
      const result = computeAggregatedScore('run-1', [], [])

      expect(result.compositeScore).toBe(0)
      expect(result.passed).toBe(false)
      expect(result.totalEvals).toBe(0)
      expect(result.passedEvals).toBe(0)
    })

    it('sets criticalFailure to false when no results are provided', () => {
      const result = computeAggregatedScore('run-1', [], [])
      expect(result.criticalFailure).toBe(false)
    })

    it('returns the provided runId unchanged', () => {
      const result = computeAggregatedScore('my-run-xyz', [], [])
      expect(result.runId).toBe('my-run-xyz')
    })
  })

  describe('single passing eval', () => {
    it('returns composite score of 1.0 for a perfect score', () => {
      const defs = [makeDef({ id: 'e1', weight: 1 })]
      const results = [makeResult({ evalId: 'e1', score: 1.0, passed: true })]
      const out = computeAggregatedScore('run-1', results, defs)

      expect(out.compositeScore).toBe(1)
      expect(out.passed).toBe(true)
      expect(out.passedEvals).toBe(1)
      expect(out.totalEvals).toBe(1)
    })

    it('fails when composite score is below the 0.7 threshold', () => {
      const defs = [makeDef({ id: 'e1', weight: 1 })]
      const results = [makeResult({ evalId: 'e1', score: 0.5, passed: false })]
      const out = computeAggregatedScore('run-1', results, defs)

      expect(out.passed).toBe(false)
      expect(out.compositeScore).toBe(0.5)
    })
  })

  describe('weighted composite calculation', () => {
    it('computes correct weighted average across multiple evals', () => {
      // (0.8 * 2 + 1.0 * 1) / (2 + 1) = 2.6 / 3 ≈ 0.867
      const defs = [makeDef({ id: 'e1', weight: 2 }), makeDef({ id: 'e2', weight: 1 })]
      const results = [
        makeResult({ evalId: 'e1', score: 0.8, passed: true }),
        makeResult({ evalId: 'e2', score: 1.0, passed: true }),
      ]
      const out = computeAggregatedScore('run-1', results, defs)

      expect(out.compositeScore).toBeCloseTo(0.867, 3)
      expect(out.passed).toBe(true)
    })

    it('ignores results that are not in "complete" status', () => {
      const defs = [makeDef({ id: 'e1', weight: 1 }), makeDef({ id: 'e2', weight: 1 })]
      const results = [
        makeResult({ evalId: 'e1', score: 1.0, passed: true, status: 'complete' }),
        makeResult({ evalId: 'e2', score: 0.0, passed: false, status: 'error' }),
      ]
      const out = computeAggregatedScore('run-1', results, defs)

      // Only e1 counts, score should be 1.0
      expect(out.compositeScore).toBe(1.0)
      expect(out.totalEvals).toBe(1)
    })
  })

  describe('critical failure override', () => {
    it('forces composite score to 0 when a critical eval fails', () => {
      const defs = [
        makeDef({ id: 'e1', priority: 'critical', weight: 1 }),
        makeDef({ id: 'e2', priority: 'normal', weight: 1 }),
      ]
      const results = [
        makeResult({ evalId: 'e1', score: 0.0, passed: false }),
        makeResult({ evalId: 'e2', score: 1.0, passed: true }),
      ]
      const out = computeAggregatedScore('run-1', results, defs)

      expect(out.compositeScore).toBe(0)
      expect(out.criticalFailure).toBe(true)
      expect(out.passed).toBe(false)
    })

    it('does not trigger criticalFailure when a critical eval passes', () => {
      const defs = [makeDef({ id: 'e1', priority: 'critical', weight: 1 })]
      const results = [makeResult({ evalId: 'e1', score: 1.0, passed: true })]
      const out = computeAggregatedScore('run-1', results, defs)

      expect(out.criticalFailure).toBe(false)
      expect(out.compositeScore).toBe(1.0)
    })
  })

  describe('human override scoring', () => {
    it('uses humanOverride score instead of the original eval score', () => {
      const defs = [makeDef({ id: 'e1', weight: 1 })]
      // Original score 0.2 (failing), but human overrides to 0.9 (passing)
      const results = [
        makeResult({
          evalId: 'e1',
          score: 0.2,
          passed: false,
          humanOverride: {
            score: 0.9,
            reviewerNote: 'Manually reviewed',
            reviewedAt: new Date().toISOString(),
          },
        }),
      ]
      const out = computeAggregatedScore('run-1', results, defs)

      expect(out.compositeScore).toBe(0.9)
    })
  })

  describe('regression detection', () => {
    it('sets regressionDetected to true when at least one result has a regression', () => {
      const defs = [makeDef({ id: 'e1', weight: 1 }), makeDef({ id: 'e2', weight: 1 })]
      const results = [
        makeResult({ evalId: 'e1', score: 1.0, passed: true, regressionDetected: false }),
        makeResult({ evalId: 'e2', score: 0.8, passed: true, regressionDetected: true }),
      ]
      const out = computeAggregatedScore('run-1', results, defs)

      expect(out.regressionDetected).toBe(true)
    })

    it('sets regressionDetected to false when no results have regressions', () => {
      const defs = [makeDef({ id: 'e1', weight: 1 })]
      const results = [
        makeResult({ evalId: 'e1', score: 1.0, passed: true, regressionDetected: false }),
      ]
      const out = computeAggregatedScore('run-1', results, defs)

      expect(out.regressionDetected).toBe(false)
    })
  })
})
