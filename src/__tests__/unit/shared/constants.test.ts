/**
 * Unit tests for shared/constants.ts
 *
 * Validates that the shared constants conform to the expected shapes,
 * types, and invariants relied upon by the rest of the app.
 */

import {
  APP_NAME,
  RLM_PROVIDERS,
  RLM_DEFAULT_PROVIDER,
  RLM_PROVIDER_MODELS,
  RLM_DEFAULT_TEMPERATURE,
  RLM_DEFAULT_MAX_TOKENS,
  RLM_DEFAULT_MAX_ITERATIONS,
  RLM_RESTART_BACKOFF_MS,
  RLM_MAX_RESTARTS,
  RLM_STARTUP_TIMEOUT_MS,
  RLM_SHUTDOWN_TIMEOUT_MS,
  NAE_PROVIDERS,
  NAE_DEFAULT_PROVIDER,
  NAE_RESTART_BACKOFF_MS,
  NAE_MAX_RESTARTS,
  SUPPORTED_MIME_TYPES,
  SUPPORTED_EXTENSIONS,
  IPC,
} from '../../../shared/constants'

describe('Application constants', () => {
  describe('APP_NAME', () => {
    it('is the string "MIRA"', () => {
      expect(APP_NAME).toBe('MIRA')
    })
  })

  describe('RLM_PROVIDERS', () => {
    it('is a non-empty array', () => {
      expect(RLM_PROVIDERS.length).toBeGreaterThan(0)
    })

    it('includes the default provider', () => {
      expect(RLM_PROVIDERS).toContain(RLM_DEFAULT_PROVIDER)
    })
  })

  describe('RLM_PROVIDER_MODELS', () => {
    it('has a model list for every declared provider', () => {
      for (const provider of RLM_PROVIDERS) {
        expect(RLM_PROVIDER_MODELS).toHaveProperty(provider)
        expect(RLM_PROVIDER_MODELS[provider].length).toBeGreaterThan(0)
      }
    })

    it('each model entry has a non-empty id and label', () => {
      for (const models of Object.values(RLM_PROVIDER_MODELS)) {
        for (const m of models) {
          expect(typeof m.id).toBe('string')
          expect(m.id.length).toBeGreaterThan(0)
          expect(typeof m.label).toBe('string')
          expect(m.label.length).toBeGreaterThan(0)
        }
      }
    })
  })

  describe('RLM numeric defaults', () => {
    it('temperature is between 0 and 1 (inclusive)', () => {
      expect(RLM_DEFAULT_TEMPERATURE).toBeGreaterThanOrEqual(0)
      expect(RLM_DEFAULT_TEMPERATURE).toBeLessThanOrEqual(1)
    })

    it('max tokens is a positive integer', () => {
      expect(Number.isInteger(RLM_DEFAULT_MAX_TOKENS)).toBe(true)
      expect(RLM_DEFAULT_MAX_TOKENS).toBeGreaterThan(0)
    })

    it('max iterations is a positive integer', () => {
      expect(Number.isInteger(RLM_DEFAULT_MAX_ITERATIONS)).toBe(true)
      expect(RLM_DEFAULT_MAX_ITERATIONS).toBeGreaterThan(0)
    })
  })

  describe('RLM restart / timeout constants', () => {
    it('backoff array has at least as many entries as max restarts', () => {
      expect(RLM_RESTART_BACKOFF_MS.length).toBeGreaterThanOrEqual(RLM_MAX_RESTARTS)
    })

    it('backoff values are monotonically increasing', () => {
      for (let i = 1; i < RLM_RESTART_BACKOFF_MS.length; i++) {
        expect(RLM_RESTART_BACKOFF_MS[i]).toBeGreaterThan(RLM_RESTART_BACKOFF_MS[i - 1])
      }
    })

    it('startup timeout is greater than shutdown timeout', () => {
      expect(RLM_STARTUP_TIMEOUT_MS).toBeGreaterThan(RLM_SHUTDOWN_TIMEOUT_MS)
    })
  })

  describe('NAE_PROVIDERS', () => {
    it('includes the default NAE provider', () => {
      expect(NAE_PROVIDERS).toContain(NAE_DEFAULT_PROVIDER)
    })

    it('backoff array has at least as many entries as max restarts', () => {
      expect(NAE_RESTART_BACKOFF_MS.length).toBeGreaterThanOrEqual(NAE_MAX_RESTARTS)
    })
  })

  describe('SUPPORTED_MIME_TYPES', () => {
    it('is a non-empty array of strings', () => {
      expect(SUPPORTED_MIME_TYPES.length).toBeGreaterThan(0)
      expect(SUPPORTED_MIME_TYPES.every((m) => typeof m === 'string')).toBe(true)
    })

    it('includes application/pdf', () => {
      expect(SUPPORTED_MIME_TYPES).toContain('application/pdf')
    })
  })

  describe('SUPPORTED_EXTENSIONS', () => {
    it('every extension starts with a dot', () => {
      expect(SUPPORTED_EXTENSIONS.every((e) => e.startsWith('.'))).toBe(true)
    })

    it('includes .pdf', () => {
      expect(SUPPORTED_EXTENSIONS).toContain('.pdf')
    })
  })

  describe('IPC channel names', () => {
    it('all IPC channel values are non-empty strings', () => {
      for (const [key, value] of Object.entries(IPC)) {
        expect(typeof value).toBe('string')
        expect((value as string).length).toBeGreaterThan(0)
        // Channel names should not contain spaces
        expect(value as string).not.toMatch(/\s/)
        void key
      }
    })
  })
})
