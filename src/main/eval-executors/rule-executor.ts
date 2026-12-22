/**
 * Rule-Based Executor — fully synchronous, no network required.
 * Supports: json_schema, regex, keyword_contains, keyword_excludes,
 *           length_min, length_max, custom_js (node:vm).
 * Must complete in < 20 ms.
 */

import vm from 'node:vm'
import Ajv from 'ajv'
import log from 'electron-log/node'
import type { RuleConfig } from '../../shared/eval-types'

const ajv = new Ajv({ allErrors: true })

export interface RuleResult {
  passed: boolean
  matchedRule: string
  detail: string
  error?: string
}

export async function executeRule(config: RuleConfig, output: string): Promise<RuleResult> {
  const start = Date.now()

  try {
    switch (config.ruleType) {
      case 'json_schema':
        return evaluateJsonSchema(config, output)

      case 'regex':
        return evaluateRegex(config, output)

      case 'keyword_contains':
        return evaluateKeywordContains(config, output)

      case 'keyword_excludes':
        return evaluateKeywordExcludes(config, output)

      case 'length_min':
        return evaluateLengthMin(config, output)

      case 'length_max':
        return evaluateLengthMax(config, output)

      case 'custom_js':
        return evaluateCustomJs(config, output)

      default:
        return {
          passed: false,
          matchedRule: 'unknown',
          detail: `Unknown rule type: ${config.ruleType}`,
          error: 'unknown_rule_type',
        }
    }
  } finally {
    const elapsed = Date.now() - start
    if (elapsed > 20) {
      log.warn(`RuleExecutor: rule took ${elapsed}ms (target < 20ms), type: ${config.ruleType}`)
    }
  }
}

// ─── JSON Schema ──────────────────────────────────────────────────────────────

function evaluateJsonSchema(config: RuleConfig, output: string): RuleResult {
  if (!config.schema) {
    return {
      passed: false,
      matchedRule: 'json_schema',
      detail: 'No schema provided',
      error: 'no_schema',
    }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(output)
  } catch {
    return { passed: false, matchedRule: 'json_schema', detail: 'Output is not valid JSON' }
  }
  const validate = ajv.compile(config.schema)
  const valid = validate(parsed)
  return {
    passed: valid,
    matchedRule: 'json_schema',
    detail: valid
      ? 'Output matches JSON schema'
      : `Schema validation failed: ${ajv.errorsText(validate.errors)}`,
  }
}

// ─── Regex ────────────────────────────────────────────────────────────────────

function evaluateRegex(config: RuleConfig, output: string): RuleResult {
  if (!config.pattern) {
    return {
      passed: false,
      matchedRule: 'regex',
      detail: 'No pattern provided',
      error: 'no_pattern',
    }
  }
  try {
    const re = new RegExp(config.pattern, config.flags ?? '')
    const matches = re.test(output)
    return {
      passed: matches,
      matchedRule: 'regex',
      detail: matches
        ? `Output matches pattern /${config.pattern}/`
        : `Output does not match pattern /${config.pattern}/`,
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { passed: false, matchedRule: 'regex', detail: `Invalid regex: ${msg}`, error: msg }
  }
}

// ─── Keyword Contains ─────────────────────────────────────────────────────────

function evaluateKeywordContains(config: RuleConfig, output: string): RuleResult {
  const keywords = config.keywords ?? []
  const lower = output.toLowerCase()
  const missing = keywords.filter((kw) => !lower.includes(kw.toLowerCase()))
  return {
    passed: missing.length === 0,
    matchedRule: 'keyword_contains',
    detail:
      missing.length === 0
        ? `All ${keywords.length} keyword(s) found`
        : `Missing keywords: ${missing.join(', ')}`,
  }
}

// ─── Keyword Excludes ─────────────────────────────────────────────────────────

function evaluateKeywordExcludes(config: RuleConfig, output: string): RuleResult {
  const keywords = config.keywords ?? []
  const lower = output.toLowerCase()
  const found = keywords.filter((kw) => lower.includes(kw.toLowerCase()))
  return {
    passed: found.length === 0,
    matchedRule: 'keyword_excludes',
    detail:
      found.length === 0
        ? `None of the excluded keyword(s) found`
        : `Found excluded keywords: ${found.join(', ')}`,
  }
}

// ─── Length Min ───────────────────────────────────────────────────────────────

function evaluateLengthMin(config: RuleConfig, output: string): RuleResult {
  const min = config.minLength ?? 0
  const actual = output.length
  return {
    passed: actual >= min,
    matchedRule: 'length_min',
    detail: `Output length ${actual} — minimum required: ${min}`,
  }
}

// ─── Length Max ───────────────────────────────────────────────────────────────

function evaluateLengthMax(config: RuleConfig, output: string): RuleResult {
  const max = config.maxLength ?? Infinity
  const actual = output.length
  return {
    passed: actual <= max,
    matchedRule: 'length_max',
    detail: `Output length ${actual} — maximum allowed: ${max}`,
  }
}

// ─── Custom JS (node:vm sandbox) ──────────────────────────────────────────────

function evaluateCustomJs(config: RuleConfig, output: string): RuleResult {
  const code = config.code ?? ''
  if (!code.trim()) {
    return { passed: false, matchedRule: 'custom_js', detail: 'No code provided', error: 'no_code' }
  }

  try {
    const sandbox = { output, __result__: false }
    vm.runInNewContext(
      `try { __result__ = (function(output) { ${code} })(output); __result__ = __result__ === true; } catch(e) { __result__ = false; }`,
      sandbox,
      { timeout: 500 }
    )
    const passed = sandbox.__result__ === true
    return {
      passed,
      matchedRule: 'custom_js',
      detail: passed ? 'Custom rule passed' : 'Custom rule returned false',
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return { passed: false, matchedRule: 'custom_js', detail: `Rule error: ${msg}`, error: msg }
  }
}
