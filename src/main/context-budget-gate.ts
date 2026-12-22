/**
 * Context Budget Gate
 *
 * Pre-flight validation layer that ensures the total context payload (system prompt,
 * documents, conversation history, workflow output, user message) fits within the
 * target model's context window BEFORE making the LLM API call.
 *
 * When the payload exceeds budget, it applies progressive reduction:
 *   1. Trim conversation history (keep first 2 + last 6 messages)
 *   2. Compress workflow accumulated output (keep latest step full, summarise prior)
 *   3. Apply document windowing (BM25-scored chunk selection)
 *   4. Hard-truncate remaining content to fit
 *   5. Reject with actionable error (should never reach here)
 */

import log from 'electron-log'
import { estimateTokens } from '../shared/token-estimator'
import {
  getModelContextSpec,
  CONTEXT_BUDGET_SAFETY_MARGIN,
  WORKFLOW_COMPRESS_THRESHOLD,
  CONTEXT_SELECTOR_CHUNK_SIZE,
  CONTEXT_SELECTOR_CHUNK_OVERLAP,
} from '../shared/constants'

// ─── Types ────────────────────────────────────────────────────────────────────

export interface DocumentForBudget {
  filename: string
  content: string
  mimeType?: string
}

export interface BudgetCheckInput {
  /** The model ID being used (for context window lookup) */
  modelId: string
  /** User's query text */
  query: string
  /** System prompt (skill instructions, RLM prompt, etc.) */
  systemPrompt?: string
  /** Inline documents (non-CSV) to be included in context */
  documents: DocumentForBudget[]
  /** Workflow accumulated output from prior steps */
  workflowPrevOutput?: string
  /** Conversation history messages */
  conversationHistory?: Array<{ role: string; content: string }>
  /** Optional override for model context limit (e.g. from Ollama /api/show) */
  contextLimitOverride?: number
}

export interface BudgetCheckResult {
  /** Whether the original payload fit without reduction */
  fitsWithoutReduction: boolean
  /** The document context string to use (possibly reduced via chunk selection) */
  documentContext: string | undefined
  /** The workflow prev output to use (possibly compressed) */
  workflowPrevOutput: string | undefined
  /** The conversation history to use (possibly trimmed) */
  conversationHistory: Array<{ role: string; content: string }>
  /** Token budget breakdown for diagnostics */
  budget: {
    modelLimit: number
    effectiveLimit: number
    outputReserve: number
    systemPromptTokens: number
    queryTokens: number
    documentTokens: number
    workflowTokens: number
    historyTokens: number
    totalEstimated: number
    available: number
  }
  /** Warning message if reduction was applied (shown to user) */
  warning?: string
  /** Chunk registry for citation support (chunkId → source info) */
  chunkRegistry?: Map<string, ChunkReference>
}

export interface ChunkReference {
  filename: string
  chunkIndex: number
  charStart: number
  charEnd: number
  preview: string
}

// ─── BM25-style Chunk Scoring ─────────────────────────────────────────────────

/**
 * Score chunks by keyword relevance to the query using a simplified BM25 approach.
 * No external dependencies — pure TypeScript.
 */
