/**
 * NAE Process Manager.
 *
 * Spawns and manages the Python bridge process (`scripts/nae-bridge.py`).
 * Mirrors RLMManager property-for-property and method-for-method.
 * All differences are: package name (nae_context), env var (NAE_CONTEXT_PATH),
 * IPC prefix (nae:), status type (NativeAgentStatus), bridge file (nae-bridge.py).
 *
 * RLM code is NEVER touched — this class is additive only.
 */

import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, writeFileSync, rmSync, readdirSync, mkdirSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { app, type BrowserWindow } from 'electron'
import { is } from '@electron-toolkit/utils'
import log from 'electron-log'
import { v4 as uuidv4 } from 'uuid'
import { RunLogger } from './run-logger'

import type { NativeAgentStatus, NativeAgentStatusInfo } from '../shared/types'
import type { McpServerConfig } from '../shared/mcp-types'
import type { DatabaseManager } from './db'
import {
  NAE_STARTUP_TIMEOUT_MS,
  NAE_SHUTDOWN_TIMEOUT_MS,
  NAE_RESTART_BACKOFF_MS,
  NAE_MAX_RESTARTS,
  IPC,
} from '../shared/constants'
import { CredentialStore } from './credential-store'
import type { EvalCapture } from './eval-capture'
import { getUsageTracker } from './usage-tracker'

// ─── Console sanitization (same as RLMManager) ───────────────────────────────

const CREDENTIAL_KEYS = new Set([
  'aws_access_key_id',
  'aws_secret_access_key',
  'aws_session_token',
  'openai_api_key',
  'anthropic_api_key',
  'accessKeyId',
  'secretAccessKey',
  'sessionToken',
  'api_key',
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
            /([?&][^=\s]+)=([^&\s]+)/g,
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
    /"(aws_access_key_id|aws_secret_access_key|aws_session_token|openai_api_key|anthropic_api_key)"\s*:\s*"[^"]*"/gi,
    '"$1":"[REDACTED]"',
  ],
  [/(aws_access_key_id|aws_secret_access_key|aws_session_token)\s*[=:]\s*\S+/gi, '$1=[REDACTED]'],
  [/MIRA_MCP_[A-Z0-9_]+=\S*/g, 'MIRA_MCP_[REDACTED]=[REDACTED]'],
  [/([?&][^=\s"&]+)=[^&\s"]+/g, '$1=[REDACTED]'],
]

function sanitizeConsoleText(text: string): string {
  let out = text
  for (const [pattern, replacement] of CONSOLE_TEXT_REDACT) {
    out = out.replace(pattern, replacement)
  }
  return out
}

// ─────────────────────────────────────────────────────────────────────────────

/** Safely extract a string from an unknown JSON field. */
function asStr(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback
}

export class NAEManager {
  private process: ChildProcess | null = null
  private readonly mainWindow: BrowserWindow
  private readonly db: DatabaseManager
  private status: NativeAgentStatus = 'not-started'
  private statusMessage = ''
  private restartCount = 0
  private restartTimer: NodeJS.Timeout | null = null
  private startupTimer: NodeJS.Timeout | null = null
  isShuttingDown = false
  private readyResolve: (() => void) | null = null
  private readyReject: ((err: Error) => void) | null = null
  private pendingBuffer = ''
  private pendingSettings: Parameters<NAEManager['start']>[0] = {}
  /** Messages queued while the bridge is starting up — flushed once 'ready' fires. */
  private readonly pendingMessages: string[] = []

  /** Sessions the current bridge process has already seen. Resume metadata
   * (task_state / conversation_summary) is only sent on the first query per
   * session per bridge lifetime; subsequent live turns reuse in-memory state. */
  private readonly bridgeSessions = new Set<string>()

  private readonly cancelHooks = new Map<string, () => void>()

  private readonly inFlightQueries = new Map<
    string,
    {
      sessionId: string
      evalMode: 'chat' | 'skill' | 'workflow'
      workflowStepOrder?: number
      runLogger: RunLogger | null
    }
  >()

  private readonly inFlightInputs = new Map<string, string>()
  /** Maps opaque fileId → absolute local path. absPath never crosses the IPC boundary. */
  private readonly fileRegistry = new Map<string, string>()
  private evalCapture: EvalCapture | null = null

  // Structured run logging
  private loggingEnabled = false
  private readonly logDir: string

  setLoggingEnabled(enabled: boolean): void {
    this.loggingEnabled = enabled
  }

  /** Resolve an opaque fileId to its absolute path (main-process only).
   *  Falls back to scanning userData/generated-files/ so files survive app restarts. */
  resolveFileId(fileId: string): string | undefined {
    const cached = this.fileRegistry.get(fileId)
    if (cached) return cached
    // Post-restart: scan persistent storage for any file whose stem matches this fileId.
    const filesDir = join(app.getPath('userData'), 'generated-files')
    try {
      for (const entry of readdirSync(filesDir)) {
        // Match <fileId>.<ext> — skip companion files like <fileId>.preview.html
        const dot = entry.indexOf('.')
        if (dot === -1) continue
        const stem = entry.slice(0, dot)
        const ext = entry.slice(dot + 1)
        if (stem === fileId && !ext.includes('.')) {
          const candidate = join(filesDir, entry)
          this.fileRegistry.set(fileId, candidate)
          return candidate
        }
      }
    } catch {
      // filesDir doesn't exist yet — no files persisted
    }
    return undefined
  }

  setEvalCapture(capture: EvalCapture): void {
    this.evalCapture = capture
  }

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

