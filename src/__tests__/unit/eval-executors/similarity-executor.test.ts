/**
 * Unit tests for similarity-executor.ts
 *
 * Tests TF-cosine similarity scoring, threshold pass/fail logic,
 * edge cases (empty text, no reference), and score label categorisation.
 */

import { executeSimilarity } from '../../../main/eval-executors/similarity-executor'
import type { SimilarityConfig } from '../../../shared/eval-types'

describe('executeSimilarity', () => {
  // ─── Guard conditions ───────────────────────────────────────────────────

  describe('guard conditions', () => {
    it('fails with no_reference error when referenceAnswer is empty', () => {
      const config: SimilarityConfig = { referenceAnswer: '', passThreshold: 0.8 }
      const result = executeSimilarity(config, 'some candidate')

      expect(result.passed).toBe(false)
      expect(result.score).toBe(0)
      expect(result.error).toBe('no_reference')
    })

    it('fails with empty_candidate error when candidate text is empty', () => {
      const config: SimilarityConfig = { referenceAnswer: 'some reference', passThreshold: 0.8 }
      const result = executeSimilarity(config, '')

      expect(result.passed).toBe(false)
      expect(result.score).toBe(0)
      expect(result.error).toBe('empty_candidate')
    })

    it('fails with empty_candidate error when candidate is whitespace only', () => {
      const config: SimilarityConfig = { referenceAnswer: 'reference text', passThreshold: 0.8 }
      const result = executeSimilarity(config, '   ')

      expect(result.passed).toBe(false)
      expect(result.error).toBe('empty_candidate')
    })
  })

  // ─── Identical text ──────────────────────────────────────────────────────

  describe('identical texts', () => {
    it('returns a score of 1.0 when reference and candidate are identical', () => {
      const text = 'The quick brown fox jumps over the lazy dog'
      const config: SimilarityConfig = { referenceAnswer: text, passThreshold: 0.8 }

      const result = executeSimilarity(config, text)

      expect(result.score).toBe(1.0)
      expect(result.passed).toBe(true)
    })

    it('is case-insensitive (same words, different case should score high)', () => {
      const config: SimilarityConfig = {
        referenceAnswer: 'machine learning model',
        passThreshold: 0.9,
      }

      const result = executeSimilarity(config, 'MACHINE LEARNING MODEL')

      expect(result.score).toBeCloseTo(1.0, 1)
      expect(result.passed).toBe(true)
    })
  })

  // ─── Threshold boundary ──────────────────────────────────────────────────

  describe('threshold boundary', () => {
    it('passes when score is exactly at the threshold', () => {
      // Use identical text to ensure score = 1.0, set threshold = 1.0
      const text = 'neural network training data'
      const config: SimilarityConfig = { referenceAnswer: text, passThreshold: 1.0 }

      const result = executeSimilarity(config, text)

      expect(result.passed).toBe(true)
    })

    it('fails when score is below the threshold', () => {
      const config: SimilarityConfig = {
        referenceAnswer: 'machine learning neural network deep learning',
        passThreshold: 0.99, // very high threshold
      }
      // Slightly different text will score < 0.99
      const result = executeSimilarity(config, 'machine learning linear regression')

      expect(result.passed).toBe(false)
    })
  })

  // ─── Completely different texts ──────────────────────────────────────────

  describe('unrelated texts', () => {
    it('returns a low score for completely unrelated content', () => {
      const config: SimilarityConfig = {
        referenceAnswer: 'quantum physics particle accelerator',
        passThreshold: 0.5,
      }
      // Completely different domain
      const result = executeSimilarity(config, 'chocolate cake recipe baking')

      expect(result.score).toBeLessThan(0.3)
      expect(result.passed).toBe(false)
    })
  })

  // ─── Partial overlap ─────────────────────────────────────────────────────

  describe('partial overlap', () => {
    it('returns a score between 0 and 1 for partially overlapping text', () => {
      const config: SimilarityConfig = {
        referenceAnswer: 'the agent uses reasoning to answer questions',
        passThreshold: 0.3,
      }
      const result = executeSimilarity(config, 'the agent answers questions')

      expect(result.score).toBeGreaterThan(0)
      expect(result.score).toBeLessThan(1)
    })
  })

  // ─── Output shape ────────────────────────────────────────────────────────

  describe('output shape', () => {
    it('always returns a numeric score between 0 and 1', () => {
      const configs: [string, string][] = [
        ['hello world', 'hello world'],
        ['abc', 'xyz'],
        ['long detailed answer about AI reasoning', 'brief reply'],
      ]

      for (const [ref, candidate] of configs) {
        const config: SimilarityConfig = { referenceAnswer: ref, passThreshold: 0.8 }
        const result = executeSimilarity(config, candidate)

        expect(result.score).toBeGreaterThanOrEqual(0)
        expect(result.score).toBeLessThanOrEqual(1)
      }
    })

    it('includes a non-empty detail string in the result', () => {
      const config: SimilarityConfig = {
        referenceAnswer: 'reference answer',
        passThreshold: 0.8,
      }
      const result = executeSimilarity(config, 'candidate answer')

      expect(result.detail).toBeTruthy()
    })
  })
})