function scoreChunksByRelevance(
  query: string,
  chunks: Array<{
    text: string
    filename: string
    index: number
    charStart: number
    charEnd: number
  }>
): Array<{ chunk: (typeof chunks)[0]; score: number }> {
  // Tokenize query into terms (lowercase, remove punctuation)
  const queryTerms = tokenize(query)
  if (queryTerms.length === 0) {
    // No useful query terms — return chunks in document order with positional boost
    return chunks.map((chunk, i) => ({
      chunk,
      score: positionScore(i, chunks.length),
    }))
  }

  // Compute IDF for each query term across all chunks
  const N = chunks.length
  const df: Record<string, number> = {}
  for (const term of queryTerms) {
    df[term] = 0
  }
  for (const { text } of chunks) {
    const chunkTerms = new Set(tokenize(text))
    for (const term of queryTerms) {
      if (chunkTerms.has(term)) df[term]++
    }
  }

  const idf: Record<string, number> = {}
  for (const term of queryTerms) {
    // BM25 IDF formula
    idf[term] = Math.log((N - df[term] + 0.5) / (df[term] + 0.5) + 1)
  }

  // BM25 parameters
  const k1 = 1.2
  const b = 0.75
  const avgDl = chunks.reduce((sum, c) => sum + c.text.length, 0) / Math.max(N, 1)

  // Score each chunk
  return chunks.map((chunk, i) => {
    const dl = chunk.text.length
    const terms = tokenize(chunk.text)
    const tf: Record<string, number> = {}
    for (const t of terms) {
      tf[t] = (tf[t] || 0) + 1
    }

    let score = 0
    for (const term of queryTerms) {
      const freq = tf[term] || 0
      if (freq > 0) {
        const numerator = freq * (k1 + 1)
        const denominator = freq + k1 * (1 - b + b * (dl / avgDl))
        score += idf[term] * (numerator / denominator)
      }
    }

    // Add positional boost (first/last chunks get a mild boost for intro/conclusion)
    score += positionScore(i, chunks.length) * 0.3

    return { chunk, score }
  })
}

/** Positional boost: first and last chunks get higher scores */
function positionScore(index: number, total: number): number {
  if (total <= 2) return 1
  if (index === 0) return 1 // First chunk (intro)
  if (index === total - 1) return 0.8 // Last chunk (conclusion)
  if (index === 1) return 0.5 // Second chunk
  return 0
}

/** Simple word tokenizer */
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replaceAll(/[^\w\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2) // Skip very short words
}

// ─── Chunk Splitter ───────────────────────────────────────────────────────────

function splitIntoChunks(
  content: string,
  filename: string,
  chunkSize: number = CONTEXT_SELECTOR_CHUNK_SIZE,
  overlap: number = CONTEXT_SELECTOR_CHUNK_OVERLAP
): Array<{ text: string; filename: string; index: number; charStart: number; charEnd: number }> {
  if (!content || chunkSize <= 0) return []
  const chunks: Array<{
    text: string
    filename: string
    index: number
    charStart: number
    charEnd: number
  }> = []
  let start = 0
  let index = 0
  while (start < content.length) {
    const end = Math.min(start + chunkSize, content.length)
    chunks.push({
      text: content.slice(start, end),
      filename,
      index,
      charStart: start,
      charEnd: end,
    })
    if (end === content.length) break
    start = end - overlap
    index++
  }
  return chunks
}

// ─── Main Budget Gate ─────────────────────────────────────────────────────────

/**
 * Check whether the assembled context fits within the model's budget.
 * If not, apply progressive reduction and return the reduced payload.
 */
