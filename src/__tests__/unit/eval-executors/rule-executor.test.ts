/**
 * Unit tests for rule-executor.ts
 *
 * Tests all supported rule types: json_schema, regex, keyword_contains,
 * keyword_excludes, length_min, length_max, and custom_js.
 * All tests are synchronous/fast — no network, no filesystem.
 */

import { executeRule } from '../../../main/eval-executors/rule-executor'
import type { RuleConfig } from '../../../shared/eval-types'

// electron-log is required transitively — stub at the module level
jest.mock('electron-log/node', () => ({
  warn: jest.fn(),
  error: jest.fn(),
  info: jest.fn(),
}))

describe('executeRule', () => {
  // ─── json_schema ───────────────────────────────────────────────────────────

  describe('json_schema rule', () => {
    const schema = {
      type: 'object',
      properties: { name: { type: 'string' }, age: { type: 'number' } },
      required: ['name'],
    }

    it('passes when output is valid JSON matching the schema', async () => {
      const config: RuleConfig = { ruleType: 'json_schema', schema }
      const result = await executeRule(config, JSON.stringify({ name: 'Alice', age: 30 }))

      expect(result.passed).toBe(true)
      expect(result.matchedRule).toBe('json_schema')
    })

    it('fails when output JSON is missing a required property', async () => {
      const config: RuleConfig = { ruleType: 'json_schema', schema }
      const result = await executeRule(config, JSON.stringify({ age: 30 }))

      expect(result.passed).toBe(false)
      expect(result.detail).toMatch(/required/i)
    })

    it('fails when output is not valid JSON', async () => {
      const config: RuleConfig = { ruleType: 'json_schema', schema }
      const result = await executeRule(config, 'not json at all')

      expect(result.passed).toBe(false)
      expect(result.detail).toMatch(/not valid JSON/i)
    })

    it('fails with no_schema error when schema is omitted', async () => {
      const config: RuleConfig = { ruleType: 'json_schema' }
      const result = await executeRule(config, '{}')

      expect(result.passed).toBe(false)
      expect(result.error).toBe('no_schema')
    })
  })

  // ─── regex ─────────────────────────────────────────────────────────────────

  describe('regex rule', () => {
    it('passes when output matches the pattern', async () => {
      const config: RuleConfig = { ruleType: 'regex', pattern: '\\d{4}-\\d{2}-\\d{2}' }
      const result = await executeRule(config, 'Date: 2024-01-15')

      expect(result.passed).toBe(true)
    })

    it('fails when output does not match the pattern', async () => {
      const config: RuleConfig = { ruleType: 'regex', pattern: '\\d{4}-\\d{2}-\\d{2}' }
      const result = await executeRule(config, 'No date here')

      expect(result.passed).toBe(false)
    })

    it('passes with case-insensitive flag', async () => {
      const config: RuleConfig = { ruleType: 'regex', pattern: 'hello', flags: 'i' }
      const result = await executeRule(config, 'HELLO WORLD')

      expect(result.passed).toBe(true)
    })

    it('fails with an error when pattern is missing', async () => {
      const config: RuleConfig = { ruleType: 'regex' }
      const result = await executeRule(config, 'anything')

      expect(result.passed).toBe(false)
      expect(result.error).toBe('no_pattern')
    })

    it('fails gracefully when the pattern is an invalid regex', async () => {
      const config: RuleConfig = { ruleType: 'regex', pattern: '[invalid(' }
      const result = await executeRule(config, 'text')

      expect(result.passed).toBe(false)
      expect(result.error).toBeTruthy()
    })
  })

  // ─── keyword_contains ──────────────────────────────────────────────────────

  describe('keyword_contains rule', () => {
    it('passes when all required keywords are present (case-insensitive)', async () => {
      const config: RuleConfig = { ruleType: 'keyword_contains', keywords: ['hello', 'world'] }
      const result = await executeRule(config, 'Hello World from MIRA')

      expect(result.passed).toBe(true)
    })

    it('fails when one or more keywords are missing', async () => {
      const config: RuleConfig = { ruleType: 'keyword_contains', keywords: ['hello', 'missing'] }
      const result = await executeRule(config, 'Hello World from MIRA')

      expect(result.passed).toBe(false)
      expect(result.detail).toContain('missing')
    })

    it('passes when keywords array is empty', async () => {
      const config: RuleConfig = { ruleType: 'keyword_contains', keywords: [] }
      const result = await executeRule(config, 'anything')

      expect(result.passed).toBe(true)
    })

    it('passes when keywords is undefined (defaults to empty)', async () => {
      const config: RuleConfig = { ruleType: 'keyword_contains' }
      const result = await executeRule(config, 'test')

      expect(result.passed).toBe(true)
    })
  })

  // ─── keyword_excludes ─────────────────────────────────────────────────────

  describe('keyword_excludes rule', () => {
    it('passes when none of the excluded keywords are present', async () => {
      const config: RuleConfig = { ruleType: 'keyword_excludes', keywords: ['error', 'fail'] }
      const result = await executeRule(config, 'Success! Everything worked.')

      expect(result.passed).toBe(true)
    })

    it('fails when an excluded keyword is found', async () => {
      const config: RuleConfig = { ruleType: 'keyword_excludes', keywords: ['error', 'fail'] }
      const result = await executeRule(config, 'An error occurred')

      expect(result.passed).toBe(false)
      expect(result.detail).toContain('error')
    })

    it('does case-insensitive matching for excluded keywords', async () => {
      const config: RuleConfig = { ruleType: 'keyword_excludes', keywords: ['ERROR'] }
      const result = await executeRule(config, 'An error occurred')

      expect(result.passed).toBe(false)
    })
  })

  // ─── length_min ────────────────────────────────────────────────────────────

  describe('length_min rule', () => {
    it('passes when output length meets the minimum', async () => {
      const config: RuleConfig = { ruleType: 'length_min', minLength: 10 }
      const result = await executeRule(config, 'This is long enough')

      expect(result.passed).toBe(true)
    })

    it('fails when output is shorter than the minimum', async () => {
      const config: RuleConfig = { ruleType: 'length_min', minLength: 100 }
      const result = await executeRule(config, 'Short')

      expect(result.passed).toBe(false)
    })

    it('passes when output length equals the minimum exactly', async () => {
      const config: RuleConfig = { ruleType: 'length_min', minLength: 5 }
      const result = await executeRule(config, 'hello')

      expect(result.passed).toBe(true)
    })
  })

  // ─── length_max ────────────────────────────────────────────────────────────

  describe('length_max rule', () => {
    it('passes when output length is within the maximum', async () => {
      const config: RuleConfig = { ruleType: 'length_max', maxLength: 100 }
      const result = await executeRule(config, 'Short')

      expect(result.passed).toBe(true)
    })

    it('fails when output exceeds the maximum length', async () => {
      const config: RuleConfig = { ruleType: 'length_max', maxLength: 3 }
      const result = await executeRule(config, 'Too long')

      expect(result.passed).toBe(false)
    })

    it('passes when output length equals the maximum exactly', async () => {
      const config: RuleConfig = { ruleType: 'length_max', maxLength: 5 }
      const result = await executeRule(config, 'hello')

      expect(result.passed).toBe(true)
    })
  })

  // ─── custom_js ─────────────────────────────────────────────────────────────

  describe('custom_js rule', () => {
    it('passes when the custom function returns true', async () => {
      const config: RuleConfig = {
        ruleType: 'custom_js',
        code: 'return output.includes("success");',
      }
      const result = await executeRule(config, 'This is a success')

      expect(result.passed).toBe(true)
    })

    it('fails when the custom function returns false', async () => {
      const config: RuleConfig = {
        ruleType: 'custom_js',
        code: 'return output.includes("success");',
      }
      const result = await executeRule(config, 'This is a failure')

      expect(result.passed).toBe(false)
    })

    it('fails gracefully when no code is provided', async () => {
      const config: RuleConfig = { ruleType: 'custom_js' }
      const result = await executeRule(config, 'anything')

      expect(result.passed).toBe(false)
      expect(result.error).toBe('no_code')
    })

    it('fails gracefully when the custom function throws an error', async () => {
      const config: RuleConfig = {
        ruleType: 'custom_js',
        code: 'throw new Error("intentional error");',
      }
      const result = await executeRule(config, 'anything')

      expect(result.passed).toBe(false)
    })

    it('does not treat a truthy non-boolean return as passing', async () => {
      const config: RuleConfig = {
        ruleType: 'custom_js',
        code: 'return "non-empty string";',
      }
      const result = await executeRule(config, 'anything')

      // Only `=== true` counts
      expect(result.passed).toBe(false)
    })
  })

  // ─── unknown rule type ──────────────────────────────────────────────────────

  describe('unknown rule type', () => {
    it('returns a failure result for an unsupported rule type', async () => {
      // Bypass TypeScript typing to simulate an unknown ruleType at runtime
      const config = { ruleType: 'unsupported_type' } as unknown as RuleConfig
      const result = await executeRule(config, 'test')

      expect(result.passed).toBe(false)
      expect(result.error).toBe('unknown_rule_type')
    })
  })

  // ─── custom_js error path ───────────────────────────────────────────────────

  describe('custom_js error handling', () => {
    it('returns passed:false with error detail when JS code throws', async () => {
      const config: RuleConfig = {
        ruleType: 'custom_js',
        // Syntax error causes vm.runInNewContext to throw before execution
        code: '((',
      }
      const result = await executeRule(config, 'anything')

      expect(result.passed).toBe(false)
      expect(result.matchedRule).toBe('custom_js')
      expect(result.detail).toMatch(/Rule error:/)
      expect(result.error).toBeDefined()
    })
  })

  // ─── slow rule timing warning ──────────────────────────────────────────────

  describe('slow rule timing', () => {
    it('logs a warning when rule execution takes more than 20ms', async () => {
      const log = require('electron-log/node')
      const dateSpy = jest
        .spyOn(Date, 'now')
        .mockReturnValueOnce(0) // start
        .mockReturnValueOnce(25) // elapsed = 25ms > 20ms

      const config: RuleConfig = { ruleType: 'keyword_contains', keywords: ['hello'] }
      await executeRule(config, 'hello world')

      expect(log.warn).toHaveBeenCalledWith(expect.stringContaining('rule took 25ms'))
      dateSpy.mockRestore()
    })
  })
})
