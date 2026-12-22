/**
 * RLM Process Manager.
 *
 * Spawns and manages the Python bridge process (`scripts/rlm-bridge.py`).
 * Handles:
 *   - Spawning with environment variables (AWS creds + API tokens)
 *   - Startup handshake (waiting for "ready" signal)
 *   - Message serialization / deserialization (JSON-Lines)
 *   - Streaming iteration events to the renderer
 *   - Crash detection + exponential backoff restart
 *   - Graceful shutdown
 */

import { spawn, type ChildProcess } from 'child_process'
import { existsSync, writeFileSync, rmSync } from 'node:fs'
import { app, type BrowserWindow } from 'electron'
import { join } from 'path'
import { RunLogger } from './run-logger'
import { is } from '@electron-toolkit/utils'
import log from 'electron-log'
import { v4 as uuidv4 } from 'uuid'

import type { RLMStatus, RLMStatusInfo } from '../shared/types'
import type { McpServerConfig } from '../shared/mcp-types'
import {
  RLM_STARTUP_TIMEOUT_MS,
  RLM_SHUTDOWN_TIMEOUT_MS,
  RLM_RESTART_BACKOFF_MS,
  RLM_MAX_RESTARTS,
  IPC,
} from '../shared/constants'
import { CredentialStore } from './credential-store'
import type { EvalCapture } from './eval-capture'
import { getUsageTracker } from './usage-tracker'

// ─── Console sanitization ─────────────────────────────────────────────────────

/**
 * Credential field names that must NEVER appear in the REPL console panel.
 * These are stripped from every stdin message before it is displayed.
 */
const CREDENTIAL_KEYS = new Set([
  'aws_access_key_id',
  'aws_secret_access_key',
  'aws_session_token',
  'api_key',
  'accessKeyId',
  'secretAccessKey',
  'sessionToken',
])