export function checkContextBudget(input: BudgetCheckInput): BudgetCheckResult {
  const spec = getModelContextSpec(input.modelId)
  const modelLimit = input.contextLimitOverride || spec.maxTokens
  const outputReserve = spec.outputReserve
  const effectiveLimit = Math.floor(modelLimit * CONTEXT_BUDGET_SAFETY_MARGIN) - outputReserve

  const systemPromptTokens = estimateTokens(input.systemPrompt || '')
  const queryTokens = estimateTokens(input.query)

  // Start with full payloads
  let conversationHistory = input.conversationHistory ? [...input.conversationHistory] : []
  let workflowPrevOutput = input.workflowPrevOutput
  let documentContext: string | undefined
  let chunkRegistry: Map<string, ChunkReference> | undefined
  let warning: string | undefined

  // Calculate initial token costs
  let historyTokens = conversationHistory.reduce((sum, m) => sum + estimateTokens(m.content) + 4, 0)
  let workflowTokens = estimateTokens(workflowPrevOutput || '')
  let documentTokens = 0

  // Calculate full document token cost
  const fullDocTokens = input.documents.reduce((sum, d) => sum + estimateTokens(d.content), 0)
  documentTokens = fullDocTokens

  const fixedTokens = systemPromptTokens + queryTokens
  let totalEstimated = fixedTokens + historyTokens + workflowTokens + documentTokens
  const fitsWithoutReduction = totalEstimated <= effectiveLimit

  if (fitsWithoutReduction) {
    // Everything fits — build context string normally (with chunk IDs for citations)
    const { context, registry } = buildContextWithCitations(input.documents)
    documentContext = context
    chunkRegistry = registry
    documentTokens = estimateTokens(documentContext || '')
    totalEstimated = fixedTokens + historyTokens + workflowTokens + documentTokens
  } else {
    // ── Progressive reduction ─────────────────────────────────────────────
    const reductions: string[] = []

    // Priority 1: Trim conversation history (keep first 2 + last 6)
    if (conversationHistory.length > 8) {
      const first2 = conversationHistory.slice(0, 2)
      const last6 = conversationHistory.slice(-6)
      conversationHistory = [...first2, ...last6]
      historyTokens = conversationHistory.reduce((sum, m) => sum + estimateTokens(m.content) + 4, 0)
      reductions.push('conversation history trimmed')
    }

    // Priority 2: Compress workflow accumulated output
    if (workflowPrevOutput) {
      const workflowBudgetRatio = workflowTokens / effectiveLimit
      if (workflowBudgetRatio > WORKFLOW_COMPRESS_THRESHOLD) {
        workflowPrevOutput = compressWorkflowOutput(workflowPrevOutput)
        workflowTokens = estimateTokens(workflowPrevOutput)
        reductions.push('prior workflow steps summarised')
      }
    }

    // Recalculate available budget for documents
    const availableForDocs = effectiveLimit - fixedTokens - historyTokens - workflowTokens

    if (availableForDocs <= 0) {
      // Even without documents, we're over budget — trim history further
      conversationHistory = conversationHistory.slice(-4)
      historyTokens = conversationHistory.reduce((sum, m) => sum + estimateTokens(m.content) + 4, 0)
      workflowPrevOutput = workflowPrevOutput
        ? truncateToTokenBudget(workflowPrevOutput, Math.floor(effectiveLimit * 0.2))
        : undefined
      workflowTokens = estimateTokens(workflowPrevOutput || '')
      reductions.push('aggressive history/workflow trim')
    }

    const docBudget = Math.max(0, effectiveLimit - fixedTokens - historyTokens - workflowTokens)

    // Priority 3: Apply BM25 chunk selection if documents exceed remaining budget
    if (fullDocTokens > docBudget && docBudget > 0 && input.documents.length > 0) {
      const { context, registry, tokensUsed } = selectChunksByRelevance(
        input.query,
        input.documents,
        docBudget
      )
      documentContext = context
      chunkRegistry = registry
      documentTokens = tokensUsed
      reductions.push(
        `document context reduced from ~${Math.round(fullDocTokens / 1000)}K to ~${Math.round(tokensUsed / 1000)}K tokens`
      )
    } else if (docBudget > 0 && input.documents.length > 0) {
      // Docs fit within budget — use full context with citations
      const { context, registry } = buildContextWithCitations(input.documents)
      documentContext = context
      chunkRegistry = registry
      documentTokens = estimateTokens(documentContext || '')
    } else if (docBudget <= 0 && input.documents.length > 0) {
      // No room for documents at all
      documentContext = undefined
      documentTokens = 0
      reductions.push('documents excluded (no budget remaining)')
    }

    totalEstimated = fixedTokens + historyTokens + workflowTokens + documentTokens

    if (reductions.length > 0) {
      warning = `Context reduced to fit model limit (~${Math.round(modelLimit / 1000)}K tokens): ${reductions.join('; ')}.`
    }
  }

  return {
    fitsWithoutReduction,
    documentContext,
    workflowPrevOutput,
    conversationHistory,
    budget: {
      modelLimit,
      effectiveLimit,
      outputReserve,
      systemPromptTokens,
      queryTokens,
      documentTokens,
      workflowTokens,
      historyTokens,
      totalEstimated,
      available: effectiveLimit - totalEstimated,
    },
    warning,
    chunkRegistry,
  }
}

