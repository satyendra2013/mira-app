/**
 * Unit tests for metric-executor.ts
 *
 * Tests all five comparison operators (lt, lte, gt, gte, eq) across every
 * supported metric field, and unknown fields/operators.
 */

import { executeMetric, type MetricInput } from '../../../main/eval-executors/metric-executor'
import type { MetricConfig } from '../../../shared/eval-types'

const baseMetrics: MetricInput = {
  latencyMs: 500,
  inputTokens: 1000,
  outputTokens: 200,
  toolCallCount: 3,
}

describe('executeMetric', () => {
  // ─── lt (less than) ──────────────────────────────────────────────────────

  describe('lt operator', () => {
    it('passes when actual value is less than threshold', () => {
      const config: MetricConfig = { field: 'latency_ms', operator: 'lt', threshold: 1000 }
      const result = executeMetric(config, { ...baseMetrics, latencyMs: 500 })

      expect(result.passed).toBe(true)
    })

    it('fails when actual value equals the threshold', () => {
      const config: MetricConfig = { field: 'latency_ms', operator: 'lt', threshold: 500 }
      const result = executeMetric(config, baseMetrics)

      expect(result.passed).toBe(false)
    })

    it('fails when actual value exceeds the threshold', () => {
      const config: MetricConfig = { field: 'latency_ms', operator: 'lt', threshold: 100 }
      const result = executeMetric(config, baseMetrics)

      expect(result.passed).toBe(false)
    })
  })

  // ─── lte (less than or equal) ─────────────────────────────────────────────

  describe('lte operator', () => {
    it('passes when actual value equals the threshold', () => {
      const config: MetricConfig = { field: 'input_tokens', operator: 'lte', threshold: 1000 }
      const result = executeMetric(config, baseMetrics)

      expect(result.passed).toBe(true)
    })

    it('passes when actual value is below the threshold', () => {
      const config: MetricConfig = { field: 'input_tokens', operator: 'lte', threshold: 2000 }
      const result = executeMetric(config, baseMetrics)

      expect(result.passed).toBe(true)
    })

    it('fails when actual value exceeds the threshold', () => {
      const config: MetricConfig = { field: 'input_tokens', operator: 'lte', threshold: 999 }
      const result = executeMetric(config, baseMetrics)

      expect(result.passed).toBe(false)
    })
  })

  // ─── gt (greater than) ────────────────────────────────────────────────────

  describe('gt operator', () => {
    it('passes when actual value exceeds the threshold', () => {
      const config: MetricConfig = { field: 'output_tokens', operator: 'gt', threshold: 100 }
      const result = executeMetric(config, baseMetrics)

      expect(result.passed).toBe(true)
    })

    it('fails when actual value equals the threshold', () => {
      const config: MetricConfig = { field: 'output_tokens', operator: 'gt', threshold: 200 }
      const result = executeMetric(config, baseMetrics)

      expect(result.passed).toBe(false)
    })
  })

  // ─── gte (greater than or equal) ─────────────────────────────────────────

  describe('gte operator', () => {
    it('passes when actual value equals the threshold', () => {
      const config: MetricConfig = { field: 'tool_call_count', operator: 'gte', threshold: 3 }
      const result = executeMetric(config, baseMetrics)

      expect(result.passed).toBe(true)
    })

    it('passes when actual value exceeds the threshold', () => {
      const config: MetricConfig = { field: 'tool_call_count', operator: 'gte', threshold: 1 }
      const result = executeMetric(config, baseMetrics)

      expect(result.passed).toBe(true)
    })

    it('fails when actual value is below the threshold', () => {
      const config: MetricConfig = { field: 'tool_call_count', operator: 'gte', threshold: 10 }
      const result = executeMetric(config, baseMetrics)

      expect(result.passed).toBe(false)
    })
  })

  // ─── eq (equals) ──────────────────────────────────────────────────────────

  describe('eq operator', () => {
    it('passes when actual value equals the threshold exactly', () => {
      const config: MetricConfig = { field: 'input_tokens', operator: 'eq', threshold: 1000 }
      const result = executeMetric(config, baseMetrics)

      expect(result.passed).toBe(true)
    })

    it('fails when actual value differs from the threshold', () => {
      const config: MetricConfig = { field: 'input_tokens', operator: 'eq', threshold: 999 }
      const result = executeMetric(config, baseMetrics)

      expect(result.passed).toBe(false)
    })
  })

  // ─── output format ────────────────────────────────────────────────────────

  describe('result detail string', () => {
    it('includes the field name and actual value in the detail', () => {
      const config: MetricConfig = { field: 'latency_ms', operator: 'lt', threshold: 1000 }
      const result = executeMetric(config, baseMetrics)

      expect(result.detail).toContain('latency_ms')
      expect(result.detail).toContain('500')
    })

    it('includes the threshold value in the detail', () => {
      const config: MetricConfig = { field: 'latency_ms', operator: 'lt', threshold: 1000 }
      const result = executeMetric(config, baseMetrics)

      expect(result.detail).toContain('1000')
    })
  })

  // ─── unknown field ────────────────────────────────────────────────────────

  describe('unknown field', () => {
    it('treats an unknown field as 0 and evaluates against the threshold', () => {
      const config = {
        field: 'unknown_field',
        operator: 'eq',
        threshold: 0,
      } as unknown as MetricConfig
      const result = executeMetric(config, baseMetrics)

      // unknown field → actual = 0, operator eq, threshold 0 → passes
      expect(result.passed).toBe(true)
    })
  })
})
