/**
 * Unit tests for shared/token-estimator.ts
 */

import { estimateTokens, estimateMessagesTokens } from '../../../shared/token-estimator'

describe('estimateTokens', () => {
  it('returns 0 for empty string', () => {
    expect(estimateTokens('')).toBe(0)
  })

  it('returns 0 for undefined-ish input', () => {
    expect(estimateTokens(null as unknown as string)).toBe(0)
    expect(estimateTokens(undefined as unknown as string)).toBe(0)
  })

  it('estimates short English text (< 100 chars)', () => {
    const text = 'Hello world' // 11 chars
    const tokens = estimateTokens(text)
    expect(tokens).toBeGreaterThan(0)
    expect(tokens).toBeLessThanOrEqual(10) // ~11/3.2 ≈ 4
  })

  it('uses fast path for short texts without CJK detection', () => {
    const text = 'a'.repeat(50) // 50 chars
    const tokens = estimateTokens(text)
    expect(tokens).toBe(Math.ceil(50 / 3.2)) // 16
  })

  it('estimates longer English text reasonably', () => {
    const text = 'The quick brown fox jumps over the lazy dog. '.repeat(50) // ~2250 chars
    const tokens = estimateTokens(text)
    // ~2250 / 3.2 ≈ 703 tokens
    expect(tokens).toBeGreaterThan(500)
    expect(tokens).toBeLessThan(1000)
  })

  it('estimates CJK text with higher token density', () => {
    // Pure CJK text should use ~2.5 chars per token
    const cjkText = '这是一个测试文本用于检验中文分词的效果如何'.repeat(10) // ~200 chars
    const tokens = estimateTokens(cjkText)
    // Should be higher than if treated as English
    const englishEstimate = Math.ceil(cjkText.length / 3.2)
    expect(tokens).toBeGreaterThan(englishEstimate)
  })

  it('handles mixed English and CJK text', () => {
    const mixedText = 'Hello world 你好世界 '.repeat(20) // ~280 chars
    const tokens = estimateTokens(mixedText)
    expect(tokens).toBeGreaterThan(0)
    // Should be somewhere between pure English and pure CJK estimates
    const pureEnglish = Math.ceil(mixedText.length / 3.2)
    expect(tokens).toBeGreaterThanOrEqual(pureEnglish)
  })

  it('samples only first 2000 chars for CJK ratio', () => {
    // Create text where first 2000 chars are English but rest is CJK
    const english = 'a'.repeat(2500)
    const cjk = '中'.repeat(500)
    const text = english + cjk
    const tokens = estimateTokens(text)
    // Should use ~3.2 chars per token since the sample is all English
    const expected = Math.ceil(text.length / 3.2)
    expect(tokens).toBe(expected)
  })

  it('always returns at least 1 for non-empty text', () => {
    expect(estimateTokens('a')).toBeGreaterThanOrEqual(1)
  })
})

describe('estimateMessagesTokens', () => {
  it('returns 2 for empty messages array (assistant priming)', () => {
    expect(estimateMessagesTokens([])).toBe(2)
  })

  it('adds 4 tokens overhead per message', () => {
    const singleMsg = estimateMessagesTokens([{ role: 'user', content: '' }])
    const twoMsgs = estimateMessagesTokens([
      { role: 'user', content: '' },
      { role: 'assistant', content: '' },
    ])
    // Each empty message should add exactly 4 tokens overhead
    expect(twoMsgs - singleMsg).toBe(4)
  })

  it('includes content tokens plus overhead', () => {
    const content = 'Hello world' // ~4 tokens
    const result = estimateMessagesTokens([{ role: 'user', content }])
    const contentTokens = estimateTokens(content)
    expect(result).toBe(contentTokens + 4 + 2) // content + overhead + priming
  })

  it('sums across multiple messages', () => {
    const messages = [
      { role: 'system', content: 'You are helpful.' },
      { role: 'user', content: 'Tell me about AI.' },
      { role: 'assistant', content: 'AI is a field of computer science.' },
    ]
    const result = estimateMessagesTokens(messages)
    // 3 messages × 4 overhead + content tokens + 2 priming
    expect(result).toBeGreaterThan(12 + 2) // At least 3*4 + 2
  })
})