  /** Per-session final-message hooks — registered externally, called once then removed. */
  private readonly finalMessageHooks = new Map<
    string,
    (payload: { sessionId: string; queryId: string; content: string }) => void
  >()

  /** Per-session task-state callbacks — invoked when the bridge returns task_state. */
  private readonly taskStateCallbacks = new Map<
    string,
    (sessionId: string, taskState: Record<string, unknown>) => void
  >()

  registerFinalHook(
    sessionId: string,
    cb: (payload: { sessionId: string; queryId: string; content: string }) => void
  ): void {
    this.finalMessageHooks.set(sessionId, cb)
  }

  constructor(mainWindow: BrowserWindow, db: DatabaseManager) {
    this.mainWindow = mainWindow
    this.db = db
    this.logDir = join(app.getPath('userData'), 'logs')
  }

  // ─── Status ───────────────────────────────────────────────────────────────

  getStatus(): NativeAgentStatusInfo {
    return {
      status: this.status,
      error: this.statusMessage || undefined,
      pid: this.process?.pid,
      restartCount: this.restartCount,
    }
  }

  private setStatus(status: NativeAgentStatus, message = ''): void {
    this.status = status
    this.statusMessage = message
    this.emitToRenderer(IPC.EVT_NAE_STATUS_CHANGE, this.getStatus())
    log.info(`NAE status: ${status}${message ? ' — ' + message : ''}`)
  }

  private emitToRenderer(channel: string, payload: unknown): void {
    if (this.mainWindow?.webContents && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(channel, payload)
    }
  }

  private emitActiveQueries(): void {
    const entries = Array.from(this.inFlightQueries.entries()).map(([queryId, { sessionId }]) => ({
      queryId,
      sessionId,
    }))
    this.emitToRenderer(IPC.EVT_NAE_ACTIVE_QUERIES, entries)
  }

  private logConsole(stream: 'stdin' | 'stdout' | 'stderr' | 'system', text: string): void {
    this.emitToRenderer(IPC.EVT_CONSOLE_LOG, {
      id: uuidv4(),
      timestamp: new Date().toISOString(),
      stream,
      text: sanitizeConsoleText(text),
    })
  }

  // ─── Bridge path ──────────────────────────────────────────────────────────

  private getBridgePath(): string {
    if (is.dev) {
      return join(app.getAppPath(), 'scripts/nae-bridge.py')
    }
    return join(process.resourcesPath, 'scripts/nae-bridge.pyc')
  }

  // ─── Environment variables ────────────────────────────────────────────────

  async buildEnv(): Promise<Record<string, string>> {
    const env: Record<string, string> = { ...process.env } as Record<string, string>
    await this.loadApiTokens(env)
    await this.loadAwsCredentials(env)
    await this.loadMcpSecrets(env)
    const naeContextDir = is.dev ? join(app.getAppPath(), 'resources') : process.resourcesPath
    env['NAE_CONTEXT_PATH'] = naeContextDir
    return env
  }

  private async loadApiTokens(env: Record<string, string>): Promise<void> {
    try {
      const envVars = await CredentialStore.getAllEnvVars()
      for (const [key, value] of Object.entries(envVars)) {
        if (!(key in env)) env[key] = value
      }
    } catch (err) {
      log.warn('NAEManager: Could not load API tokens:', err)
    }
  }

  private async loadAwsCredentials(env: Record<string, string>): Promise<void> {
    try {
      const aws = await CredentialStore.getAwsCredentials()
      if (aws?.accessKeyId) env['AWS_ACCESS_KEY_ID'] = aws.accessKeyId
      if (aws?.secretAccessKey) env['AWS_SECRET_ACCESS_KEY'] = aws.secretAccessKey
      if (aws?.sessionToken) env['AWS_SESSION_TOKEN'] = aws.sessionToken
      if (aws?.region) {
        env['AWS_DEFAULT_REGION'] = aws.region
        env['AWS_REGION'] = aws.region
      }
    } catch (err) {
      log.warn('NAEManager: Could not load AWS credentials:', err)
    }
  }

  private async loadMcpSecrets(env: Record<string, string>): Promise<void> {
    try {
      const mcpEnvVars = await CredentialStore.getAllMcpEnvVarsForBridge()
      for (const [key, value] of Object.entries(mcpEnvVars)) {
        env[key] = value
      }
    } catch (err) {
      log.warn('NAEManager: Could not load MCP secrets:', err)
    }
  }

  // ─── Python venv bootstrap (shared with RLMManager via same marker) ───────

  private getVenvPython(): string {
    const venvPath = join(app.getPath('userData'), 'mira-venv')
    return process.platform === 'win32'
      ? join(venvPath, 'Scripts', 'python.exe')
      : join(venvPath, 'bin', 'python3')
  }

  private getBundledPython(): string {
    if (is.dev) {
      const devBundled =
        process.platform === 'win32'
          ? join(app.getAppPath(), 'bundled-python', 'python.exe')
          : join(app.getAppPath(), 'bundled-python', 'bin', 'python3')
      if (existsSync(devBundled)) return devBundled
      return process.platform === 'win32' ? 'python' : 'python3'
    }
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
      log.warn('NAE: venv Python is a broken symlink — forcing venv recreation')
      this.logConsole('system', '⚠️  Python environment is stale (app was updated?). Recreating…')
      try {
        rmSync(venvPath, { recursive: true, force: true })
      } catch (e) {
        log.warn('Could not remove stale venv:', e)
      }
    }

