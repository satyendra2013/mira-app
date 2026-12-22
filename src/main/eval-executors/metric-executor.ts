/**
 * Metric Threshold Executor — synchronous, no network required.
 * Checks latency_ms, input_tokens, output_tokens, tool_call_count against thresholds.
 */

import type { MetricConfig } from '../../shared/eval-types'

export interface MetricInput {
  latencyMs: number
  inputTokens: number
  outputTokens: number
  toolCallCount: number
}

export interface MetricResult {
  passed: boolean
  detail: string
}

/** Map snake_case MetricField names to the camelCase keys on MetricInput. */
const FIELD_TO_INPUT_KEY: Record<string, keyof MetricInput> = {
  latency_ms: 'latencyMs',
  input_tokens: 'inputTokens',
  output_tokens: 'outputTokens',
  tool_call_count: 'toolCallCount',
}

export function executeMetric(config: MetricConfig, metrics: MetricInput): MetricResult {
  const inputKey = FIELD_TO_INPUT_KEY[config.field]
  const actual = inputKey === undefined ? 0 : metrics[inputKey]
  const threshold = config.threshold

  let passed = false
  switch (config.operator) {
    case 'lt':
      passed = actual < threshold
      break
    case 'lte':
      passed = actual <= threshold
      break
    case 'gt':
      passed = actual > threshold
      break
    case 'gte':
      passed = actual >= threshold
      break
    case 'eq':
      passed = actual === threshold
      break
    default:
      break
  }

  const opSymbol: Record<string, string> = { lt: '<', lte: '≤', gt: '>', gte: '≥', eq: '=' }
  const symbol = opSymbol[config.operator] ?? config.operator

  return {
    passed,
    detail: `${config.field} ${actual} ${passed ? '✓' : '✗'} (expected ${symbol} ${threshold})`,
  }
}