// ─── Chunk Selection by Relevance ─────────────────────────────────────────────

function selectChunksByRelevance(
  query: string,
  documents: DocumentForBudget[],
  tokenBudget: number
): { context: string; registry: Map<string, ChunkReference>; tokensUsed: number } {
  // Split all documents into chunks
  const allChunks: Array<{
    text: string
    filename: string
    index: number
    charStart: number
    charEnd: number
  }> = []
  for (const doc of documents) {
    const docChunks = splitIntoChunks(doc.content, doc.filename)
    allChunks.push(...docChunks)
  }

  if (allChunks.length === 0) {
    return { context: '', registry: new Map(), tokensUsed: 0 }
  }

  // Score all chunks by relevance to query
  const scored = scoreChunksByRelevance(query, allChunks)
  scored.sort((a, b) => b.score - a.score)

  // Select top chunks until budget is exhausted
  const selected: typeof allChunks = []
  let tokensUsed = 0
  for (const { chunk } of scored) {
    const chunkTokens = estimateTokens(chunk.text)
    // Reserve ~50 tokens per chunk for the citation header
    if (tokensUsed + chunkTokens + 50 > tokenBudget) {
      // If we haven't selected anything yet, take at least a truncated first chunk
      if (selected.length === 0) {
        const truncated = truncateToTokenBudget(chunk.text, tokenBudget - 50)
        selected.push({ ...chunk, text: truncated })
        tokensUsed += estimateTokens(truncated) + 50
      }
      break
    }
    selected.push(chunk)
    tokensUsed += chunkTokens + 50
  }

  // Sort selected chunks back into document order for coherence
  selected.sort((a, b) => {
    if (a.filename !== b.filename) return a.filename.localeCompare(b.filename)
    return a.charStart - b.charStart
  })

  // Build the context string with chunk IDs
  const registry = new Map<string, ChunkReference>()
  const parts: string[] = []
  const validChunkNums: number[] = []
  for (const chunk of selected) {
    const chunkNum = chunk.index + 1
    const chunkId = `[${chunk.filename}:${chunkNum}]`
    registry.set(chunkId, {
      filename: chunk.filename,
      chunkIndex: chunk.index,
      charStart: chunk.charStart,
      charEnd: chunk.charEnd,
      preview: chunk.text.slice(0, 200),
    })
    parts.push(`«CHUNK ${chunkNum}» ${chunkId}\n${chunk.text}`)
    validChunkNums.push(chunkNum)
  }

  const primaryFilename = selected[0]?.filename || 'document'
  const maxChunkNum = Math.max(...validChunkNums, 0)
  const instruction = buildCitationInstruction(maxChunkNum, primaryFilename)

  return {
    context: instruction + parts.join('\n\n'),
    registry,
    tokensUsed,
  }
}

// ─── Full Context Builder with Citations ──────────────────────────────────────

/** Build the citation instruction with explicit valid chunk range */
function buildCitationInstruction(chunkCount: number, filename: string): string {
  return `[CITATION PROTOCOL]
You MUST follow these rules when citing:
1. Each section below starts with «CHUNK N» — these are the ONLY valid reference numbers.
2. Cite as [${filename}:N] where N matches a «CHUNK N» header.
3. Valid N values: 1 to ${chunkCount}. Any number outside this range is WRONG.
4. Numbers inside the text (page numbers, table numbers, figures) are NOT chunk numbers.
5. If unsure which chunk, do not cite.
---

`
}

function buildContextWithCitations(documents: DocumentForBudget[]): {
  context: string
  registry: Map<string, ChunkReference>
} {
  const registry = new Map<string, ChunkReference>()
  const parts: string[] = []
  let totalChunks = 0

  for (const doc of documents) {
    const chunks = splitIntoChunks(doc.content, doc.filename)
    for (const chunk of chunks) {
      const chunkNum = chunk.index + 1
      const chunkId = `[${doc.filename}:${chunkNum}]`
      registry.set(chunkId, {
        filename: doc.filename,
        chunkIndex: chunk.index,
        charStart: chunk.charStart,
        charEnd: chunk.charEnd,
        preview: chunk.text.slice(0, 200),
      })
      parts.push(`«CHUNK ${chunkNum}» ${chunkId}\n${chunk.text}`)
    }
    totalChunks = chunks.length
  }

  // Use first document filename for instruction (most common case is single doc)
  const primaryFilename = documents[0]?.filename || 'document'
  const instruction = buildCitationInstruction(totalChunks, primaryFilename)

  return { context: instruction + parts.join('\n\n'), registry }
}

