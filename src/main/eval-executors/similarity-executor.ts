/**
 * Similarity Executor — term-frequency cosine similarity.
 *
 * For inline test runs: bag-of-words TF cosine similarity (no external calls, no API needed).
 * This gives a reliable approximation for testing purposes. Production runs with real embeddings
 * from AWS Bedrock Titan would produce higher-quality scores, but TF cosine similarity is
 * sufficient to validate that the referenceAnswer and passThreshold are configured correctly.
 *
 * Score range: 0.0 (completely different) – 1.0 (identical text).
 */

import type { SimilarityConfig } from '../../shared/eval-types'

export interface SimilarityResult {
  passed: boolean
  score: number // 0.0–1.0 cosine similarity
  detail: string
  error?: string
}

// ─── Tokenisation ─────────────────────────────────────────────────────────────

/** Basic stopwords to ignore for better content-word matching */
const STOPWORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'but',
  'in',
  'on',
  'at',
  'to',
  'for',
  'of',
  'with',
  'by',
  'from',
  'up',
  'about',
  'into',
  'as',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'have',
  'has',
  'had',
  'do',
  'does',
  'did',
  'will',
  'would',
  'could',
  'should',
  'may',
  'might',
  'can',
  'shall',
  'i',
  'you',
  'he',
  'she',
  'it',
  'we',
  'they',
  'this',
  'that',
  'these',
  'those',
  'my',
  'your',
  'his',
  'her',
  'its',
  'our',
  'their',
])

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replaceAll(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t))
}

// ─── TF vector ────────────────────────────────────────────────────────────────

function buildTfVector(tokens: string[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const t of tokens) counts.set(t, (counts.get(t) ?? 0) + 1)
  const total = tokens.length || 1
  const tf = new Map<string, number>()
  for (const [t, c] of counts) tf.set(t, c / total)
  return tf
}

// ─── Cosine similarity ────────────────────────────────────────────────────────

function cosineSimilarity(a: Map<string, number>, b: Map<string, number>): number {
  let dot = 0
  let magA = 0
  let magB = 0
  for (const [t, va] of a) {
    dot += va * (b.get(t) ?? 0)
    magA += va * va
  }
  for (const vb of b.values()) magB += vb * vb
  const denom = Math.sqrt(magA) * Math.sqrt(magB)
  return denom === 0 ? 0 : Math.min(1, dot / denom)
}

function scoreLabel(score: number): string {
  if (score >= 0.95) return 'Near-duplicate'
  if (score >= 0.85) return 'Very similar'
  if (score >= 0.7) return 'Semantically close'
  if (score >= 0.5) return 'Related topic'
  return 'Unrelated'
}

// ─── Public executor ─────────────────────────────────────────────────────────

export function executeSimilarity(
  config: SimilarityConfig,
  candidateText: string
): SimilarityResult {
  const ref = config.referenceAnswer?.trim() ?? ''
  const candidate = candidateText?.trim() ?? ''
  const threshold = config.passThreshold ?? 0.8

  if (!ref) {
    return {
      passed: false,
      score: 0,
      detail: 'No reference answer configured',
      error: 'no_reference',
    }
  }

  if (!candidate) {
    return {
      passed: false,
      score: 0,
      detail: 'Empty candidate response',
      error: 'empty_candidate',
    }
  }

  const refVec = buildTfVector(tokenize(ref))
  const candidateVec = buildTfVector(tokenize(candidate))
  const score = cosineSimilarity(refVec, candidateVec)
  const passed = score >= threshold

  const label = scoreLabel(score)

  return {
    passed,
    score,
    detail: `TF cosine: ${(score * 100).toFixed(1)}% — ${label} (threshold: ${(threshold * 100).toFixed(0)}%)`,
  }
}
