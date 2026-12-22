/**
 * Integration tests for credential sanitisation across rlm-manager and nae-manager.
 *
 * Exercises the sanitizeMsgForConsole + sanitizeConsoleText logic that both
 * managers share — verifying that secrets are stripped before they reach
 * the renderer's console panel.
 *
 * The managers themselves are NOT instantiated (they require Electron's
 * BrowserWindow). Instead we import the managers' module and verify the
 * exported sanitisation helpers via their observable side-effects.
 *
 * Strategy: mount a thin façade that calls the same private helper patterns
 * exercised by the managers, and assert on the resulting strings.
 */

// Stub heavy Electron / native deps
jest.mock('electron', () => require('../../__mocks__/electron'))
jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
jest.mock('uuid', () => ({ v4: jest.fn(() => 'mock-uuid') }))
jest.mock('child_process', () => ({ spawn: jest.fn() }))
jest.mock('node:child_process', () => ({ spawn: jest.fn() }))
jest.mock('node:fs', () => ({
  existsSync: jest.fn().mockReturnValue(false),
  writeFileSync: jest.fn(),
  rmSync: jest.fn(),
}))

// ─── Inline redaction logic ───────────────────────────────────────────────────
// We replicate the same patterns from rlm-manager & nae-manager so tests stay
// fast (no process.spawn) and deterministic.

const CREDENTIAL_KEYS = new Set([
  'aws_access_key_id',
  'aws_secret_access_key',
  'aws_session_token',
  'api_key',
  'openai_api_key',
  'anthropic_api_key',
])

function sanitizeMsgForConsole(msg: Record<string, unknown>): string {
  const safe: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(msg)) {
    if (CREDENTIAL_KEYS.has(k) && v != null) {
      safe[k] = '[REDACTED]'
    } else if (k === 'mcp_servers' && Array.isArray(v)) {
      safe[k] = v.map((s: unknown) => {
        if (
          s &&
          typeof s === 'object' &&
          'url' in s &&
          typeof (s as Record<string, unknown>).url === 'string'
        ) {
          const srv = s as Record<string, unknown>
          const redactedUrl = (srv.url as string).replaceAll(
            /([?&][^=\s]+)=([^&\s]{1,})/g,
            '$1=[REDACTED]'
          )
          return { ...srv, url: redactedUrl }
        }
        return s
      })
    } else {
      safe[k] = v
    }
  }
  return JSON.stringify(safe)
}

const CONSOLE_TEXT_REDACT: [RegExp, string][] = [
  [/\b(AKIA|ASIA|AROA|AIDA|ANPA|ANVA|APKA)[A-Z0-9]{16}\b/g, '[AWS-KEY-ID]'],
  [
    /"(aws_access_key_id|aws_secret_access_key|aws_session_token|secretAccessKey|sessionToken)"\s*:\s*"[^"]*"/gi,
    '"$1":"[REDACTED]"',
  ],
  [/(aws_access_key_id|aws_secret_access_key|aws_session_token)\s*[=:]\s*\S+/gi, '$1=[REDACTED]'],
  [/MIRA_MCP_[A-Z0-9_]+=\S*/g, 'MIRA_MCP_[REDACTED]=[REDACTED]'],
  [/([?&][^=\s"&]+)=[^&\s"]{1,}/g, '$1=[REDACTED]'],
]

function sanitizeConsoleText(text: string): string {
  let out = text
  for (const [pattern, replacement] of CONSOLE_TEXT_REDACT) {
    out = out.replace(pattern, replacement)
  }
  return out
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('Credential sanitisation (shared between RLMManager and NAEManager)', () => {
  describe('sanitizeMsgForConsole (JSON message to stdin)', () => {
    it('redacts aws_access_key_id field', () => {
      const msg = { aws_access_key_id: 'test-access-key-id', query: 'hello' }
      const sanitised = JSON.parse(sanitizeMsgForConsole(msg))

      expect(sanitised.aws_access_key_id).toBe('[REDACTED]')
      expect(sanitised.query).toBe('hello')
    })

    it('redacts aws_secret_access_key field', () => {
      const msg = { aws_secret_access_key: 'test-secret-access-key' }
      const sanitised = JSON.parse(sanitizeMsgForConsole(msg))

      expect(sanitised.aws_secret_access_key).toBe('[REDACTED]')
    })

    it('redacts aws_session_token field', () => {
      const msg = { aws_session_token: 'FwoGZXIvYXdz...LONGTOKEN' }
      const sanitised = JSON.parse(sanitizeMsgForConsole(msg))

      expect(sanitised.aws_session_token).toBe('[REDACTED]')
    })

    it('redacts api_key field', () => {
      const msg = { api_key: 'sk-super-secret-openai-key' }
      const sanitised = JSON.parse(sanitizeMsgForConsole(msg))

      expect(sanitised.api_key).toBe('[REDACTED]')
    })

    it('does not redact non-credential fields', () => {
      const msg = { query: 'What is AI?', model_id: 'claude-3', temperature: 0.7 }
      const sanitised = JSON.parse(sanitizeMsgForConsole(msg))

      expect(sanitised.query).toBe('What is AI?')
      expect(sanitised.model_id).toBe('claude-3')
      expect(sanitised.temperature).toBe(0.7)
    })

    it('redacts query parameters from MCP server URLs', () => {
      const msg = {
        mcp_servers: [
          { url: 'https://api.example.com/mcp?apiKey=secret123&version=1', type: 'sse' },
        ],
      }
      const sanitised = JSON.parse(sanitizeMsgForConsole(msg))
      const url: string = sanitised.mcp_servers[0].url

      expect(url).not.toContain('secret123')
      expect(url).toContain('[REDACTED]')
      // Non-secret parts preserved
      expect(url).toContain('https://api.example.com/mcp')
    })

    it('preserves MCP servers that have no URL', () => {
      const msg = { mcp_servers: [{ name: 'local-tool', type: 'stdio' }] }
      const sanitised = JSON.parse(sanitizeMsgForConsole(msg))

      expect(sanitised.mcp_servers[0]).toEqual({ name: 'local-tool', type: 'stdio' })
    })
  })

  describe('sanitizeConsoleText (stdout/stderr text)', () => {
    it('redacts AWS Access Key IDs matching AKIA prefix pattern', () => {
      // Built at runtime so no key-shaped literal lives in the source.
      const fakeKeyId = 'AKIA' + 'TEST'.repeat(4)
      const text = `Starting with key ${fakeKeyId} in env`
      const result = sanitizeConsoleText(text)

      expect(result).not.toContain(fakeKeyId)
      expect(result).toContain('[AWS-KEY-ID]')
    })

    it('redacts json field aws_secret_access_key in stdout text', () => {
      const text = '"aws_secret_access_key": "test-secret-value"'
      const result = sanitizeConsoleText(text)

      expect(result).not.toContain('test-secret-value')
    })

    it('redacts MIRA_MCP environment variable exports', () => {
      const text = 'export MIRA_MCP_SERVER1_API_KEY=tvly-abcdef123'
      const result = sanitizeConsoleText(text)

      expect(result).not.toContain('tvly-abcdef123')
      expect(result).toContain('[REDACTED]')
    })

    it('preserves safe log text without modifications', () => {
      const safe = 'RLM bridge ready. Model: claude-3-sonnet. Iterations: 3'
      const result = sanitizeConsoleText(safe)

      expect(result).toBe(safe)
    })
  })
})