/** Return a JSON string with all credential fields replaced by "[REDACTED]" */
function sanitizeMsgForConsole(msg: Record<string, unknown>): string {
  const safe: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(msg)) {
    if (CREDENTIAL_KEYS.has(k) && v != null) {
      safe[k] = '[REDACTED]'
    } else if (k === 'mcp_servers' && Array.isArray(v)) {
      // Redact query params from SSE server URLs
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

/**
 * Redact credential-like patterns from any text that arrives via stdout/stderr.
 * Acts as a safety net in case the bridge (or a library it uses) echoes back
 * a secret that slipped through.
 */
const CONSOLE_TEXT_REDACT: [RegExp, string][] = [
  // AWS Access Key ID  (AKIA/ASIA/AROA/AIDA prefix + 16 upper-alpha-numeric chars)
  [/\b(AKIA|ASIA|AROA|AIDA|ANPA|ANVA|APKA)[A-Z0-9]{16}\b/g, '[AWS-KEY-ID]'],
  // JSON key–value pairs containing known credential field names ($1 = field name)
  [
    /"(aws_access_key_id|aws_secret_access_key|aws_session_token|secretAccessKey|sessionToken)"\s*:\s*"[^"]*"/gi,
    '"$1":"[REDACTED]"',
  ],
  // Bare key=value lines, e.g. from env dumps
  [/(aws_access_key_id|aws_secret_access_key|aws_session_token)\s*[=:]\s*\S+/gi, '$1=[REDACTED]'],
  // MCP namespaced secrets (MIRA_MCP_{ID}_{KEY}=value)
  [/MIRA_MCP_[A-Z0-9_]+=\S*/g, 'MIRA_MCP_[REDACTED]=[REDACTED]'],
  // URL query parameters — redact any ?key=value or &key=value (value ≥1 char)
  // Handles: ?apiKey=tvly-xxx  ?tavilyApiKey=xxx  ?token=xxx  etc.
  [/([?&][^=\s"&]+)=[^&\s"]{1,}/g, '$1=[REDACTED]'],
]

function sanitizeConsoleText(text: string): string {
  let out = text
  for (const [pattern, replacement] of CONSOLE_TEXT_REDACT) {
    out = out.replace(pattern, replacement)
  }
  return out
}

// ──────────────────────────────────────────────────────────────────────────────

export class RLMManager {
  private process: ChildProcess | null = null
  private mainWindow: BrowserWindow
  private status: RLMStatus = 'not-started'
  private statusMessage = ''
  private restartCount = 0
  private restartTimer: NodeJS.Timeout | null = null
  private startupTimer: NodeJS.Timeout | null = null
  isShuttingDown = false
  private readyResolve: (() => void) | null = null
  private readyReject: ((err: Error) => void) | null = null
  private pendingBuffer = ''
  private pendingSettings: Parameters<RLMManager['start']>[0] = {}

  // Pending query cancel hooks: queryId → abort function
  private cancelHooks = new Map<string, () => void>()

  // In-flight queries: queryId → { sessionId, evalMode } (active-queries events + eval capture)
  private inFlightQueries = new Map<
    string,
    {
      sessionId: string
      evalMode: 'chat' | 'skill' | 'workflow'
      workflowStepOrder?: number
      runLogger: RunLogger | null
    }
  >()

  // In-flight inputs: queryId → user input text (used for eval history file writing)
  private inFlightInputs = new Map<string, string>()

  // Structured run logging
  private loggingEnabled = false
  private readonly logDir: string

  setLoggingEnabled(enabled: boolean): void {
    this.loggingEnabled = enabled
  }

  // Eval capture hook — set by EvalWorkerManager after init
  private evalCapture: EvalCapture | null = null

  setEvalCapture(capture: EvalCapture): void {
    this.evalCapture = capture
  }

  // Workflow step-complete orchestration callback (registered from ipc-handlers.ts)
  private workflowStepCallback:
    | ((payload: {
        sessionId: string
        queryId: string
        stepId: string
        stepOrder: number
        output: string
        outputFormat: string
      }) => void)
    | null = null

  setWorkflowStepCallback(
    cb: (payload: {
      sessionId: string
      queryId: string
      stepId: string
      stepOrder: number
      output: string
      outputFormat: string
    }) => void
  ): void {
    this.workflowStepCallback = cb
  }

  constructor(mainWindow: BrowserWindow) {
    this.mainWindow = mainWindow
    this.logDir = join(app.getPath('userData'), 'logs')
  }

  // ─── Status helpers ────────────────────────────────────────────────────────

  getStatus(): RLMStatusInfo {
    return {
      status: this.status,
      error: this.statusMessage || undefined,
      pid: this.process?.pid,
      restartCount: this.restartCount,
    }
  }

  private setStatus(status: RLMStatus, message = ''): void {
    this.status = status
    this.statusMessage = message
    this.emitToRenderer(IPC.EVT_RLM_STATUS_CHANGE, this.getStatus())
    log.info(`RLM status: ${status}${message ? ' — ' + message : ''}`)
  }

  private emitToRenderer(channel: string, payload: unknown): void {
    if (this.mainWindow?.webContents && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(channel, payload)
    }
  }

  /** Emit the current in-flight query list to the renderer. */
  private emitActiveQueries(): void {
    const entries = Array.from(this.inFlightQueries.entries()).map(([queryId, { sessionId }]) => ({
      queryId,
      sessionId,
    }))
    this.emitToRenderer(IPC.EVT_RLM_ACTIVE_QUERIES, entries)
  }

  private logConsole(stream: 'stdin' | 'stdout' | 'stderr' | 'system', text: string): void {
    this.emitToRenderer(IPC.EVT_CONSOLE_LOG, {
      id: uuidv4(),
      timestamp: new Date().toISOString(),
      stream,
      // Always sanitize before the text reaches the renderer.
      // Credentials must never appear in the REPL console panel.
      text: sanitizeConsoleText(text),
    })
  }

  // ─── Bridge path resolution ────────────────────────────────────────────────

  private getBridgePath(): string {
    if (is.dev) {
      return join(app.getAppPath(), 'scripts/rlm-bridge.py')
    }
    // In production, only the compiled bytecode is shipped — no raw .py source
    return join(process.resourcesPath, 'scripts/rlm-bridge.pyc')
  }

  // ─── Environment variable construction ────────────────────────────────────

  async buildEnv(
    settings: {
      pythonPath?: string
      rlmPath?: string
      modelId?: string
      region?: string
    } = {}
  ): Promise<Record<string, string>> {
    const env: Record<string, string> = { ...process.env } as Record<string, string>

    // Load AWS credentials from keytar
    try {
      const aws = await CredentialStore.getAwsCredentials()
      if (aws) {
        if (aws.accessKeyId) env['AWS_ACCESS_KEY_ID'] = aws.accessKeyId
        if (aws.secretAccessKey) env['AWS_SECRET_ACCESS_KEY'] = aws.secretAccessKey
        if (aws.sessionToken) env['AWS_SESSION_TOKEN'] = aws.sessionToken
        if (aws.region) {
          env['AWS_DEFAULT_REGION'] = aws.region
          env['AWS_REGION'] = aws.region
        }
        if (aws.profile) env['AWS_PROFILE'] = aws.profile
      }
    } catch (err) {
      log.warn('Could not load AWS credentials:', err)
    }

    // Load API tokens
    try {
      const envVars = await CredentialStore.getAllEnvVars()
      // Merge token env vars (AWS already loaded above, skip duplicates)
      for (const [key, value] of Object.entries(envVars)) {
        if (!(key in env)) env[key] = value
      }
    } catch (err) {
      log.warn('Could not load API tokens:', err)
    }

    // MCP secrets — injected as MIRA_MCP_{SAFE_SERVER_ID}_{KEY_NAME}
    // Each MCP server subprocess only gets its own secrets via a filtered env.
    try {
      const mcpEnvVars = await CredentialStore.getAllMcpEnvVarsForBridge()
      for (const [key, value] of Object.entries(mcpEnvVars)) {
        env[key] = value
      }
    } catch (err) {
      log.warn('Could not load MCP secrets:', err)
    }

    // Bundled rlm_context — always point the bridge to the resources directory
    const rlmContextDir = is.dev
      ? join(app.getAppPath(), 'resources') // dev: mira-app/resources/ contains rlm_context/
      : process.resourcesPath // prod: Contents/Resources/ contains rlm_context/
    env['RLM_CONTEXT_PATH'] = rlmContextDir

    // Legacy RLM_PATH override (user can still set a custom path in settings)
    if (settings.rlmPath) env['RLM_PATH'] = settings.rlmPath

    // Model overrides
    if (settings.modelId) env['BEDROCK_MODEL_ID'] = settings.modelId
    if (settings.region) env['AWS_DEFAULT_REGION'] = settings.region

    return env
  }

  // ─── Python venv bootstrap ────────────────────────────────────────────────

  private getVenvPython(): string {
    const venvPath = join(app.getPath('userData'), 'mira-venv')
    return process.platform === 'win32'
      ? join(venvPath, 'Scripts', 'python.exe')
      : join(venvPath, 'bin', 'python3')
  }

  private getBundledPython(): string {
    if (is.dev) {
      // In dev, use the bundled interpreter if the developer ran `npm run download-python`.
      // Otherwise fall back to system python3 (dev uses raw .py files, no version constraint).
      const devBundled =
        process.platform === 'win32'
          ? join(app.getAppPath(), 'bundled-python', 'python.exe')
          : join(app.getAppPath(), 'bundled-python', 'bin', 'python3')
      if (existsSync(devBundled)) return devBundled
      return process.platform === 'win32' ? 'python' : 'python3'
    }
    // Production: bundled interpreter is always present in Contents/Resources/python/
    // It is the same binary used at build time to compile the .pyc files,
    // so the magic number is guaranteed to match.
    return process.platform === 'win32'
      ? join(process.resourcesPath, 'python', 'python.exe')
      : join(process.resourcesPath, 'python', 'bin', 'python3')
  }

  private runProcess(cmd: string, args: string[]): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      p.stdout?.on('data', (d: Buffer) => this.logConsole('system', d.toString()))
      p.stderr?.on('data', (d: Buffer) => this.logConsole('system', d.toString()))
      p.on('error', reject)
      p.on('close', (code) => {
        if (code === 0) resolve()
        else reject(new Error(`Process '${cmd}' exited with code ${code}`))
      })
    })
  }

  private async bootstrapVenv(): Promise<string> {
    const venvPath = join(app.getPath('userData'), 'mira-venv')
    const venvPython = this.getVenvPython()
    const marker = join(venvPath, '.mira-installed')

    // existsSync follows symlinks — returns false when the symlink target is
    // missing (e.g. packaged-app Python after the .app was deleted / updated).
    const venvBroken = existsSync(marker) && !existsSync(venvPython)
    if (venvBroken) {
      log.warn('RLM: venv Python is a broken symlink — forcing venv recreation')
      this.logConsole('system', '⚠️  Python environment is stale (app was updated?). Recreating…')
      // Remove the marker so the block below re-runs
      try {
        rmSync(venvPath, { recursive: true, force: true })
      } catch (e) {
        log.warn('Could not remove stale venv:', e)
      }
    }

    if (!existsSync(marker)) {
      this.setStatus('starting', 'Setting up Python environment…')
      this.logConsole('system', '⚙️  Creating Python virtual environment…')

      // Use the bundled interpreter so the venv Python version is always
      // identical to the Python that compiled the .pyc files at build time.
      const bundledPython = this.getBundledPython()
      log.info(`Bootstrap venv with: ${bundledPython}`)
      await this.runProcess(bundledPython, ['-m', 'venv', '--clear', venvPath])
      this.logConsole('system', `✅  venv created: ${venvPath}`)

      const reqPath = is.dev
        ? join(app.getAppPath(), 'resources', 'requirements.txt')
        : join(process.resourcesPath, 'requirements.txt')

      this.logConsole('system', '📦  Installing Python deps (first run — may take ~60s)…')
      await this.runProcess(venvPython, ['-m', 'pip', 'install', '--upgrade', 'pip', '-q'])
      await this.runProcess(venvPython, ['-m', 'pip', 'install', '-r', reqPath, '-q'])
      this.logConsole('system', '✅  Python dependencies installed')

      writeFileSync(marker, new Date().toISOString(), 'utf-8')
    }

    return venvPython
  }

  // ─── Start ────────────────────────────────────────────────────────────────

  async start(settings?: {
    pythonPath?: string
    rlmPath?: string
    provider?: string
    modelId?: string
    region?: string
    baseUrl?: string
    temperature?: number
    maxTokens?: number
    maxIterations?: number
    maxDepth?: number
    recursiveModelId?: string
  }): Promise<void> {
    if (this.process && !this.process.killed) {
      log.warn('RLM process already running')
      return
    }

    this.isShuttingDown = false
    this.pendingSettings = settings ?? {}
    this.setStatus('starting', 'Starting bridge process…')

    const bridgePath = this.getBridgePath()
    const pythonPath = settings?.pythonPath || (await this.bootstrapVenv())
    const env = await this.buildEnv(settings)

    log.info(`Spawning bridge: ${pythonPath} ${bridgePath}`)
    this.logConsole('system', `Spawning RLM bridge: ${pythonPath} ${bridgePath}`)

    this.process = spawn(pythonPath, [bridgePath], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    this.process.on('error', (err) => {
      log.error('Bridge process error:', err)
      this.logConsole('system', `Process error: ${err.message}`)
      this.handleCrash(`Process error: ${err.message}`)
    })

    this.process.on('exit', (code, signal) => {
      log.warn(`Bridge exited: code=${code} signal=${signal}`)
      this.logConsole('system', `Bridge exited with code=${code} signal=${signal}`)
      if (!this.isShuttingDown) this.handleCrash(`Exited: code=${code}`)
    })

    // Pipe stderr to console panel
    this.process.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      log.debug('[bridge stderr]', text.trim())
      this.logConsole('stderr', text)
    })

    // Parse stdout JSON-Lines
    this.pendingBuffer = ''
    this.process.stdout?.on('data', (chunk: Buffer) => {
      this.pendingBuffer += chunk.toString('utf8')
      const lines = this.pendingBuffer.split('\n')
      this.pendingBuffer = lines.pop() || '' // keep incomplete line in buffer
      for (const line of lines) {
        const trimmed = line.trim()
        if (trimmed) this.handleBridgeMessage(trimmed)
      }
    })

    // Wait for ready signal.
    // NOTE: on bridge_started the handler immediately sends 'init';
    // the bridge responds with 'ready' which resolves this promise.
    await this.waitForReady()
  }

  private waitForReady(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve
      this.readyReject = reject

      this.startupTimer = setTimeout(() => {
        this.readyReject = null
        this.readyResolve = null
        this.setStatus('error', 'Startup timeout — bridge did not respond within 30s')
        reject(new Error('RLM startup timeout'))
      }, RLM_STARTUP_TIMEOUT_MS)
    })
  }

  // ─── Message handling ──────────────────────────────────────────────────────

  private handleBridgeMessage(line: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line)
    } catch (err) {
      log.warn('Bridge sent invalid JSON:', line.slice(0, 200))
      return
    }

    const type = msg.type as string

    // Skip logging high-frequency iteration messages to the REPL console —
    // they fire on every reasoning step and would flood the renderer with an
    // extra IPC event per iteration on top of the actual EVT_RLM_ITERATION.
    // All other message types (final, error, ready, etc.) are still logged.
    if (type !== 'iteration') {
      this.logConsole('stdout', line)
    }

    switch (type) {
      case 'bridge_started':
        log.info('Bridge started. RLM available:', msg.rlm_available)
        if (!msg.rlm_available) {
          this.setStatus('error', `RLM not available: ${msg.import_error}`)
          if (this.startupTimer) {
            clearTimeout(this.startupTimer)
            this.startupTimer = null
          }
          this.readyReject?.(new Error(`RLM not available: ${msg.import_error}`))
          this.readyReject = null
          this.readyResolve = null
        } else {
          // Send init immediately — load credentials async then send
          this.sendInitMessage().catch((err) => log.error('Failed to send init:', err))
        }
        break

      case 'ready':
        log.info('Bridge ready, version:', msg.version)
        if (this.startupTimer) {
          clearTimeout(this.startupTimer)
          this.startupTimer = null
        }
        this.restartCount = 0
        this.setStatus('ready', 'Bridge ready')
        this.readyResolve?.()
        this.readyResolve = null
        this.readyReject = null
        break

      case 'session_start': {
        const queryId = msg.query_id as string
        const sessionId = msg.session_id as string
        if (this.loggingEnabled) {
          const filePath = join(this.logDir, 'rlm', sessionId, `${queryId}.jsonl`)
          const runLogger = new RunLogger({
            filePath,
            sessionId,
            queryId,
            mode: 'rlm',
            enabled: true,
          })
          const inFlight = this.inFlightQueries.get(queryId)
          if (inFlight) inFlight.runLogger = runLogger
          runLogger.append({
            event: 'rlm.session.start',
            model: msg.model,
            backend: msg.backend,
            region: msg.region,
            max_iterations: msg.max_iterations,
            max_depth: msg.max_depth,
            temperature: msg.temperature,
            max_tokens: msg.max_tokens,
            input_text: msg.input_text ?? msg.input_preview,
            input_chars: msg.input_chars,
          })
        }
        break
      }

      case 'iteration': {
        const iterPayload = {
          sessionId: msg.session_id,
          queryId: msg.query_id,
          num: msg.num,
          responsePreview: msg.response_preview ?? '',
          codeBlocks: msg.code_blocks ?? [],
          outputs: msg.outputs ?? [],
          plots: ((msg.plots ?? []) as string[]).map((d: string) => ({
            format: d.trimStart().startsWith('{') ? 'plotly_json' : 'png_base64',
            data: d,
          })),
          hasFinal: msg.has_final ?? false,
          iterationTime: msg.iteration_time ?? 0,
        }
        this.emitToRenderer(IPC.EVT_RLM_ITERATION, iterPayload)
        this.inFlightQueries.get(msg.query_id as string)?.runLogger?.append({
          event: 'rlm.iteration',
          iteration_num: msg.num,
          iteration_time_s: msg.iteration_time ?? 0,
          code_blocks: Array.isArray(msg.code_blocks) ? (msg.code_blocks as unknown[]).length : 0,
          outputs_count: Array.isArray(msg.outputs) ? (msg.outputs as unknown[]).length : 0,
          has_final: msg.has_final ?? false,
          response_preview: ((msg.response_preview as string) ?? '').slice(0, 300),
        })
        break
      }

      case 'final': {
        // usage from bridge is { modelName: { input_tokens, output_tokens, calls } }
        // Flatten to a single {inputTokens, outputTokens} by summing all models.
        const rawUsage = (msg.usage ?? {}) as Record<
          string,
          { input_tokens?: number; output_tokens?: number }
        >
        let inputTokens = 0
        let outputTokens = 0
        for (const m of Object.values(rawUsage)) {
          inputTokens += m.input_tokens ?? 0
          outputTokens += m.output_tokens ?? 0
        }
        const userInput = this.inFlightInputs.get(msg.query_id as string) ?? ''
        const inFlightEntry = this.inFlightQueries.get(msg.query_id as string)
        const finalPayload = {
          sessionId: msg.session_id as string,
          queryId: msg.query_id as string,
          content: msg.content as string,
          usage: inputTokens + outputTokens > 0 ? { inputTokens, outputTokens } : undefined,
          executionTime: (msg.execution_time ?? 0) as number,
          iterations: (msg.iterations ?? 0) as number,
          model: (msg.model ?? '') as string,
          inputMessage: userInput,
          workflowStepOrder: inFlightEntry?.workflowStepOrder,
        }
        const evalMode = inFlightEntry?.evalMode ?? 'chat'
        const runId = this.evalCapture?.capture(finalPayload, evalMode)
        // REQ-13: Write JSONL history file for LLM judge context
        if (runId) {
          void this.evalCapture?.writeHistoryFile(runId, [
            { role: 'user', content: userInput },
            { role: 'assistant', content: msg.content as string },
          ])
        }
        inFlightEntry?.runLogger?.append({
          event: 'rlm.session.end',
          model: finalPayload.model,
          total_iterations: finalPayload.iterations,
          execution_time_s: finalPayload.executionTime,
          usage: finalPayload.usage
            ? {
                input_tokens: finalPayload.usage.inputTokens,
                output_tokens: finalPayload.usage.outputTokens,
              }
            : null,
          output_chars: (finalPayload.content ?? '').length,
          output_text: finalPayload.content ?? '',
          workflow_step: inFlightEntry?.workflowStepOrder ?? null,
        })
        inFlightEntry?.runLogger?.close()
        this.inFlightInputs.delete(msg.query_id as string)
        this.emitToRenderer(IPC.EVT_RLM_FINAL, finalPayload)

        // Usage tracking (fire-and-forget, never blocks)
        if (finalPayload.usage) {
          const feature = inFlightEntry?.evalMode === 'workflow' ? 'workflow' : 'chat'
          getUsageTracker().record({
            feature,
            sessionId: finalPayload.sessionId,
            provider:
              ((this.pendingSettings as Record<string, unknown>)?.provider as string) || 'bedrock',
            modelId: finalPayload.model || 'unknown',
            inputTokens: finalPayload.usage.inputTokens,
            outputTokens: finalPayload.usage.outputTokens,
            latencyMs: Math.round((finalPayload.executionTime || 0) * 1000),
          })
        }

        this.cancelHooks.delete(msg.query_id as string)
        this.inFlightQueries.delete(msg.query_id as string)
        this.emitActiveQueries()
        break
      }

      case 'error': {
        const errPayload = {
          sessionId: msg.session_id,
          queryId: msg.query_id,
          error: msg.message,
          code: msg.code,
        }
        log.error('RLM error:', msg.message)
        const errInFlight = this.inFlightQueries.get(msg.query_id as string)
        errInFlight?.runLogger?.append({
          event: 'rlm.error',
          error_msg: msg.message,
          error_code: msg.code,
        })
        errInFlight?.runLogger?.close()
        this.emitToRenderer(IPC.EVT_RLM_ERROR, errPayload)
        this.cancelHooks.delete(msg.query_id as string)
        this.inFlightQueries.delete(msg.query_id as string)
        this.inFlightInputs.delete(msg.query_id as string)
        this.emitActiveQueries()
        break
      }

      case 'warning': {
        const warnPayload = {
          sessionId: msg.session_id,
          queryId: msg.query_id,
          message: msg.message,
        }
        this.emitToRenderer(IPC.EVT_RLM_WARNING, warnPayload)
        break
      }

      case 'pong':
        log.debug('Bridge pong')
        break

      case 'session_reset':
        log.info('Session reset confirmed:', msg.session_id)
        break

      case 'shutdown_ack':
        log.info('Bridge acknowledged shutdown')
        break

      case 'mcp_init_ack':
        log.debug('Bridge acknowledged mcp_init')
        break

      case 'mcp_tools_ready': {
        const toolCount = Array.isArray(msg.tools) ? (msg.tools as unknown[]).length : 0
        log.info(`MCP tools ready for session ${msg.session_id}: ${toolCount} tools`)
        this.emitToRenderer(IPC.EVT_MCP_STATUS_CHANGE, {
          serverId: 'session',
          status: 'connected',
          toolCount,
          tools: msg.tools,
        })
        break
      }

      case 'mcp_server_error': {
        log.warn(`MCP server error [${msg.server_id}]: ${msg.error}`)
        this.emitToRenderer(IPC.EVT_MCP_STATUS_CHANGE, {
          serverId: msg.server_id as string,
          status: 'error',
          error: msg.error as string,
        })
        break
      }

      case 'citation_verification':
        this.emitToRenderer(IPC.EVT_NAE_CITATION_VERIFICATION, {
          sessionId: msg.session_id as string,
          queryId: msg.query_id as string,
          totalCitations: (msg.total_citations as number) ?? 0,
          verified: (msg.verified as number) ?? 0,
          unverified: (msg.unverified as number) ?? 0,
          verificationRate: (msg.verification_rate as number) ?? 0,
          details: ((msg.details as any[]) ?? []).map((d: any) => ({
            citationId: d.citation_id ?? '',
            claimText: d.claim_text ?? '',
            score: d.score ?? 0,
            verified: d.verified ?? false,
            reason: d.reason ?? '',
          })),
        })
        break

      case 'workflow_step_complete': {
        const stepPayload = {
          sessionId: msg.session_id as string,
          queryId: msg.query_id as string,
          stepId: msg.step_id as string,
          stepOrder: msg.step_order as number,
          output: msg.output as string,
          outputFormat: msg.output_format as string,
        }
        log.info(
          `Workflow step ${stepPayload.stepOrder} complete for session ${stepPayload.sessionId}`
        )
        // Emit to renderer for UI progress update
        this.emitToRenderer(IPC.EVT_WORKFLOW_STEP_COMPLETE, stepPayload)
        // Call orchestration callback — handles DB advance + auto-firing next step
        if (this.workflowStepCallback) {
          this.workflowStepCallback(stepPayload)
        }
        break
      }

      default:
        log.debug('Unknown bridge message type:', type)
    }
  }

  // ─── Send to bridge ────────────────────────────────────────────────────────

  sendToBridge(msg: Record<string, unknown>): void {
    if (!this.process?.stdin?.writable) {
      log.warn('Cannot send to bridge — stdin not writable')
      return
    }
    const line = JSON.stringify(msg) + '\n'
    // For 'init' messages strip all credential fields before displaying —
    // only show the non-sensitive configuration values.
    if (msg.type === 'init') {
      const safe = {
        type: 'init',
        provider: msg.provider,
        model_id: msg.model_id,
        region: msg.region,
        base_url: msg.base_url,
        temperature: msg.temperature,
        max_tokens: msg.max_tokens,
        max_iterations: msg.max_iterations,
        max_depth: msg.max_depth,
        recursive_model_id: msg.recursive_model_id,
        api_key: msg.api_key ? '[REDACTED]' : null,
      }
      this.logConsole('stdin', JSON.stringify(safe))
    } else if (msg.type === 'mcp_init') {
      // Only log server IDs and header key names — never header values
      const safeHeaders: Record<string, string[]> = {}
      for (const [serverId, headers] of Object.entries(
        (msg.header_secrets ?? {}) as Record<string, Record<string, string>>
      )) {
        safeHeaders[serverId] = Object.keys(headers)
      }
      this.logConsole(
        'stdin',
        JSON.stringify({ type: 'mcp_init', header_secret_keys: safeHeaders })
      )
    } else {
      this.logConsole('stdin', sanitizeMsgForConsole(msg))
    }
    this.process.stdin.write(line, 'utf8')
  }

  /**
   * Build and send the 'init' message to the bridge.
   * Loads AWS credentials and provider-specific API keys from the credential store
   * and embeds them so the bridge can set os.environ — making them available to
   * provider SDKs regardless of what was in the process env at spawn time.
   */
  private async sendInitMessage(): Promise<void> {
    const s = this.pendingSettings
    const provider = s?.provider || 'bedrock'
    const aws = await CredentialStore.getAwsCredentials()

    // Load provider-specific API key from the token store
    let apiKey: string | null = null
    if (provider === 'anthropic' || provider === 'openai') {
      try {
        const envVars = await CredentialStore.getAllEnvVars()
        const keyName = provider === 'anthropic' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY'
        apiKey = envVars[keyName] || null
      } catch (err) {
        log.warn(`Could not load ${provider} API key:`, err)
      }
    }

    log.debug(
      'sendInitMessage: provider:',
      provider,
      'API key present:',
      !!apiKey,
      'AWS key present:',
      !!aws?.accessKeyId
    )
    this.sendToBridge({
      type: 'init',
      provider,
      model_id: s?.modelId || 'eu.anthropic.claude-sonnet-4-20250514-v1:0',
      api_key: apiKey,
      base_url: s?.baseUrl || null,
      region: s?.region || aws?.region || 'eu-west-1',
      temperature: s?.temperature ?? 0.7,
      max_tokens: s?.maxTokens ?? 4096,
      max_iterations: s?.maxIterations ?? 30,
      max_depth: s?.maxDepth ?? 1,
      recursive_model_id: s?.recursiveModelId || null,
      // Embed AWS credentials so bridge can set os.environ (needed for Bedrock)
      aws_access_key_id: aws?.accessKeyId || null,
      aws_secret_access_key: aws?.secretAccessKey || null,
      aws_session_token: aws?.sessionToken || null,
      aws_region: aws?.region || s?.region || 'eu-west-1',
    })

    // Send MCP header secrets (env secrets are already in process.env via buildEnv)
    try {
      const headerSecrets = await CredentialStore.getMcpHeaderSecretsForBridge()
      // Log sanitized version (server IDs and key names only — no values)
      const sanitizedHeaders: Record<string, string[]> = {}
      for (const [serverId, headers] of Object.entries(headerSecrets)) {
        sanitizedHeaders[serverId] = Object.keys(headers)
      }
      log.debug('Sending mcp_init with header secret keys:', sanitizedHeaders)
      this.sendToBridge({
        type: 'mcp_init',
        header_secrets: headerSecrets,
      })
    } catch (err) {
      log.warn('Could not load MCP header secrets:', err)
    }
  }

  /**
   * Re-send the init message to the already-running bridge with fresh
   * credentials. Call this after credentials are saved or cleared so
   * the bridge picks up changes without a full restart.
   */
  async updateCredentials(): Promise<void> {
    if (this.status !== 'ready' && this.status !== 'busy') {
      log.debug('updateCredentials: bridge not ready, skipping live update')
      return
    }
    log.info('Sending credential update to bridge…')
    await this.sendInitMessage()
  }

  // ─── Public query API ──────────────────────────────────────────────────────

  sendQuery(
    sessionId: string,
    queryId: string,
    query: string,
    context?: string,
    mcpServers?: McpServerConfig[],
    skillInstructions?: string,
    skillModelOverrides?: Record<string, unknown>,
    /** Absolute file paths for documents that should be read on-demand in the REPL
     *  (e.g. large CSVs) rather than having their content loaded into the context window.
     *  Injected as `file_path` / `file_paths` REPL variables. */
    largeDocumentPaths?: string[],
    workflowStep?: {
      id: string
      stepOrder: number
      name: string
      promptTemplate: string
      outputFormat: string
    },
    workflowPrevOutput?: string
  ): void {
    if (this.status !== 'ready' && this.status !== 'busy') {
      this.emitToRenderer(IPC.EVT_RLM_ERROR, {
        sessionId,
        queryId,
        error: `RLM is not ready (status: ${this.status}). Please check settings.`,
        code: 'NOT_READY',
      })
      return
    }
    // Register cancel hook — sends 'cancel' to bridge which signals the thread
    this.cancelHooks.set(queryId, () => {
      this.sendToBridge({ type: 'cancel', query_id: queryId })
    })
    // Track for active-queries events, cancellation, and eval mode capture.
    // Mode is derived here where workflowStep / skillInstructions are in scope.
    let evalMode: 'chat' | 'skill' | 'workflow' = 'chat'
    if (workflowStep) evalMode = 'workflow'
    else if (skillInstructions) evalMode = 'skill'
    this.inFlightQueries.set(queryId, {
      sessionId,
      evalMode,
      workflowStepOrder: workflowStep?.stepOrder,
      runLogger: null, // populated on session_start bridge message
    })
    this.inFlightInputs.set(queryId, query)
    this.emitActiveQueries()
    this.sendToBridge({
      type: 'query',
      session_id: sessionId,
      query_id: queryId,
      query,
      context,
      mcp_servers: mcpServers ?? [],
      skill_instructions: skillInstructions,
      skill_model_overrides: skillModelOverrides,
      large_document_paths:
        largeDocumentPaths && largeDocumentPaths.length > 0 ? largeDocumentPaths : undefined,
      workflow_step: workflowStep,
      workflow_prev_output: workflowPrevOutput,
    })
  }

  cancelQuery(queryId: string): void {
    const hook = this.cancelHooks.get(queryId)
    if (hook) {
      hook()
      this.cancelHooks.delete(queryId)
    }
    this.inFlightInputs.delete(queryId)
  }

  resetSession(sessionId: string): void {
    this.sendToBridge({ type: 'reset_session', session_id: sessionId })
  }

  ping(): void {
    this.sendToBridge({ type: 'ping' })
  }

  // ─── Re-initialize (after credential/settings change) ─────────────────────

  async reinitialize(settings?: Parameters<RLMManager['start']>[0]): Promise<void> {
    await this.shutdown()
    this.restartCount = 0
    await this.start(settings)
  }

  // ─── Crash recovery ────────────────────────────────────────────────────────

  private handleCrash(reason: string): void {
    if (this.isShuttingDown) return

    // Reject startup promise if still waiting
    if (this.readyReject) {
      this.readyReject(new Error(reason))
      this.readyResolve = null
      this.readyReject = null
    }

    if (this.restartCount >= RLM_MAX_RESTARTS) {
      this.setStatus(
        'crashed-max-retries',
        `Max restarts (${RLM_MAX_RESTARTS}) reached. Manual restart required.`
      )
      return
    }

    const delay =
      RLM_RESTART_BACKOFF_MS[Math.min(this.restartCount, RLM_RESTART_BACKOFF_MS.length - 1)]
    this.restartCount++
    this.setStatus(
      'restarting',
      `Restarting in ${delay / 1000}s (attempt ${this.restartCount}/${RLM_MAX_RESTARTS})…`
    )
    log.info(`Scheduling bridge restart in ${delay}ms (attempt ${this.restartCount})`)

    this.restartTimer = setTimeout(() => {
      this.start().catch((err) => log.error('Restart failed:', err))
    }, delay)
  }

  // ─── Graceful shutdown ─────────────────────────────────────────────────────

  /** Synchronously clear all pending timers to allow the process to exit. */
  clearTimers(): void {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
  }

  async shutdown(): Promise<void> {
    this.isShuttingDown = true
    if (this.restartTimer) {
      clearTimeout(this.restartTimer)
      this.restartTimer = null
    }
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }

    if (!this.process || this.process.killed) {
      this.setStatus('not-started')
      return
    }

    this.setStatus('not-started', 'Shutting down…')

    // Try graceful shutdown — bridge may already be dead from SIGINT
    try {
      if (this.process?.stdin?.writable) {
        this.process.stdin.once('error', () => {}) // swallow broken pipe
        this.process.stdin.write(JSON.stringify({ type: 'shutdown' }) + '\n', 'utf8')
      }
    } catch {
      /* bridge stdin may already be closed */
    }

    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        log.warn('Shutdown timeout — force killing bridge')
        try {
          this.process?.kill('SIGKILL')
        } catch {
          /* already dead */
        }
        resolve()
      }, RLM_SHUTDOWN_TIMEOUT_MS)

      this.process?.on('exit', () => {
        clearTimeout(timeout)
        resolve()
      })

      // If process is already dead, resolve immediately
      if (this.process?.killed || this.process?.exitCode !== null) {
        clearTimeout(timeout)
        resolve()
      }
    })

    this.process = null
    log.info('Bridge shutdown complete')
  }

  /** Returns the number of queries currently in-flight across all sessions. */
  inFlightCount(): number {
    return this.inFlightQueries.size
  }

  isRunning(): boolean {
    return this.status === 'ready' || this.status === 'busy'
  }
}
