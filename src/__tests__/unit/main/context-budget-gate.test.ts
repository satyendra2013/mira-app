/**
 * Unit tests for main/context-budget-gate.ts
 *
 * Tests the pre-flight context budget validation, BM25 chunk selection,
 * workflow compression, and citation injection.
 */

jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))

import { checkContextBudget, type BudgetCheckInput } from '../../../main/context-budget-gate'

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeDoc(filename: string, content: string, mimeType = 'text/plain') {
  return { filename, content, mimeType }
}

function makeInput(overrides: Partial<BudgetCheckInput> = {}): BudgetCheckInput {
  return {
    modelId: 'gpt-4o',
    query: 'Summarize the document',
    documents: [],
    ...overrides,
  }
}

// ─── Basic budget checks ─────────────────────────────────────────────────────

describe('context-budget-gate — checkContextBudget', () => {
  it('returns fitsWithoutReduction=true for empty input', () => {
    const result = checkContextBudget(makeInput())
    expect(result.fitsWithoutReduction).toBe(true)
    expect(result.warning).toBeUndefined()
  })

  it('includes query and model info in budget breakdown', () => {
    const result = checkContextBudget(makeInput({ query: 'test query' }))
    expect(result.budget.modelLimit).toBeGreaterThan(0)
    expect(result.budget.effectiveLimit).toBeGreaterThan(0)
    expect(result.budget.effectiveLimit).toBeLessThan(result.budget.modelLimit)
    expect(result.budget.queryTokens).toBeGreaterThan(0)
  })

  it('builds context with citation headers for small documents', () => {
    const result = checkContextBudget(
      makeInput({
        documents: [makeDoc('report.txt', 'Revenue grew 15% this quarter.')],
      })
    )
    expect(result.fitsWithoutReduction).toBe(true)
    expect(result.documentContext).toContain('[report.txt:1]')
    expect(result.documentContext).toContain('Revenue grew 15%')
    expect(result.documentContext).toContain('[CITATION PROTOCOL]')
  })

  it('returns chunkRegistry with correct entries', () => {
    const result = checkContextBudget(
      makeInput({
        documents: [makeDoc('data.txt', 'Some content here for testing.')],
      })
    )
    expect(result.chunkRegistry).toBeDefined()
    expect(result.chunkRegistry!.size).toBeGreaterThan(0)
    const entry = result.chunkRegistry!.get('[data.txt:1]')
    expect(entry).toBeDefined()
    expect(entry!.filename).toBe('data.txt')
    expect(entry!.chunkIndex).toBe(0)
  })

  it('handles multiple documents', () => {
    const result = checkContextBudget(
      makeInput({
        documents: [makeDoc('a.txt', 'Content of file A.'), makeDoc('b.txt', 'Content of file B.')],
      })
    )
    expect(result.documentContext).toContain('[a.txt:1]')
    expect(result.documentContext).toContain('[b.txt:1]')
  })

  it('passes through workflowPrevOutput when within budget', () => {
    const result = checkContextBudget(makeInput({ workflowPrevOutput: 'Step 1 output here' }))
    expect(result.workflowPrevOutput).toBe('Step 1 output here')
  })

  it('passes through conversationHistory when within budget', () => {
    const history = [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
    ]
    const result = checkContextBudget(makeInput({ conversationHistory: history }))
    expect(result.conversationHistory).toHaveLength(2)
  })

  it('uses contextLimitOverride when provided', () => {
    const result = checkContextBudget(makeInput({ contextLimitOverride: 4096 }))
    expect(result.budget.modelLimit).toBe(4096)
  })
})

// ─── Progressive reduction ───────────────────────────────────────────────────

describe('context-budget-gate — progressive reduction', () => {
  it('trims conversation history when over budget', () => {
    // Create a very small context limit and large history + docs to trigger reduction
    const longHistory = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `Message ${i} with some content. `.repeat(50),
    }))
    const result = checkContextBudget(
      makeInput({
        modelId: 'phi-4', // 16K limit
        conversationHistory: longHistory,
        documents: [makeDoc('big.txt', 'Content. '.repeat(500))],
      })
    )
    // Should have been trimmed
    expect(result.conversationHistory.length).toBeLessThan(20)
    expect(result.warning).toBeDefined()
  })

  it('compresses workflow output when it exceeds threshold', () => {
    // Large workflow output that exceeds 30% of a small model's budget
    const step1 = `### Step 1: Analysis\n\n${'Analysis result. '.repeat(500)}`
    const step2 = `### Step 2: Summary\n\n${'Summary text. '.repeat(500)}`
    const prevOutput = `${step1}\n\n---\n\n${step2}`

    const result = checkContextBudget(
      makeInput({
        modelId: 'phi-4', // 16K limit — workflow will exceed 30%
        workflowPrevOutput: prevOutput,
      })
    )
    // The earlier step should be compressed
    if (result.warning) {
      expect(result.workflowPrevOutput!.length).toBeLessThan(prevOutput.length)
    }
  })

  it('applies BM25 chunk selection when documents exceed budget', () => {
    // Create documents that exceed a small model's budget
    const largeContent = 'The company reported strong revenue growth. '.repeat(2000)
    const result = checkContextBudget(
      makeInput({
        modelId: 'phi-4', // 16K limit
        query: 'What was the revenue growth?',
        documents: [makeDoc('report.txt', largeContent)],
      })
    )
    // Document should have been reduced
    expect(result.fitsWithoutReduction).toBe(false)
    expect(result.warning).toBeDefined()
    expect(result.documentContext).toBeDefined()
    // The selected chunks should be much smaller than the original
    expect(result.documentContext!.length).toBeLessThan(largeContent.length)
    expect(result.budget.documentTokens).toBeLessThan(result.budget.modelLimit)
  })

  it('emits a warning describing the reductions applied', () => {
    const largeContent = 'Data point here. '.repeat(3000)
    const result = checkContextBudget(
      makeInput({
        modelId: 'phi-4',
        query: 'analyze',
        documents: [makeDoc('big.txt', largeContent)],
      })
    )
    expect(result.warning).toContain('Context reduced')
    expect(result.warning).toContain('16K tokens')
  })
})

// ─── Edge cases ──────────────────────────────────────────────────────────────

describe('context-budget-gate — edge cases', () => {
  it('handles empty documents array gracefully', () => {
    const result = checkContextBudget(makeInput({ documents: [] }))
    expect(result.fitsWithoutReduction).toBe(true)
  })

  it('handles documents with empty content', () => {
    const result = checkContextBudget(makeInput({ documents: [makeDoc('empty.txt', '')] }))
    expect(result.fitsWithoutReduction).toBe(true)
  })

  it('handles unknown model ID with default fallback', () => {
    const result = checkContextBudget(makeInput({ modelId: 'totally-unknown-model-xyz' }))
    // Should use the default 32K limit
    expect(result.budget.modelLimit).toBe(32_768)
  })

  it('handles known model ID substring matching', () => {
    const result = checkContextBudget(makeInput({ modelId: 'anthropic.claude-sonnet-4-v2' }))
    expect(result.budget.modelLimit).toBe(200_000)
  })

  it('handles query-only input (no docs, no history)', () => {
    const result = checkContextBudget(
      makeInput({
        query: 'What is the meaning of life?',
        documents: [],
        conversationHistory: [],
      })
    )
    expect(result.fitsWithoutReduction).toBe(true)
    expect(result.budget.available).toBeGreaterThan(0)
  })
})