// ─── Workflow Output Compression ──────────────────────────────────────────────

/**
 * Compress workflow accumulated output by keeping the latest step in full
 * and truncating/summarising prior steps.
 *
 * Format expected:
 *   ### Step 1: Name\n\n{output}\n\n---\n\n### Step 2: Name\n\n{output}...
 */
function compressWorkflowOutput(prevOutput: string): string {
  const stepSeparator = '\n\n---\n\n'
  const steps = prevOutput.split(stepSeparator)

  if (steps.length <= 1) {
    // Single step — truncate to ~2000 chars
    return steps[0].slice(0, 2000) + (steps[0].length > 2000 ? '\n\n[...truncated]' : '')
  }

  // Keep latest step in full, compress earlier steps to ~500 chars each
  const compressed: string[] = []
  for (let i = 0; i < steps.length - 1; i++) {
    const step = steps[i]
    // Extract the header line
    const headerMatch = /^(###\s+Step\s+\d+:.*?)(?:\n|$)/.exec(step)
    const header = headerMatch ? headerMatch[1] : `### Step ${i + 1}`
    const body = step.slice(header.length).trim()
    // Keep first 500 chars of the body
    const truncatedBody = body.slice(0, 500) + (body.length > 500 ? '\n[...summary]' : '')
    compressed.push(`${header}\n\n${truncatedBody}`)
  }
  // Latest step kept in full
  const lastStep = steps.at(-1)
  if (lastStep) compressed.push(lastStep)

  return compressed.join(stepSeparator)
}

// ─── Utility ──────────────────────────────────────────────────────────────────

/**
 * Truncate text to fit within a token budget.
 */
function truncateToTokenBudget(text: string, tokenBudget: number): string {
  const currentTokens = estimateTokens(text)
  if (currentTokens <= tokenBudget) return text

  // Estimate characters to keep (proportional)
  const ratio = tokenBudget / currentTokens
  const charLimit = Math.floor(text.length * ratio * 0.95) // 5% extra margin
  return text.slice(0, charLimit) + '\n\n[...content truncated to fit context window]'
}

// ─── Ollama Dynamic Context Detection ─────────────────────────────────────────

/**
 * Query Ollama's /api/show endpoint to get the actual context window size
 * for a loaded model. Falls back to registry default on failure.
 */
export async function getOllamaModelContextLimit(
  modelName: string,
  baseUrl: string = 'http://localhost:11434'
): Promise<number> {
  const url = baseUrl
  try {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 3000)

    const resp = await fetch(`${url}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: modelName }),
      signal: controller.signal,
    })
    clearTimeout(timeout)

    if (!resp.ok) {
      log.warn(`Ollama /api/show returned ${resp.status} for model ${modelName}`)
      return getModelContextSpec(modelName).maxTokens
    }

    const data = (await resp.json()) as Record<string, unknown>
    // The context_length can be in different places depending on Ollama version
    const modelInfo = data.model_info as Record<string, unknown> | undefined
    const contextLength =
      (modelInfo?.['context_length'] as number) ||
      (modelInfo?.['num_ctx'] as number) ||
      ((data.parameters as Record<string, unknown>)?.['num_ctx'] as number | undefined)

    if (contextLength && contextLength > 0) {
      log.info(`Ollama model ${modelName} context_length: ${contextLength}`)
      return contextLength
    }
  } catch (e) {
    log.warn(`Failed to query Ollama /api/show for ${modelName}:`, e)
  }

  return getModelContextSpec(modelName).maxTokens
}
