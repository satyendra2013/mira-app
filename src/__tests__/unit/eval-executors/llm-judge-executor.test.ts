/**
 * Unit tests for main/eval-executors/llm-judge-executor.ts
 *
 * Tests all four execution paths (bedrock, anthropic, openai, ollama)
 * and the retry/parse logic, with all external I/O mocked.
 */

jest.mock('electron-log/node', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
jest.mock('node:fs', () => ({
  readFileSync: jest.fn().mockReturnValue(''),
  existsSync: jest.fn().mockReturnValue(false),
}))

// Mock Bedrock SDK
const mockBedrockSend = jest.fn()
jest.mock('@aws-sdk/client-bedrock-runtime', () => ({
  BedrockRuntimeClient: jest.fn().mockImplementation(() => ({ send: mockBedrockSend })),
  InvokeModelCommand: jest.fn().mockImplementation((params) => params),
}))

import { executeLlmJudge, type JudgeInput } from '../../../main/eval-executors/llm-judge-executor'
import type { LlmJudgeConfig } from '../../../shared/eval-types'

// ─── Test fixtures ────────────────────────────────────────────────────────────

const baseConfig: LlmJudgeConfig = {
  judgeProvider: 'bedrock',
  modelId: 'anthropic.claude-3',
  systemPrompt: 'You are an eval judge.',
  judgePrompt: 'Rate the response from 0 to 1.',
  passThreshold: 0.7,
  maxTokens: 512,
}

const input: JudgeInput = {
  input: 'What is 2+2?',
  output: 'The answer is 4.',
}

const awsCreds = {
  accessKeyId: 'AKID',
  secretAccessKey: 'SECRET',
  region: 'eu-west-1',
}

function makeBedrockResponse(score: number, reasoning = 'good', confidence = 0.9) {
  const text = JSON.stringify({ score, reasoning, confidence })
  return {
    body: new TextEncoder().encode(JSON.stringify({ content: [{ type: 'text', text }] })),
  }
}

// ─── AWS Bedrock path ─────────────────────────────────────────────────────────

describe('executeLlmJudge — bedrock', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()
  })
  afterEach(() => {
    jest.useRealTimers()
  })

  it('returns no_credentials error when AWS creds are missing', async () => {
    const result = await executeLlmJudge(baseConfig, input)
    expect(result.error).toBe('no_credentials')
    expect(result.passed).toBe(false)
  })

  it('returns no_credentials when accessKeyId is empty', async () => {
    const result = await executeLlmJudge(baseConfig, input, {
      accessKeyId: '',
      secretAccessKey: 'sec',
    })
    expect(result.error).toBe('no_credentials')
  })

  it('calls Bedrock and returns parsed result on success', async () => {
    mockBedrockSend.mockResolvedValue(makeBedrockResponse(0.85))
    const result = await executeLlmJudge(baseConfig, input, awsCreds)
    expect(result.score).toBeCloseTo(0.85)
    expect(result.passed).toBe(true) // 0.85 >= 0.7
    expect(result.confidence).toBeCloseTo(0.9)
  })

  it('marks passed=false when score is below threshold', async () => {
    mockBedrockSend.mockResolvedValue(makeBedrockResponse(0.5))
    const result = await executeLlmJudge(baseConfig, input, awsCreds)
    expect(result.passed).toBe(false)
  })

  it('returns error result when Bedrock throws a non-throttle error', async () => {
    mockBedrockSend.mockRejectedValue(new Error('InternalServerError'))
    const promise = executeLlmJudge(baseConfig, input, awsCreds)
    await jest.runAllTimersAsync()
    const result = await promise
    expect(result.error).toBeTruthy()
    expect(result.score).toBe(0)
  })

  it('propagates ThrottlingException', async () => {
    const throttleErr = Object.assign(new Error('Throttled'), { name: 'ThrottlingException' })
    mockBedrockSend.mockRejectedValue(throttleErr)
    await expect(executeLlmJudge(baseConfig, input, awsCreds)).rejects.toThrow()
  })

  it('uses default region eu-west-1 when not provided', async () => {
    mockBedrockSend.mockResolvedValue(makeBedrockResponse(0.8))
    const { BedrockRuntimeClient } = require('@aws-sdk/client-bedrock-runtime')
    await executeLlmJudge(baseConfig, input, { accessKeyId: 'A', secretAccessKey: 'S' })
    expect(BedrockRuntimeClient).toHaveBeenCalledWith(
      expect.objectContaining({ region: 'eu-west-1' })
    )
  })

  it('clamps score to 0-1 range', async () => {
    const text = JSON.stringify({ score: 1.5, reasoning: 'over', confidence: 1.2 })
    mockBedrockSend.mockResolvedValue({
      body: new TextEncoder().encode(JSON.stringify({ content: [{ type: 'text', text }] })),
    })
    const result = await executeLlmJudge(baseConfig, input, awsCreds)
    expect(result.score).toBe(1)
    expect(result.confidence).toBe(1)
  })

  it('returns parse_failed when response has no JSON', async () => {
    const text = 'I cannot score this.'
    mockBedrockSend.mockResolvedValue({
      body: new TextEncoder().encode(JSON.stringify({ content: [{ type: 'text', text }] })),
    })
    // With maxRetries=2, parse failures are retried — mock all attempts
    mockBedrockSend.mockResolvedValue({
      body: new TextEncoder().encode(JSON.stringify({ content: [{ type: 'text', text }] })),
    })
    const result = await executeLlmJudge(baseConfig, input, awsCreds)
    expect(result.error).toBe('parse_failed')
  })
})

