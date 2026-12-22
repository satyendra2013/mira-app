/**
 * Score Aggregator — computes weighted composite score after all evals on a run complete.
 *
 * Formula: composite = Σ(score_i × weight_i) / Σ(weight_i)
 * Critical override: if ANY critical eval fails → composite = 0, criticalFailure = true
 */

import type {
  EvalDefinition,
  EvalResult,
  AggregatedScore,
  ScoreBreakdown,
} from '../../shared/eval-types'

export function computeAggregatedScore(
  runId: string,
  results: EvalResult[],
  evalDefs: EvalDefinition[]
): AggregatedScore {
  const now = new Date().toISOString()

  if (results.length === 0) {
    return {
      runId,
      compositeScore: 0,
      passed: false,
      criticalFailure: false,
      breakdown: [],
      totalEvals: 0,
      passedEvals: 0,
      regressionDetected: false,
      createdAt: now,
    }
  }

  const evalDefMap = new Map(evalDefs.map((d) => [d.id, d]))
  const breakdown: ScoreBreakdown[] = []
  let criticalFailure = false

  for (const result of results) {
    if (result.status !== 'complete') continue
    const def = evalDefMap.get(result.evalId)
    if (!def) continue

    // Use humanOverride score if available
    const score = result.humanOverride?.score ?? result.score
    const passed = result.humanOverride
      ? score >= ((def.config as { passThreshold?: number })?.passThreshold ?? 0.7)
      : result.passed

    breakdown.push({
      evalId: result.evalId,
      evalName: def.name,
      score,
      weight: def.weight,
      passed,
      priority: def.priority,
    })

    if (def.priority === 'critical' && !passed) {
      criticalFailure = true
    }
  }

  // Weighted composite score
  const totalWeight = breakdown.reduce((sum, b) => sum + b.weight, 0)
  const weightedSum = breakdown.reduce((sum, b) => sum + b.score * b.weight, 0)
  const rawComposite = totalWeight > 0 ? weightedSum / totalWeight : 0

  // Critical override
  const compositeScore = criticalFailure ? 0 : Math.round(rawComposite * 1000) / 1000

  const passedEvals = breakdown.filter((b) => b.passed).length
  const regressionDetected = results.some((r) => r.regressionDetected)

  // Overall pass: composite >= 0.7 by default (configurable via profile)
  const passed = !criticalFailure && compositeScore >= 0.7

  return {
    runId,
    compositeScore,
    passed,
    criticalFailure,
    breakdown,
    totalEvals: breakdown.length,
    passedEvals,
    regressionDetected,
    createdAt: now,
  }
}
