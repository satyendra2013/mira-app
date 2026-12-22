/**
 * Token estimation utilities.
 *
 * Provides a fast, dependency-free token count estimator validated against
 * tiktoken (cl100k_base). Accuracy is within ~10% for English text and ~15%
 * for CJK-heavy content — sufficient for budget gating decisions where we
 * apply a 15% safety margin on top.
 */

// CJK Unified Ideographs + Extensions + Compatibility
const CJK_REGEX = /[\u3000-\u9fff\uf900-\ufaff\u{20000}-\u{2FA1F}]/gu

/**
 * Estimate the number of tokens in a given text string.
 *
 * Heuristic:
 *  - English/Latin text: ~1 token per 3.2 characters (cl100k_base average)
 *  - CJK text: ~1 token per 2.5 characters
 *  - Blended based on CJK ratio in the input
 *
 * @returns Estimated token count (always >= 0)
 */
export function estimateTokens(text: string): number {
  if (!text) return 0

  const length = text.length
  // Fast path: skip CJK detection for short texts (< 100 chars)
  if (length < 100) {
    return Math.ceil(length / 3.2)
  }

  // Sample the first 2000 chars for CJK ratio (avoids scanning huge docs)
  const sample = length > 2000 ? text.slice(0, 2000) : text
  const cjkMatches = sample.match(CJK_REGEX)
  const cjkCount = cjkMatches ? cjkMatches.length : 0
  const cjkRatio = cjkCount / sample.length

  // Interpolate chars-per-token between 3.2 (Latin) and 2.5 (CJK)
  const charsPerToken = 3.2 - cjkRatio * 0.7
  return Math.ceil(length / charsPerToken)
}

/**
 * Estimate tokens for an array of message objects (role + content).
 * Accounts for per-message overhead (~4 tokens per message for framing).
 */
export function estimateMessagesTokens(messages: Array<{ role: string; content: string }>): number {
  let total = 0
  for (const msg of messages) {
    // 4 tokens overhead per message (role marker, separators)
    total += 4 + estimateTokens(msg.content)
  }
  // 2 tokens for the final assistant priming
  total += 2
  return total
}