// ─── Anthropic direct path ────────────────────────────────────────────────────

describe('executeLlmJudge — anthropic', () => {
  const anthropicConfig: LlmJudgeConfig = { ...baseConfig, judgeProvider: 'anthropic' }

  beforeEach(() => {
    jest.clearAllMocks()
    global.fetch = jest.fn()
  })

  it('returns no_credentials when anthropicKey is missing', async () => {
    const result = await executeLlmJudge(anthropicConfig, input, undefined, {})
    expect(result.error).toBe('no_credentials')
  })

  it('calls Anthropic API with correct headers and returns result', async () => {
    const responseText = JSON.stringify({ score: 0.9, reasoning: 'great', confidence: 0.95 })
    ;(global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ content: [{ text: responseText }] }),
    })
    const result = await executeLlmJudge(anthropicConfig, input, undefined, {
      anthropicKey: 'sk-ant-test',
    })
    expect(result.score).toBeCloseTo(0.9)
    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.anthropic.com/v1/messages',
      expect.objectContaining({ method: 'POST' })
    )
  })

  it('throws when Anthropic API returns non-ok status', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => 'Unauthorized',
    })
    await expect(
      executeLlmJudge(anthropicConfig, input, undefined, { anthropicKey: 'bad-key' })
    ).rejects.toThrow('Anthropic API error 401')
  })
})

// ─── OpenAI direct path ───────────────────────────────────────────────────────

describe('executeLlmJudge — openai', () => {
  const openaiConfig: LlmJudgeConfig = { ...baseConfig, judgeProvider: 'openai' }

  beforeEach(() => {
    jest.clearAllMocks()
    global.fetch = jest.fn()
  })

  it('returns no_credentials when openaiKey is missing', async () => {
    const result = await executeLlmJudge(openaiConfig, input, undefined, {})
    expect(result.error).toBe('no_credentials')
  })

  it('calls OpenAI API and returns result', async () => {
    const responseText = JSON.stringify({ score: 0.75, reasoning: 'ok', confidence: 0.8 })
    ;(global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: responseText } }] }),
    })
    const result = await executeLlmJudge(openaiConfig, input, undefined, { openaiKey: 'sk-test' })
    expect(result.score).toBeCloseTo(0.75)
  })

  it('throws when OpenAI returns non-ok status', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValue({
      ok: false,
      status: 429,
      text: async () => 'Too many requests',
    })
    await expect(
      executeLlmJudge(openaiConfig, input, undefined, { openaiKey: 'key' })
    ).rejects.toThrow('OpenAI API error 429')
  })
})

// ─── Ollama path ──────────────────────────────────────────────────────────────

describe('executeLlmJudge — ollama', () => {
  const ollamaConfig: LlmJudgeConfig = {
    ...baseConfig,
    judgeProvider: 'ollama',
    ollamaBaseUrl: 'http://localhost:11434',
  }

  beforeEach(() => {
    jest.clearAllMocks()
    global.fetch = jest.fn()
  })

  it('calls Ollama API and returns result', async () => {
    const responseText = JSON.stringify({ score: 0.6, reasoning: 'ok', confidence: 0.7 })
    ;(global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ message: { content: responseText } }),
    })
    const result = await executeLlmJudge(ollamaConfig, input)
    expect(result.score).toBeCloseTo(0.6)
    expect(global.fetch).toHaveBeenCalledWith(
      'http://localhost:11434/api/chat',
      expect.objectContaining({ method: 'POST' })
    )
  })

  it('throws when Ollama returns non-ok status', async () => {
    ;(global.fetch as jest.Mock).mockResolvedValue({
      ok: false,
      status: 503,
      text: async () => 'Service Unavailable',
    })
    await expect(executeLlmJudge(ollamaConfig, input)).rejects.toThrow('Ollama API error 503')
  })

  it('uses default base URL when not configured', async () => {
    const responseText = JSON.stringify({ score: 0.8, reasoning: 'ok', confidence: 0.9 })
    ;(global.fetch as jest.Mock).mockResolvedValue({
      ok: true,
      json: async () => ({ message: { content: responseText } }),
    })
    await executeLlmJudge({ ...baseConfig, judgeProvider: 'ollama' }, input)
    expect((global.fetch as jest.Mock).mock.calls[0][0]).toContain('localhost:11434')
  })
})

// ─── History file reading ─────────────────────────────────────────────────────

describe('executeLlmJudge — history file', () => {
  it('reads history file when provided and exists', async () => {
    const { existsSync, readFileSync } = require('node:fs')
    ;(existsSync as jest.Mock).mockReturnValue(true)
    ;(readFileSync as jest.Mock).mockReturnValue(
      JSON.stringify({ role: 'user', content: 'hi' }) +
        '\n' +
        JSON.stringify({ role: 'assistant', content: 'hello' })
    )
    mockBedrockSend.mockResolvedValue(makeBedrockResponse(0.8))
    const result = await executeLlmJudge(
      baseConfig,
      { ...input, historyFile: '/tmp/hist.jsonl' },
      awsCreds
    )
    expect(result.score).toBeCloseTo(0.8)
  })
})