    // Reuse existing venv if already set up by RLMManager
    if (!existsSync(marker)) {
      this.setStatus('starting', 'Setting up Python environment…')
      this.logConsole('system', '⚙️  Creating Python virtual environment (NAE)…')
      const bundledPython = this.getBundledPython()
      await this.runProcess(bundledPython, ['-m', 'venv', '--clear', venvPath])

      const reqPath = is.dev
        ? join(app.getAppPath(), 'resources', 'requirements.txt')
        : join(process.resourcesPath, 'requirements.txt')

      this.logConsole('system', '📦  Installing Python deps…')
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
    provider?: string
    modelId?: string
    baseUrl?: string
    contextBudgetCeiling?: number
    outputReserve?: number
    maxOutputTokens?: number
    compactionWarnThreshold?: number
    maxSubAgents?: number
    subAgentParallelism?: number
    mcpToolTimeout?: number
  }): Promise<void> {
    if (this.process && !this.process.killed) {
      log.warn('NAE process already running')
      return
    }

    this.isShuttingDown = false
    this.pendingSettings = settings ?? {}
    this.setStatus('starting', 'Starting NAE bridge…')

    const bridgePath = this.getBridgePath()
    const pythonPath = settings?.pythonPath || (await this.bootstrapVenv())
    const env = await this.buildEnv()

    log.info(`Spawning NAE bridge: ${pythonPath} ${bridgePath}`)
    this.logConsole('system', `Spawning NAE bridge: ${pythonPath} ${bridgePath}`)

    this.process = spawn(pythonPath, [bridgePath], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    this.process.on('error', (err) => {
      log.error('NAE bridge error:', err)
      this.logConsole('system', `NAE process error: ${err.message}`)
      this.handleCrash(`Process error: ${err.message}`)
    })

    this.process.on('exit', (code, signal) => {
      log.warn(`NAE bridge exited: code=${code} signal=${signal}`)
      this.logConsole('system', `NAE bridge exited code=${code} signal=${signal}`)
      if (!this.isShuttingDown) this.handleCrash(`Exited: code=${code}`)
    })

    this.process.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      log.debug('[nae-bridge stderr]', text.trim())
      this.logConsole('stderr', text)
    })

    this.pendingBuffer = ''
    this.process.stdout?.on('data', (chunk: Buffer) => {
      this.pendingBuffer += chunk.toString('utf8')
      const lines = this.pendingBuffer.split('\n')
      this.pendingBuffer = lines.pop() || ''
      for (const line of lines) {
        const trimmed = line.trim()
        if (trimmed) this.handleBridgeMessage(trimmed)
      }
    })

    await this.waitForReady()
  }

  private waitForReady(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.readyResolve = resolve
      this.readyReject = reject

      this.startupTimer = setTimeout(() => {
        this.readyReject = null
        this.readyResolve = null
        this.setStatus('error', 'NAE startup timeout — bridge did not respond within 30s')
        reject(new Error('NAE startup timeout'))
      }, NAE_STARTUP_TIMEOUT_MS)
    })
  }

  // ─── Message handling ─────────────────────────────────────────────────────

  private handleBridgeMessage(line: string): void {
    let msg: Record<string, unknown>
    try {
      msg = JSON.parse(line)
    } catch {
      log.warn('NAE bridge sent invalid JSON:', line.slice(0, 200))
      return
    }
    const type = msg.type as string
    if (type !== 'chunk') this.logConsole('stdout', line)
    this.dispatchBridgeMessage(type, msg)
  }

  private dispatchBridgeMessage(type: string, msg: Record<string, unknown>): void {
    switch (type) {
      case 'bridge_started':
        return this.handleBridgeStarted(msg)
      case 'ready':
        return this.handleBridgeReady(msg)
      case 'final':
        return this.handleFinalMessage(msg)
      case 'error':
        return this.handleErrorMessage(msg)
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
      case 'mcp_tools_ready':
      case 'mcp_server_error':
        return this.handleMcpEvent(type, msg)
      case 'workflow_step_complete':
        return this.handleWorkflowStep(msg)
      case 'chunk':
        this.emitToRenderer(IPC.EVT_NAE_CHUNK, {
          sessionId: msg.session_id,
          queryId: msg.query_id,
          text: msg.text ?? '',
        })
        break
      case 'status': {
        this.emitToRenderer(IPC.EVT_NAE_STATUS, {
          sessionId: msg.session_id,
          queryId: msg.query_id,
          status: msg.status,
          tokenBudget: msg.token_budget ?? null,
          metadata: msg.metadata ?? null,
        })
        // Log token budget snapshots when present
        if (msg.token_budget) {
          const budget = msg.token_budget as Record<string, unknown>
          const used = (budget.used as number) ?? 0
          const ceiling = (budget.ceiling as number) ?? 1
          this.inFlightQueries.get(msg.query_id as string)?.runLogger?.append({
            event: 'nae.token_budget',
            status: msg.status,
            budget: {
              used,
              ceiling,
              reserve: budget.reserve ?? 0,
              pct_used: Math.round((used / ceiling) * 1000) / 10,
            },
          })
        }
        break
      }
      case 'tool_call':
        this.emitToRenderer(IPC.EVT_NAE_TOOL_CALL, {
          sessionId: msg.session_id,
          queryId: msg.query_id,
          toolName: msg.tool_name,
          toolInput: msg.tool_input,
          agentIndex: msg.agent_index ?? null,
          taskId: msg.task_id ?? null,
        })
        this.inFlightQueries.get(msg.query_id as string)?.runLogger?.append({
          event: 'nae.tool_call',
          tool_name: msg.tool_name,
          agent_index: msg.agent_index ?? null,
          task_id: msg.task_id ?? null,
          input_text: JSON.stringify(msg.tool_input ?? {}),
        })
        break
      case 'tool_result': {
        this.emitToRenderer(IPC.EVT_NAE_TOOL_RESULT, {
          sessionId: msg.session_id,
          queryId: msg.query_id,
          toolName: msg.tool_name,
          result: msg.result,
          agentIndex: msg.agent_index ?? null,
          taskId: msg.task_id ?? null,
        })
        const toolResult = msg.result
        const resultStr =
          typeof toolResult === 'string' ? toolResult : JSON.stringify(toolResult ?? '')
        let resultType: string
        if (msg.is_error) {
          resultType = 'error'
        } else if (typeof toolResult === 'string') {
          resultType = 'string'
        } else if (Array.isArray(toolResult)) {
          resultType = 'list'
        } else if (typeof toolResult === 'object') {
          resultType = 'dict'
        } else {
          resultType = 'string'
        }
        this.inFlightQueries.get(msg.query_id as string)?.runLogger?.append({
          event: 'nae.tool_result',
          tool_name: msg.tool_name,
          agent_index: msg.agent_index ?? null,
          task_id: msg.task_id ?? null,
          result_type: resultType,
          result_chars: resultStr.length,
          result_text: resultStr,
          is_error: msg.is_error ?? false,
        })
        break
      }
      case 'plot':
        this.emitToRenderer(IPC.EVT_NAE_PLOT, {
          sessionId: msg.session_id,
          queryId: msg.query_id,
          format: msg.format,
          data: msg.data,
        })
        break
      case 'file_ready': {
        // Assign an opaque ID — absPath never crosses the IPC boundary.
        const fileId = uuidv4()
        const srcPath = typeof msg.abs_path === 'string' ? msg.abs_path : ''
        const fileType = typeof msg.file_type === 'string' ? msg.file_type : ''

        // Pre-register using the original temp path so the file can be served
        // immediately — before the background copy to permanent storage completes.
        if (srcPath) this.fileRegistry.set(fileId, srcPath)

        // Emit synchronously so the renderer receives this event BEFORE the
        // EVT_NAE_FINAL event that follows in the same Python message stream.
        // Previously the emit was inside an async IIFE (awaiting dynamic imports),
        // which caused a race condition where EVT_NAE_FINAL arrived first and
        // handleNaeFinal captured an empty naeFiles array.
        this.emitToRenderer(IPC.EVT_NAE_FILE_READY, {
          sessionId: msg.session_id,
          queryId: msg.query_id,
          fileType: msg.file_type,
          filename: msg.filename,
          fileId,
          sizeBytes: msg.size_bytes ?? 0,
        })
        this.inFlightQueries.get(msg.query_id as string)?.runLogger?.append({
          event: 'nae.file_ready',
          file_type: msg.file_type,
          filename: msg.filename,
          size_bytes: msg.size_bytes ?? 0,
        })

        // Copy the generated file to userData/generated-files/ in the background
        // so it persists across app restarts without bloating the SQLite DB.
        // PPTX: also pre-render SVG slides → <fileId>.slides.json.
        // XLSX: also copy the companion .preview.html.
        if (srcPath && fileType) {
          const naeFilesDir = join(app.getPath('userData'), 'generated-files')
          mkdirSync(naeFilesDir, { recursive: true })
          const destPath = join(naeFilesDir, `${fileId}.${fileType}`)
          ;(async () => {
            try {
              copyFileSync(srcPath, destPath)
              // Switch registry to permanent path now that the copy is done
              this.fileRegistry.set(fileId, destPath)

              if (fileType === 'xlsx') {
                const htmlSrc = srcPath.replace('.xlsx', '.preview.html')
                if (existsSync(htmlSrc)) {
                  copyFileSync(htmlSrc, join(naeFilesDir, `${fileId}.preview.html`))
                }
              }

              if (fileType === 'pptx') {
                try {
                  const venvPath = join(app.getPath('userData'), 'mira-venv')
                  const venvPython =
                    process.platform === 'win32'
                      ? join(venvPath, 'Scripts', 'python.exe')
                      : join(venvPath, 'bin', 'python3')
                  const python = existsSync(venvPython) ? venvPython : 'python3'
                  const naeContextDir = is.dev
                    ? join(app.getAppPath(), 'resources')
                    : process.resourcesPath

                  const rawJson = await new Promise<string>((resolve, reject) => {
                    const code = [
                      'import sys, json',
                      `sys.path.insert(0, ${JSON.stringify(naeContextDir)})`,
                      'from nae_context.doc_generator import pptx_to_svgs',
                      `result = pptx_to_svgs(${JSON.stringify(destPath)})`,
                      'print(json.dumps(result))',
                    ].join('; ')
                    const proc = spawn(python, ['-c', code], {
                      env: { ...process.env, NAE_CONTEXT_PATH: naeContextDir },
                    })
                    let stdout = ''
                    let stderr = ''
                    const timer = setTimeout(() => {
                      proc.kill()
                      reject(new Error('PPTX render timed out'))
                    }, 60_000)
                    proc.stdout.on('data', (d: Buffer) => {
                      stdout += d.toString()
                    })
                    proc.stderr.on('data', (d: Buffer) => {
                      stderr += d.toString()
                    })
                    proc.on('close', (code) => {
                      clearTimeout(timer)
                      if (code !== 0)
                        reject(new Error(`PPTX render exited ${code}: ${stderr.slice(0, 200)}`))
                      else resolve(stdout.trim())
                    })
                    proc.on('error', (e) => {
                      clearTimeout(timer)
                      reject(e)
                    })
                  })

                  writeFileSync(join(naeFilesDir, `${fileId}.slides.json`), rawJson, 'utf-8')
                } catch (e) {
                  log.warn('[nae-file] PPTX pre-render failed, on-demand fallback will be used:', e)
                }
              }

              log.info(`[nae-file] file persisted: generated-files/${fileId}.${fileType}`)
            } catch (e) {
              log.warn('[nae-file] failed to copy file to persistent storage:', e)
              // Registry already points at srcPath — leave it as the fallback
            }
          })()
        }
        break
      }
      case 'sub_agent':
        this.emitToRenderer(IPC.EVT_NAE_SUB_AGENT, {
          sessionId: msg.session_id,
          queryId: msg.query_id,
          agentIndex: msg.agent_index,
          agentTotal: msg.agent_total,
          subStatus: msg.sub_status,
          taskId: msg.task_id ?? '',
          taskDescription: msg.task_description ?? '',
          taskOutput: msg.task_output ?? '',
        })
        this.inFlightQueries.get(msg.query_id as string)?.runLogger?.append({
          event: 'nae.sub_agent',
          agent_index: msg.agent_index,
          agent_total: msg.agent_total,
          sub_status: msg.sub_status,
          task_id: msg.task_id ?? null,
          task_description: msg.task_description ?? '',
          output_chars: (() => {
            if (msg.sub_status === 'started' || !msg.task_output) return null
            const taskOut =
              typeof msg.task_output === 'string'
                ? msg.task_output
                : JSON.stringify(msg.task_output)
            return taskOut.length
          })(),
          task_output_text: (() => {
            if (msg.sub_status === 'started' || !msg.task_output) return null
            return typeof msg.task_output === 'string'
              ? msg.task_output
              : JSON.stringify(msg.task_output)
          })(),
        })
        break
      case 'agent_plan': {
        const planState = (msg.task_state as Record<string, unknown>) ?? {}
        const planSteps = (planState.plan as Array<Record<string, unknown>>) ?? []
        this.emitToRenderer(IPC.EVT_NAE_AGENT_PLAN, {
          sessionId: msg.session_id,
          queryId: msg.query_id,
          taskId: (planState.task_id as string) ?? '',
          originalGoal: (planState.original_goal as string) ?? '',
          steps: planSteps.map((s) => ({
            id: (s.id as string) ?? '',
            goal: (s.goal as string) ?? '',
            status: (s.status as 'pending' | 'running' | 'completed' | 'error') ?? 'pending',
            dependencies: Array.isArray(s.dependencies) ? (s.dependencies as string[]) : undefined,
          })),
          currentStepIndex: (planState.current_step_index as number) ?? 0,
        })
        break
      }
      case 'agent_state': {
        const stateMeta = (msg.metadata as Record<string, unknown>) ?? {}
        this.emitToRenderer(IPC.EVT_NAE_AGENT_STATE, {
          sessionId: msg.session_id,
          queryId: msg.query_id,
          state: msg.state as string,
          status: msg.status as string,
          stepId: (stateMeta.step_id as string) ?? undefined,
          stepGoal: (stateMeta.step_goal as string) ?? undefined,
          stepIndex: (stateMeta.step_index as number) ?? undefined,
          stepTotal: (stateMeta.step_total as number) ?? undefined,
          decision: (stateMeta.decision as string) ?? undefined,
          explanation: (stateMeta.explanation as string) ?? undefined,
        })
        break
      }
      case 'conversation_summary': {
        const sessionId = asStr(msg.session_id, '')
        const rollingSummary = typeof msg.rolling_summary === 'string' ? msg.rolling_summary : ''
        const recentTurnsJson =
          typeof msg.recent_turns_json === 'string' ? msg.recent_turns_json : '[]'
        if (sessionId) {
          try {
            this.db.saveConversationSummary(sessionId, rollingSummary, recentTurnsJson)
          } catch (e) {
            log.warn(`[nae] Failed to save conversation summary for ${sessionId}:`, e)
          }
        }
        break
      }
      case 'warning':
        this.emitToRenderer(IPC.EVT_NAE_WARNING, {
          sessionId: msg.session_id,
          queryId: msg.query_id,
          message: msg.message,
        })
        this.inFlightQueries.get(msg.query_id as string)?.runLogger?.append({
          event: 'nae.warning',
          message: msg.message,
        })
        break
      case 'pong':
        log.debug('NAE bridge pong')
        break
      case 'session_reset':
        log.info('NAE session reset confirmed:', msg.session_id)
        break
      case 'shutdown_ack':
        log.info('NAE bridge acknowledged shutdown')
        break
      case 'mcp_init_ack':
        log.debug('NAE bridge acknowledged mcp_init')
        break
      default:
        log.debug('Unknown NAE bridge message type:', type)
    }
  }

  private handleBridgeStarted(msg: Record<string, unknown>): void {
    log.info('NAE bridge started. NAE available:', msg.nae_available)
    if (msg.nae_available) {
      this.sendInitMessage().catch((err) => log.error('NAE: Failed to send init:', err))
    } else {
      const importErr = asStr(msg.import_error, 'unknown import error')
      this.setStatus('error', `NAE not available: ${importErr}`)
      if (this.startupTimer) {
        clearTimeout(this.startupTimer)
        this.startupTimer = null
      }
      this.readyReject?.(new Error(`NAE not available: ${importErr}`))
      this.readyReject = null
      this.readyResolve = null
    }
  }

  private handleBridgeReady(msg: Record<string, unknown>): void {
    log.info('NAE bridge ready, version:', msg.version)
    if (this.startupTimer) {
      clearTimeout(this.startupTimer)
      this.startupTimer = null
    }
    this.restartCount = 0
    this.setStatus('ready', 'NAE ready')
    this.readyResolve?.()
    this.readyResolve = null
    this.readyReject = null

    // Flush any messages that arrived while the bridge was starting up
    if (this.pendingMessages.length > 0) {
      log.info(`NAE: flushing ${this.pendingMessages.length} queued message(s) to bridge`)
      for (const line of this.pendingMessages) {
        this.process?.stdin?.write(line, 'utf8')
      }
      this.pendingMessages.length = 0
    }
  }

  private handleFinalMessage(msg: Record<string, unknown>): void {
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
    const queryId = asStr(msg.query_id)
    const sessionId = asStr(msg.session_id)
    const userInput = this.inFlightInputs.get(queryId) ?? ''
    const inFlight = this.inFlightQueries.get(queryId)
    const evalMode = inFlight?.evalMode ?? 'chat'
    const workflowStepOrder = inFlight?.workflowStepOrder

    const taskState = msg.task_state as Record<string, unknown> | undefined
    if (taskState) {
      const cb = this.taskStateCallbacks.get(sessionId)
      if (cb) {
        cb(sessionId, taskState)
      }
    }

    const finalPayload = {
      sessionId,
      queryId,
      content: asStr(msg.content),
      usage: inputTokens + outputTokens > 0 ? { inputTokens, outputTokens } : undefined,
      executionTime: typeof msg.execution_time === 'number' ? msg.execution_time : 0,
      iterations: typeof msg.iterations === 'number' ? msg.iterations : 1,
      model: asStr(msg.model),
      inputMessage: userInput,
      tokenBudget: msg.token_budget ?? null,
      subAgentsUsed: typeof msg.sub_agents_used === 'number' ? msg.sub_agents_used : 0,
      workflowStepOrder,
    }
    const runId = this.evalCapture?.capture(
      {
        sessionId,
        queryId,
        content: finalPayload.content,
        usage: finalPayload.usage,
        executionTime: finalPayload.executionTime,
        iterations: finalPayload.iterations,
        model: finalPayload.model,
        inputMessage: userInput,
      },
      evalMode
    )
    if (runId) {
      this.evalCapture?.writeHistoryFile(runId, [
        { role: 'user', content: userInput },
        { role: 'assistant', content: finalPayload.content },
      ])
    }
    const inFlightFinal = this.inFlightQueries.get(queryId)
    inFlightFinal?.runLogger?.append({
      event: 'nae.session.end',
      model: finalPayload.model,
      total_iterations: finalPayload.iterations,
      sub_agents_used: finalPayload.subAgentsUsed,
      execution_time_s: finalPayload.executionTime,
      usage: finalPayload.usage
        ? {
            input_tokens: finalPayload.usage.inputTokens,
            output_tokens: finalPayload.usage.outputTokens,
          }
        : null,
      token_budget_final: finalPayload.tokenBudget ?? null,
      output_chars: (finalPayload.content ?? '').length,
      output_text: finalPayload.content ?? '',
      workflow_step: inFlightFinal?.workflowStepOrder ?? null,
    })
    inFlightFinal?.runLogger?.close()
    this.inFlightInputs.delete(queryId)
    this.emitToRenderer(IPC.EVT_NAE_FINAL, finalPayload)

    // Usage tracking (fire-and-forget, never blocks)
    if (finalPayload.usage) {
      // Determine the correct feature category
      let feature: 'chat' | 'workflow' | 'boards' | 'skill' = 'chat'
      if (inFlightFinal?.evalMode === 'workflow') feature = 'workflow'
      else if (inFlightFinal?.evalMode === 'skill') feature = 'skill'
      else if (this.finalMessageHooks.has(sessionId)) feature = 'boards'

      getUsageTracker().record({
        feature,
        sessionId: finalPayload.sessionId,
        provider:
          ((this.pendingSettings as Record<string, unknown>)?.provider as string) || 'openai',
        modelId: finalPayload.model || 'unknown',
        inputTokens: finalPayload.usage.inputTokens,
        outputTokens: finalPayload.usage.outputTokens,
        latencyMs: Math.round((finalPayload.executionTime || 0) * 1000),
      })
    }

    // Fire any registered per-session hook (e.g. board Q&A save)
    const hook = this.finalMessageHooks.get(sessionId)
    if (hook) {
      hook({ sessionId, queryId, content: finalPayload.content })
      this.finalMessageHooks.delete(sessionId)
    }
    this.taskStateCallbacks.delete(sessionId)
    this.cancelHooks.delete(queryId)
    this.inFlightQueries.delete(queryId)
    this.emitActiveQueries()
  }

  private handleErrorMessage(msg: Record<string, unknown>): void {
    const queryId = asStr(msg.query_id)
    log.error('NAE error:', msg.message)
    const errInFlight = this.inFlightQueries.get(queryId)
    errInFlight?.runLogger?.append({
      event: 'nae.error',
      error_msg: msg.message,
      error_code: msg.code,
    })
    errInFlight?.runLogger?.close()
    this.emitToRenderer(IPC.EVT_NAE_ERROR, {
      sessionId: msg.session_id,
      queryId,
      error: msg.message,
      code: msg.code,
    })
    this.cancelHooks.delete(queryId)
    this.inFlightQueries.delete(queryId)
    this.inFlightInputs.delete(queryId)
    this.emitActiveQueries()
  }

  private handleMcpEvent(type: string, msg: Record<string, unknown>): void {
    if (type === 'mcp_tools_ready') {
      const toolCount = Array.isArray(msg.tools) ? (msg.tools as unknown[]).length : 0
      log.info(`NAE MCP tools ready: ${toolCount} tools`)
      this.emitToRenderer(IPC.EVT_MCP_STATUS_CHANGE, {
        serverId: 'nae-session',
        status: 'connected',
        toolCount,
        tools: msg.tools,
      })
    } else {
      const serverId = asStr(msg.server_id)
      const serverErr = asStr(msg.error)
      log.warn(`NAE MCP server error [${serverId}]: ${serverErr}`)
      this.emitToRenderer(IPC.EVT_MCP_STATUS_CHANGE, {
        serverId,
        status: 'error',
        error: serverErr,
      })
    }
  }

  private handleWorkflowStep(msg: Record<string, unknown>): void {
    const stepPayload = {
      sessionId: asStr(msg.session_id),
      queryId: asStr(msg.query_id),
      stepId: asStr(msg.step_id),
      stepOrder: typeof msg.step_order === 'number' ? msg.step_order : 0,
      output: asStr(msg.output),
      outputFormat: asStr(msg.output_format),
    }
    log.info(`NAE workflow step ${stepPayload.stepOrder} complete`)
    this.emitToRenderer(IPC.EVT_WORKFLOW_STEP_COMPLETE, stepPayload)
    this.workflowStepCallback?.(stepPayload)
  }

  // ─── Send to bridge ───────────────────────────────────────────────────────

  sendToBridge(msg: Record<string, unknown>): void {
    if (!this.process?.stdin?.writable) {
      // Bridge stdin not yet ready — queue if we expect it to become ready soon
      if (this.status === 'starting' || this.status === 'restarting') {
        const line = JSON.stringify(msg) + '\n'
        this.pendingMessages.push(line)
        log.info(`NAE: queued message type='${msg.type}' (bridge still ${this.status})`)
        return
      }
      log.warn('NAE: Cannot send to bridge — stdin not writable')
      return
    }
    const line = JSON.stringify(msg) + '\n'
    if (msg.type === 'init') {
      this.logConsole(
        'stdin',
        JSON.stringify({
          type: 'init',
          provider: msg.provider,
          model_id: msg.model_id,
          context_budget_ceiling: msg.context_budget_ceiling,
          max_output_tokens: msg.max_output_tokens,
        })
      )
    } else if (msg.type === 'mcp_init') {
      const safeHeaders: Record<string, string[]> = {}
      for (const [serverId, headers] of Object.entries(
        (msg.header_secrets ?? {}) as Record<string, Record<string, string>>
      )) {
        safeHeaders[serverId] = Object.keys(headers)
      }
      this.logConsole('stdin', JSON.stringify({ type: 'mcp_init', header_key_names: safeHeaders }))
    } else {
      this.logConsole('stdin', sanitizeMsgForConsole(msg))
    }
    this.process.stdin.write(line, 'utf8')
  }

  private async sendInitMessage(): Promise<void> {
    const s = this.pendingSettings as Record<string, unknown>
    const aws = await CredentialStore.getAwsCredentials()

    this.sendToBridge({
      type: 'init',
      provider: s?.provider || 'openai',
      model_id: s?.modelId || 'gpt-4o',
      base_url: s?.baseUrl || null,
      context_budget_ceiling: s?.contextBudgetCeiling || 120_000,
      output_reserve: 8_000,
      max_output_tokens: s?.maxOutputTokens || 8_000,
      sub_agent_budget_ceiling: 40_000,
      sub_agent_max_output: 4_000,
      compaction_warn_threshold: s?.compactionWarnThreshold || 0.75,
      compaction_recovery_target: 0.55,
      summarisation_turn_threshold: 30,
      summarisation_window: 20,
      summarisation_keep_recent: 10,
      episodic_memory_max_episodes: 50,
      episodic_memory_inject_top_k: 10,
      max_sub_agents: s?.maxSubAgents || 4,
      sub_agent_parallelism: s?.subAgentParallelism || 2,
      mcp_tool_timeout: s?.mcpToolTimeout || 10,
      document_chunk_size: 2_000,
      user_data_dir: app.getPath('userData'),
      // Bedrock credentials (for when provider = "bedrock")
      aws_access_key_id: aws?.accessKeyId || null,
      aws_secret_access_key: aws?.secretAccessKey || null,
      aws_session_token: aws?.sessionToken || null,
      aws_region: aws?.region || 'us-east-1',
    })

    try {
      const headerSecrets = await CredentialStore.getMcpHeaderSecretsForBridge()
      this.sendToBridge({ type: 'mcp_init', header_secrets: headerSecrets })
    } catch (err) {
      log.warn('NAE: Could not load MCP header secrets:', err)
    }
  }

  async updateCredentials(): Promise<void> {
    if (this.status !== 'ready' && this.status !== 'busy') return
    log.info('NAE: Sending credential update to bridge…')
    await this.sendInitMessage()
  }

  // ─── Query API ────────────────────────────────────────────────────────────

  sendQuery(options: {
    sessionId: string
    queryId: string
    query: string
    context?: string
    mcpServers?: McpServerConfig[]
    skillInstructions?: string
    skillModelOverrides?: Record<string, unknown>
    workflowStep?: {
      id: string
      stepOrder: number
      name: string
      promptTemplate: string
      outputFormat: string
    }
    workflowPrevOutput?: string
    forceMode?: string
    documentPaths?: string[]
    priorMessages?: Array<{ role: 'user' | 'assistant'; content: string }>
    conversationSummary?: {
      rollingSummary: string
      recentTurnsJson: string
    }
    taskState?: Record<string, unknown>
    onTaskState?: (sessionId: string, taskState: Record<string, unknown>) => void
    implicitSignals?: Array<Record<string, unknown>>
  }): void {
    const {
      sessionId,
      queryId,
      query,
      context,
      mcpServers,
      skillInstructions,
      skillModelOverrides,
      workflowStep,
      workflowPrevOutput,
      forceMode,
      documentPaths,
      priorMessages,
      conversationSummary,
      taskState,
      onTaskState,
      implicitSignals,
    } = options
    if (this.status !== 'ready' && this.status !== 'busy') {
      this.emitToRenderer(IPC.EVT_NAE_ERROR, {
        sessionId,
        queryId,
        error: `NAE is not ready (status: ${this.status}). Please check settings.`,
        code: 'NOT_READY',
      })
      return
    }

    this.cancelHooks.set(queryId, () => this.sendToBridge({ type: 'cancel', query_id: queryId }))

    let evalMode: 'chat' | 'skill' | 'workflow' = 'chat'
    if (workflowStep) evalMode = 'workflow'
    else if (skillInstructions) evalMode = 'skill'

    // Create a per-query RunLogger if logging is enabled
    let runLogger: RunLogger | null = null
    if (this.loggingEnabled) {
      const s = this.pendingSettings as Record<string, unknown>
      const filePath = join(this.logDir, 'nae', sessionId, `${queryId}.jsonl`)
      runLogger = new RunLogger({ filePath, sessionId, queryId, mode: 'nae', enabled: true })
      runLogger.append({
        event: 'nae.session.start',
        model: (s?.modelId as string) ?? '',
        force_mode: forceMode ?? 'auto',
        max_sub_agents: (s?.maxSubAgents as number) ?? 4,
        token_budget_ceiling: (s?.contextBudgetCeiling as number) ?? 120_000,
        input_text: query,
        input_chars: query.length,
      })
    }

    this.inFlightQueries.set(queryId, {
      sessionId,
      evalMode,
      workflowStepOrder: workflowStep?.stepOrder,
      runLogger,
    })
    this.inFlightInputs.set(queryId, query)
    this.emitActiveQueries()

    // Only send resume metadata on the first query of a session for this
    // bridge process. The bridge keeps engine/context in memory across turns,
    // so sending task_state/conversation_summary on every turn causes the
    // engine to repeatedly restore and emit the welcome_back banner.
    const isFirstBridgeQuery = !this.bridgeSessions.has(sessionId)
    if (isFirstBridgeQuery) {
      this.bridgeSessions.add(sessionId)
    }

    this.sendToBridge({
      type: 'query',
      session_id: sessionId,
      query_id: queryId,
      query,
      context,
      mcp_servers: mcpServers ?? [],
      skill_instructions: skillInstructions,
      skill_model_overrides: skillModelOverrides,
      workflow_step: workflowStep,
      workflow_prev_output: workflowPrevOutput,
      force_mode: forceMode,
      document_paths: documentPaths ?? [],
      prior_messages: priorMessages ?? [],
      conversation_summary: isFirstBridgeQuery ? (conversationSummary ?? null) : null,
      task_state: isFirstBridgeQuery ? taskState : null,
      implicit_signals: implicitSignals ?? [],
    })

    if (onTaskState) {
      this.taskStateCallbacks.set(sessionId, onTaskState)
    }
  }

  sendSignal(sessionId: string, signals: Array<Record<string, unknown>>): void {
    if (this.status !== 'ready' && this.status !== 'busy') {
      log.warn(`NAE sendSignal ignored: not ready (status: ${this.status})`)
      return
    }
    this.sendToBridge({
      type: 'signal',
      session_id: sessionId,
      signals,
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
    this.taskStateCallbacks.delete(sessionId)
  }

  ping(): void {
    this.sendToBridge({ type: 'ping' })
  }

  async reinitialize(settings?: Parameters<NAEManager['start']>[0]): Promise<void> {
    await this.shutdown()
    this.restartCount = 0
    this.bridgeSessions.clear()
    await this.start(settings)
  }

  // ─── Crash recovery ───────────────────────────────────────────────────────

  private handleCrash(reason: string): void {
    if (this.isShuttingDown) return

    // Drop any queued messages — they will be re-sent by the renderer after restart
    this.pendingMessages.length = 0
    this.bridgeSessions.clear()

    if (this.readyReject) {
      this.readyReject(new Error(reason))
      this.readyResolve = null
      this.readyReject = null
    }

    if (this.restartCount >= NAE_MAX_RESTARTS) {
      this.setStatus('crashed-max-retries', `Max restarts (${NAE_MAX_RESTARTS}) reached.`)
      return
    }

    const delay =
      NAE_RESTART_BACKOFF_MS[Math.min(this.restartCount, NAE_RESTART_BACKOFF_MS.length - 1)]
    this.restartCount++
    this.setStatus(
      'restarting',
      `Restarting in ${delay / 1000}s (attempt ${this.restartCount}/${NAE_MAX_RESTARTS})…`
    )

    this.restartTimer = setTimeout(() => {
      this.start().catch((err) => log.error('NAE restart failed:', err))
    }, delay)
  }

  // ─── Shutdown ─────────────────────────────────────────────────────────────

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
        log.warn('NAE shutdown timeout — force killing')
        try {
          this.process?.kill('SIGKILL')
        } catch {
          /* already dead */
        }
        resolve()
      }, NAE_SHUTDOWN_TIMEOUT_MS)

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
    this.bridgeSessions.clear()
    log.info('NAE bridge shutdown complete')
  }

  inFlightCount(): number {
    return this.inFlightQueries.size
  }

  isRunning(): boolean {
    return this.status === 'ready' || this.status === 'busy'
  }
}
