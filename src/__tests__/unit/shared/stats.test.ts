/**
 * Unit tests for shared/stats.ts
 *
 * Tests all exported statistical functions: mean, stdDev, median,
 * mannWhitneyU, and cohensD. All tests are pure computations — no I/O.
 */

import { mean, stdDev, median, mannWhitneyU, cohensD } from '../../../shared/stats'

describe('mean', () => {
  it('returns 0 for an empty array', () => {
    expect(mean([])).toBe(0)
  })

  it('returns the single value for a one-element array', () => {
    expect(mean([42])).toBe(42)
  })

  it('correctly computes the arithmetic mean', () => {
    expect(mean([1, 2, 3, 4, 5])).toBe(3)
  })

  it('handles negative numbers', () => {
    expect(mean([-2, 0, 2])).toBe(0)
  })

  it('handles floating-point values', () => {
    expect(mean([1.5, 2.5])).toBe(2)
  })
})

describe('stdDev', () => {
  it('returns 0 for an empty array', () => {
    expect(stdDev([])).toBe(0)
  })

  it('returns 0 for a single-element array', () => {
    expect(stdDev([99])).toBe(0)
  })

  it('returns 0 when all values are identical', () => {
    expect(stdDev([5, 5, 5, 5])).toBe(0)
  })

  it('computes population standard deviation correctly', () => {
    // For [2, 4, 4, 4, 5, 5, 7, 9], popSD = 2
    expect(stdDev([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2, 5)
  })

  it('is always non-negative', () => {
    expect(stdDev([10, 1, 100])).toBeGreaterThan(0)
  })
})

describe('median', () => {
  it('returns 0 for an empty array', () => {
    expect(median([])).toBe(0)
  })

  it('returns the single value for a one-element array', () => {
    expect(median([7])).toBe(7)
  })

  it('returns the middle value for an odd-length array', () => {
    expect(median([3, 1, 2])).toBe(2)
  })

  it('returns the average of the two middle values for an even-length array', () => {
    expect(median([1, 2, 3, 4])).toBe(2.5)
  })

  it('works correctly on an unsorted array', () => {
    expect(median([9, 1, 5, 3, 7])).toBe(5)
  })

  it('handles duplicate values', () => {
    expect(median([2, 2, 2, 2])).toBe(2)
  })
})

describe('mannWhitneyU', () => {
  it('returns u=0 and pValue=1 when either group is empty', () => {
    expect(mannWhitneyU([], [1, 2, 3])).toEqual({ u: 0, pValue: 1 })
    expect(mannWhitneyU([1, 2, 3], [])).toEqual({ u: 0, pValue: 1 })
  })

  it('returns a low p-value (< 0.05) when groups are clearly different', () => {
    // Group A: 1–5, Group B: 20–25 — very clearly separated
    const a = [1, 2, 3, 4, 5, 1, 2, 3, 4, 5, 1, 2]
    const b = [20, 21, 22, 23, 24, 25, 20, 21, 22, 23, 24, 25]
    const { pValue } = mannWhitneyU(a, b)

    expect(pValue).toBeLessThan(0.05)
  })

  it('returns a high p-value when groups are identical', () => {
    const same = [5, 5, 5, 5, 5, 5, 5, 5, 5, 5]
    const { pValue } = mannWhitneyU(same, same)

    // Identical distributions → no statistical difference
    expect(pValue).toBeGreaterThan(0.5)
  })

  it('returns the U statistic as a non-negative number', () => {
    const { u } = mannWhitneyU([1, 2, 3], [4, 5, 6])
    expect(u).toBeGreaterThanOrEqual(0)
  })
})

describe('cohensD', () => {
  it('returns 0 when either group has fewer than 2 elements', () => {
    expect(cohensD([], [1, 2, 3])).toBe(0)
    expect(cohensD([1], [1, 2, 3])).toBe(0)
    expect(cohensD([1, 2, 3], [])).toBe(0)
    expect(cohensD([1, 2, 3], [5])).toBe(0)
  })

  it('returns 0 when both groups have the same values (pooled SD = 0)', () => {
    expect(cohensD([5, 5, 5], [5, 5, 5])).toBe(0)
  })

  it('returns a positive value when group A has a higher mean', () => {
    // Groups need internal variance for pooledSD to be non-zero
    const a = [9, 10, 11, 10, 9, 11]
    const b = [1, 2, 1, 2, 1, 2]
    expect(cohensD(a, b)).toBeGreaterThan(0)
  })

  it('returns a negative value when group B has a higher mean', () => {
    const a = [1, 2, 1, 2, 1, 2]
    const b = [9, 10, 11, 10, 9, 11]
    expect(cohensD(a, b)).toBeLessThan(0)
  })

  it('computes a "large" effect size (d ≥ 0.8) for clearly separated groups', () => {
    // Groups 2 standard deviations apart
    const a = [8, 9, 10, 11, 12]
    const b = [1, 2, 3, 4, 5]
    const d = cohensD(a, b)

    expect(Math.abs(d)).toBeGreaterThan(0.8)
  })

  it('computes a near-zero effect size for nearly identical groups (same mean)', () => {
    // Both groups have the same mean (5) with similar spread — d should be 0
    const a = [5, 6, 4, 5, 6, 4, 5]
    const b = [5, 4, 6, 5, 4, 6, 5]
    const d = Math.abs(cohensD(a, b))

    expect(d).toBeLessThan(0.01)
  })
})
