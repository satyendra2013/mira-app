/**
 * stats.ts — Pure statistical utility functions for A/B eval comparison.
 * No external dependencies. Used by the eval IPC handler in the main process.
 */

export function mean(arr: number[]): number {
  if (arr.length === 0) return 0
  return arr.reduce((a, b) => a + b, 0) / arr.length
}

export function stdDev(arr: number[]): number {
  if (arr.length < 2) return 0
  const m = mean(arr)
  const variance = arr.reduce((a, b) => a + Math.pow(b - m, 2), 0) / arr.length
  return Math.sqrt(variance)
}

export function median(arr: number[]): number {
  if (arr.length === 0) return 0
  const sorted = [...arr].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}

/**
 * Approximate standard normal CDF using Abramowitz & Stegun formula 26.2.17.
 * Accurate to ~7 decimal places for |z| < 3.5.
 */
function normalCDF(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z))
  const poly =
    t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))))
  const pdf = Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI)
  const cdf = 1 - pdf * poly
  return z >= 0 ? cdf : 1 - cdf
}

/**
 * Mann-Whitney U test with normal approximation.
 * Returns U statistic (for group A) and two-tailed p-value.
 * Reliable for n > ~10 per group. For smaller samples results are indicative.
 */
export function mannWhitneyU(a: number[], b: number[]): { u: number; pValue: number } {
  if (a.length === 0 || b.length === 0) return { u: 0, pValue: 1 }
  const n1 = a.length
  const n2 = b.length

  // Count: for each a_i, how many b_j < a_i (plus 0.5 for ties)
  let u = 0
  for (const ai of a) {
    for (const bi of b) {
      if (ai > bi) u += 1
      else if (ai === bi) u += 0.5
    }
  }

  // Normal approximation
  const meanU = (n1 * n2) / 2
  const sigmaU = Math.sqrt((n1 * n2 * (n1 + n2 + 1)) / 12)
  if (sigmaU === 0) return { u, pValue: 1 }

  const z = (u - meanU) / sigmaU
  const pValue = 2 * (1 - normalCDF(Math.abs(z)))
  return { u, pValue }
}

/**
 * Cohen's d effect size.
 * Positive d → group A has higher mean.
 * Negative d → group B has higher mean.
 * Convention: |d| < 0.2 negligible, < 0.5 small, < 0.8 medium, ≥ 0.8 large.
 */
export function cohensD(a: number[], b: number[]): number {
  if (a.length < 2 || b.length < 2) return 0
  const meanA = mean(a)
  const meanB = mean(b)

  // Pooled standard deviation (Welch / pooled formula)
  const varA = a.reduce((s, x) => s + Math.pow(x - meanA, 2), 0) / (a.length - 1)
  const varB = b.reduce((s, x) => s + Math.pow(x - meanB, 2), 0) / (b.length - 1)
  const pooledSD = Math.sqrt(
    (varA * (a.length - 1) + varB * (b.length - 1)) / (a.length + b.length - 2)
  )

  if (pooledSD === 0) return 0
  return (meanA - meanB) / pooledSD
}
