/**
 * Native Agent Engine IPC handlers.
 *
 * Registers all `nae:*` ipcMain.handle() channels.
 * This file is additive — it does NOT modify ipc-handlers.ts.
 *
 * Pattern mirrors setupSkillIpcHandlers / setupEvalIpcHandlers:
 * a single exported function called once from main/index.ts.
 */

import { type IpcMain, type BrowserWindow } from 'electron'
import log from 'electron-log'
import { v4 as uuidv4 } from 'uuid'

import type { NAEManager } from './nae-manager'
import type { DatabaseManager } from './db'
import { buildContextString } from './document-parser'
import { checkContextBudget, getOllamaModelContextLimit } from './context-budget-gate'
import type { IpcResult } from '../shared/types'
import { IPC } from '../shared/constants'

// Per-session workflow accumulator (mirrors ipc-handlers.ts WorkflowSession)
interface NaeWorkflowSession {
  originalPrompt: string
  stepOutputs: Array<{ stepOrder: number; stepName: string; output: string }>
}
const naeWorkflowSessions = new Map<string, NaeWorkflowSession>()
const naeHumanReviewPending = new Map<
  string,
  { originalPrompt: string; accumulatedOutput: string }
>()

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data }
}
function fail(error: unknown): IpcResult<never> {
  const message = error instanceof Error ? error.message : JSON.stringify(error)
  return { ok: false, error: message }
}

function handle<T>(
  ipcMain: IpcMain,
  channel: string,
  fn: (args: unknown) => Promise<IpcResult<T>>
): void {
  ipcMain.handle(channel, async (_event, args) => {
    try {
      return await fn(args)
    } catch (e) {
      log.error(`NAE IPC error [${channel}]:`, e)
      return fail(e)
    }
  })
}

// ─── Handler registration ─────────────────────────────────────────────────────

export function setupNativeAgentIpcHandlers(
  ipcMain: IpcMain,
  naeManager: NAEManager,
  db: DatabaseManager,
  mainWindow: BrowserWindow
): void {
  // ── nae:query ──────────────────────────────────────────────────────────────
  // Renderer → main: send a query to the NAE.
  // Returns immediately (streaming events carry the response).
  // Documents, MCP servers, and skill are loaded from the DB in the main
  // process (same pattern as rlm:query) — more reliable than trusting renderer state.
  handle<void>(ipcMain, IPC.NAE_QUERY, async (args) => {
    const {
      queryId: rawQueryId,
      sessionId,
      query,
      context: explicitContext,
      forceMode,
      implicitSignals,
    } = args as {
      queryId?: string
      sessionId: string
      query: string
      context?: string
      forceMode?: string
      implicitSignals?: Array<Record<string, unknown>>
    }

    const queryId = rawQueryId ?? uuidv4()

    // ── Workflow step resolution (mirrors ipc-handlers.ts rlm:query) ─────
    let workflowStep:
      | {
          id: string
          stepOrder: number
          name: string
          promptTemplate: string
          outputFormat: string
        }
      | undefined
    let workflowPrevOutput: string | undefined
    const restartWorkflow = (args as Record<string, unknown>)?.restartWorkflow === true
    let sw = db.getSessionWorkflow(sessionId)

    if (restartWorkflow && sw && sw.status !== 'idle') {
      log.info(`[nae-workflow] Restart: resetting session ${sessionId} inline (was ${sw.status})`)
      db.resetWorkflowSession(sessionId)
      naeManager.resetSession(sessionId)
      naeWorkflowSessions.delete(sessionId)
      sw = db.getSessionWorkflow(sessionId)
    }

    if (sw && (sw.status === 'running' || sw.status === 'idle')) {
      const wf = db.getWorkflow(sw.workflowId)
      if (wf) {
        const step = wf.steps.find((s) => s.stepOrder === sw.currentStep)
        if (step) {
          workflowStep = {
            id: step.id,
            stepOrder: step.stepOrder,
            name: step.name,
            promptTemplate: step.promptTemplate,
            outputFormat: step.outputFormat,
          }
        } else {
          log.warn(
            `[nae-workflow] No step at order ${sw.currentStep} for workflow ${sw.workflowId}`
          )
        }
      }
      if (sw.status === 'idle') {
        db.updateWorkflowSessionStatus(sessionId, 'running')
        naeWorkflowSessions.set(sessionId, { originalPrompt: query, stepOutputs: [] })
        log.info(`[nae-workflow] Initialized accumulator for ${sessionId}`)
      } else if (sw.status === 'running' && !naeWorkflowSessions.has(sessionId)) {
        naeWorkflowSessions.set(sessionId, { originalPrompt: query, stepOutputs: [] })
        log.warn(`[nae-workflow] Re-initialized accumulator for ${sessionId} (was running)`)
      }
    } else if (sw?.status === 'paused') {
      // ── Human review step: user's message IS the review output ─────────
      const wf = db.getWorkflow(sw.workflowId)
      const humanStep = wf?.steps.find((s) => s.stepOrder === sw.currentStep)
      if (humanStep?.stepType === 'human_review') {
        log.info(
          `[nae-workflow] Human review submitted for session ${sessionId} step ${sw.currentStep}`
        )
        const pending = naeHumanReviewPending.get(sessionId)
        const sessionData = naeWorkflowSessions.get(sessionId) ?? {
          originalPrompt: query,
          stepOutputs: [],
        }
        sessionData.stepOutputs.push({
          stepOrder: humanStep.stepOrder,
          stepName: humanStep.name,
          output: query,
        })
        naeWorkflowSessions.set(sessionId, sessionData)
        naeHumanReviewPending.delete(sessionId)
        db.updateWorkflowSessionStatus(sessionId, 'running')
        const nextSw = db.advanceWorkflowStep(sessionId)
        if (!nextSw || nextSw.status === 'completed') {
          mainWindow.webContents.send(IPC.EVT_WORKFLOW_COMPLETE, {
            sessionId,
            workflowId: nextSw?.workflowId,
          })
          naeWorkflowSessions.delete(sessionId)
          return ok(undefined)
        }
        const nextWf = db.getWorkflow(nextSw.workflowId)
        const nextStep = nextWf?.steps.find((s) => s.stepOrder === nextSw.currentStep)
        if (!nextStep) {
          return ok(undefined)
        }
        // Rebuild document context for this session
        const sessionDocsHr = db.getSessionDocuments(sessionId)
        const activeDocsHr = sessionDocsHr.filter(
          (d) => d.isActive && d.document.parseStatus === 'done'
        )
        const hrDocContext =
          activeDocsHr.length > 0
            ? buildContextString(
                activeDocsHr.map((d) => ({
                  filename: d.document.filename,
                  content: d.document.content,
                }))
              )
            : undefined
        // Rebuild MCP servers
        const hrMcpLinks = db.getSessionMcpServers(sessionId)
        const hrActiveMcpIds = new Set(hrMcpLinks.filter((l) => l.isActive).map((l) => l.server.id))
        const hrGlobalServers = db.listMcpServers().filter((s) => s.isGlobal && s.isEnabled)
        const hrSessionServers = db
          .listMcpServers()
          .filter((s) => !s.isGlobal && s.isEnabled && hrActiveMcpIds.has(s.id))
        const hrMcpServers = [
          ...hrGlobalServers,
          ...hrSessionServers.filter((s) => !hrGlobalServers.some((g) => g.id === s.id)),
        ]
        const originalPromptForNext = pending?.originalPrompt ?? sessionData.originalPrompt
        const accumulatedOutput = sessionData.stepOutputs
          .map((s) => `### Step ${s.stepOrder + 1}: ${s.stepName}\n\n${s.output}`)
          .join('\n\n---\n\n')
        const nextQueryId = uuidv4()
        log.info(
          `[nae-workflow] Advancing past human_review to step ${nextSw.currentStep} (${nextQueryId})`
        )
        mainWindow.webContents.send(IPC.EVT_WORKFLOW_STEP_START, {
          sessionId,
          queryId: nextQueryId,
          stepOrder: nextSw.currentStep,
        })
        naeManager.sendQuery({
          sessionId,
          queryId: nextQueryId,
          query: originalPromptForNext,
          context: hrDocContext,
          mcpServers: hrMcpServers.length > 0 ? hrMcpServers : undefined,
          skillInstructions: db.getSessionSkill(sessionId)?.instructions,
          skillModelOverrides: db.getSessionSkill(sessionId)?.modelOverrides as unknown as
            | Record<string, unknown>
            | undefined,
          workflowStep: {
            id: nextStep.id,
            stepOrder: nextStep.stepOrder,
            name: nextStep.name,
            promptTemplate: nextStep.promptTemplate,
            outputFormat: nextStep.outputFormat,
          },
          workflowPrevOutput: accumulatedOutput,
        })
        return ok(undefined)
      }
    }

    // ── Active document context (from DB, same as RLM) ────────────────────
    let docContext: string | undefined = explicitContext
    const sessionDocs = db.getSessionDocuments(sessionId)
    const activeDocs = sessionDocs.filter((d) => d.isActive && d.document.parseStatus === 'done')
    // Large documents (CSV etc.) are handled via code_interpreter — NAE writes
    // pandas/polars code to read them from the injected file path, so their
    // content is never loaded into the context window.
    // All other document types (PDF, DOCX, TXT, code, etc.) use the standard context string.
    const largeDocs = activeDocs.filter((d) => d.document.mimeType === 'text/csv')
    const inlineDocs = activeDocs.filter((d) => d.document.mimeType !== 'text/csv')

    // ── Context Budget Gate (NAE) ─────────────────────────────────────────
    // Apply pre-flight budget check to prevent context overflow before the
    // NAE bridge call. NAE has its own internal compaction, but this catches
    // cases where documents alone exceed the window limit.
    if (!docContext && inlineDocs.length > 0) {
      const naeSettings = db.getSettings()
      const naeModelId = naeSettings.nae?.modelId || 'gpt-4o'
      const naeProvider = (naeSettings.nae?.provider || 'openai') as string

      let naeContextOverride: number | undefined
      if (naeProvider === 'ollama') {
        try {
          naeContextOverride = await getOllamaModelContextLimit(
            naeModelId,
            naeSettings.nae?.baseUrl || undefined
          )
        } catch {
          /* use registry default */
        }
      }

      const naeBudgetResult = checkContextBudget({
        modelId: naeModelId,
        query,
        documents: inlineDocs.map((d) => ({
          filename: d.document.filename,
          content: d.document.content,
          mimeType: d.document.mimeType,
        })),
        workflowPrevOutput: workflowPrevOutput,
        conversationHistory: [], // NAE manages its own history
        contextLimitOverride: naeContextOverride,
      })

      docContext = naeBudgetResult.documentContext
      if (naeBudgetResult.workflowPrevOutput !== undefined) {
        workflowPrevOutput = naeBudgetResult.workflowPrevOutput
      }

      if (naeBudgetResult.warning) {
        log.info(`[budget-gate][nae] ${naeBudgetResult.warning}`)
        mainWindow.webContents.send(IPC.EVT_NAE_WARNING, {
          sessionId,
          queryId,
          message: naeBudgetResult.warning,
        })
      }
    }

    // All active docs get their absolute paths injected into the REPL sandbox.
    // largeDocs appear ONLY here (never in docContext); nae.py prepends the
    // file_paths_note so the LLM knows to use code_interpreter to read them.
    const documentPaths = activeDocs
      .map((d) => d.document.filePath)
      .filter((p): p is string => Boolean(p))
    void largeDocs // referenced above; suppress unused-variable lint

    // ── MCP servers (from DB, same as RLM) ───────────────────────────────
    const sessionMcpLinks = db.getSessionMcpServers(sessionId)
    const activeMcpIds = new Set(sessionMcpLinks.filter((l) => l.isActive).map((l) => l.server.id))
    const globalServers = db.listMcpServers().filter((s) => s.isGlobal && s.isEnabled)
    const sessionServers = db
      .listMcpServers()
      .filter((s) => !s.isGlobal && s.isEnabled && activeMcpIds.has(s.id))
    const mcpServers = [
      ...globalServers,
      ...sessionServers.filter((s) => !globalServers.some((g) => g.id === s.id)),
    ]

    // ── Skill (from DB, same as RLM) ─────────────────────────────────────
    const sessionSkill = db.getSessionSkill(sessionId)
    const skillInstructions = sessionSkill?.instructions
    const skillModelOverrides = sessionSkill?.modelOverrides as unknown as
      | Record<string, unknown>
      | undefined

    // ── Prior conversation history (for context seeding on fresh sessions) ──
    // The renderer saves the current user message to DB *before* invoking nae:query,
    // so we must exclude the last entry (which is the current query) to prevent
    // the engine double-appending it when it calls _ctx.append("user", query).
    const MAX_PRIOR_TURNS = 40 // = 20 user+assistant pairs
    const allDbMessages = db
      .listMessages(sessionId)
      .filter((m) => m.role === 'user' || m.role === 'assistant')
    const withoutCurrentQuery =
      allDbMessages.length > 0 && allDbMessages.at(-1)?.role === 'user'
        ? allDbMessages.slice(0, -1)
        : allDbMessages
    const priorMessages = withoutCurrentQuery
      .slice(-MAX_PRIOR_TURNS)
      .map((m) => ({ role: m.role as 'user' | 'assistant', content: m.content }))

    const taskState = db.getTaskState(sessionId) ?? undefined
    const conversationSummary = db.getConversationSummary(sessionId) ?? undefined

    naeManager.sendQuery({
      sessionId,
      queryId,
      query,
      context: docContext,
      mcpServers: mcpServers.length > 0 ? mcpServers : undefined,
      skillInstructions,
      skillModelOverrides,
      workflowStep,
      workflowPrevOutput,
      forceMode,
      documentPaths: documentPaths.length > 0 ? documentPaths : undefined,
      // Prefer the persisted conversation summary for resume. If a summary
      // exists, do NOT seed from raw DB messages — that would duplicate history.
      priorMessages: conversationSummary
        ? undefined
        : priorMessages.length > 0
          ? priorMessages
          : undefined,
      conversationSummary,
      taskState,
      implicitSignals,
      onTaskState: (sid, ts) => {
        try {
          db.saveTaskState(sid, ts)
        } catch (e) {
          log.warn(`[nae] Failed to save task state for ${sid}:`, e)
        }
      },
    })

    return ok(undefined)
  })

  // ── nae:send-signal ────────────────────────────────────────────────────────
  // Renderer → main: queue implicit learning signals for the next NAE turn.
  handle<void>(ipcMain, IPC.NAE_SEND_SIGNAL, async (args) => {
    const { sessionId, signals } = args as {
      sessionId: string
      signals: Array<Record<string, unknown>>
    }
    if (!sessionId || !Array.isArray(signals) || signals.length === 0) {
      return fail('Invalid signal payload')
    }
    naeManager.sendSignal(sessionId, signals)
    return ok(undefined)
  })

  // ── NAE workflow step-chaining orchestration ──────────────────────────────
  // Mirrors the rlmManager.setWorkflowStepCallback() block in ipc-handlers.ts.
  // When NAE completes a workflow step, this fires the next step automatically.
  naeManager.setWorkflowStepCallback(
    ({ sessionId, queryId: _completedQueryId, stepId, stepOrder, output }) => {
      const currentSw = db.getSessionWorkflow(sessionId)
      const currentWf = currentSw ? db.getWorkflow(currentSw.workflowId) : null
      const completedStep = currentWf?.steps.find((s) => s.id === stepId)
      const completedStepName = completedStep?.name ?? `Step ${stepOrder + 1}`

      const sessionData = naeWorkflowSessions.get(sessionId)
      if (sessionData) {
        sessionData.stepOutputs.push({ stepOrder, stepName: completedStepName, output })
      } else {
        log.warn(`[nae-workflow] No accumulator for ${sessionId} at step ${stepOrder}`)
      }

      // Advance DB step counter
      const nextSw = db.advanceWorkflowStep(sessionId)

      if (!nextSw || nextSw.status === 'completed') {
        mainWindow.webContents.send(IPC.EVT_WORKFLOW_COMPLETE, {
          sessionId,
          workflowId: nextSw?.workflowId,
        })
        naeWorkflowSessions.delete(sessionId)
        return
      }

      // Get next step definition
      const wf = db.getWorkflow(nextSw.workflowId)
      const nextStep = wf?.steps.find((s) => s.stepOrder === nextSw.currentStep)
      if (!nextStep) {
        log.warn(
          `[nae-workflow] No step at order ${nextSw.currentStep} for workflow ${nextSw.workflowId}`
        )
        return
      }

      // Build accumulated context before any gate that may need it
      const originalPrompt = sessionData?.originalPrompt || output.slice(0, 200)
      const accumulatedOutput =
        sessionData && sessionData.stepOutputs.length > 0
          ? sessionData.stepOutputs
              .map((s) => `### Step ${s.stepOrder + 1}: ${s.stepName}\n\n${s.output}`)
              .join('\n\n---\n\n')
          : output

      // ── Human review gate: pause instead of auto-advancing ────────────────
      if (nextStep.stepType === 'human_review') {
        db.updateWorkflowSessionStatus(sessionId, 'paused')
        const renderedPrompt = nextStep.promptTemplate
          .replaceAll('{{prev_output}}', accumulatedOutput)
          .replaceAll('{{input}}', originalPrompt)
        naeHumanReviewPending.set(sessionId, { originalPrompt, accumulatedOutput })
        log.info(`[nae-workflow] Pausing for human_review at step ${nextSw.currentStep}`)
        mainWindow.webContents.send(IPC.EVT_WORKFLOW_HUMAN_REVIEW, {
          sessionId,
          stepId: nextStep.id,
          stepOrder: nextStep.stepOrder,
          stepName: nextStep.name,
          renderedPrompt,
        })
        return // do NOT call sendQuery — wait for human
      }

      // Rebuild document context (mirrors the main NAE_QUERY handler split)
      const sessionDocs = db.getSessionDocuments(sessionId)
      const activeDocs = sessionDocs.filter((d) => d.isActive && d.document.parseStatus === 'done')
      const inlineDocs = activeDocs.filter((d) => d.document.mimeType !== 'text/csv')
      const documentPaths = activeDocs
        .map((d) => d.document.filePath)
        .filter((p): p is string => Boolean(p))

      // Apply budget gate to workflow step context
      const naeStepSettings = db.getSettings()
      const naeStepModelId = naeStepSettings.nae?.modelId || 'gpt-4o'
      const naeStepBudget = checkContextBudget({
        modelId: naeStepModelId,
        query: originalPrompt,
        documents: inlineDocs.map((d) => ({
          filename: d.document.filename,
          content: d.document.content,
          mimeType: d.document.mimeType,
        })),
        workflowPrevOutput: accumulatedOutput,
      })
      const ctx = naeStepBudget.documentContext
      const budgetedAccOutput = naeStepBudget.workflowPrevOutput ?? accumulatedOutput

      if (naeStepBudget.warning) {
        log.info(`[budget-gate][nae-workflow-step] ${naeStepBudget.warning}`)
      }

      // Rebuild MCP server list
      const sessionMcpLinks = db.getSessionMcpServers(sessionId)
      const activeMcpIds = new Set(
        sessionMcpLinks.filter((l) => l.isActive).map((l) => l.server.id)
      )
      const globalServers = db.listMcpServers().filter((s) => s.isGlobal && s.isEnabled)
      const sessionServers = db
        .listMcpServers()
        .filter((s) => !s.isGlobal && s.isEnabled && activeMcpIds.has(s.id))
      const mcpServers = [
        ...globalServers,
        ...sessionServers.filter((s) => !globalServers.some((g) => g.id === s.id)),
      ]

      // Skill overrides
      const sessionSkill = db.getSessionSkill(sessionId)
      const skillInstructions = sessionSkill?.instructions
      const skillModelOverrides = sessionSkill?.modelOverrides as unknown as
        | Record<string, unknown>
        | undefined

      const nextQueryId = uuidv4()
      log.info(`[nae-workflow] Auto-advancing to step ${nextSw.currentStep} (query ${nextQueryId})`)

      // Notify renderer BEFORE sendQuery so streaming starts before first chunk arrives
      mainWindow.webContents.send(IPC.EVT_WORKFLOW_STEP_START, {
        sessionId,
        queryId: nextQueryId,
        stepOrder: nextSw.currentStep,
      })

      naeManager.sendQuery({
        sessionId,
        queryId: nextQueryId,
        query: originalPrompt,
        context: ctx,
        mcpServers: mcpServers.length > 0 ? mcpServers : undefined,
        skillInstructions,
        skillModelOverrides,
        workflowStep: {
          id: nextStep.id,
          stepOrder: nextStep.stepOrder,
          name: nextStep.name,
          promptTemplate: nextStep.promptTemplate,
          outputFormat: nextStep.outputFormat,
        },
        workflowPrevOutput: budgetedAccOutput,
        documentPaths: documentPaths.length > 0 ? documentPaths : undefined,
      })
    }
  )

  // ── nae:cancel ─────────────────────────────────────────────────────────────
  handle<void>(ipcMain, IPC.NAE_CANCEL, async (args) => {
    const { queryId } = args as { queryId: string }
    naeManager.cancelQuery(queryId)
    return ok(undefined)
  })

  // ── nae:status ─────────────────────────────────────────────────────────────
  handle(ipcMain, IPC.NAE_STATUS, async () => {
    return ok(naeManager.getStatus())
  })

  // ── nae:restart ────────────────────────────────────────────────────────────
  handle<void>(ipcMain, IPC.NAE_RESTART, async () => {
    await naeManager.reinitialize()
    return ok(undefined)
  })

  // ── nae:set-mode ───────────────────────────────────────────────────────────
  // The bridge's force_mode is per-query; this sets a default on the manager side.
  // Currently stored in-memory; future: persist to settings.
  handle<void>(ipcMain, IPC.NAE_SET_MODE, async (args) => {
    const { mode } = args as { mode: 'single' | 'multi' | 'auto' }
    log.info(`NAE: default agent mode set to '${mode}'`)
    // Expose the mode via sendToBridge when the next query arrives.
    // Nothing to do here; the renderer passes force_mode per query.
    return ok(undefined)
  })

  // ── nae:reset-session ──────────────────────────────────────────────────────
  handle<void>(ipcMain, IPC.NAE_RESET_SESSION, async (args) => {
    const { sessionId } = args as { sessionId: string }
    naeManager.resetSession(sessionId)
    return ok(undefined)
  })

  // ── nae:read-file ──────────────────────────────────────────────────────────
  // Renderer passes an opaque fileId; main resolves it to absPath and returns
  // the file content as a base64 string. absPath never crosses the IPC boundary.
  handle<{ data: string }>(ipcMain, IPC.NAE_READ_FILE, async (args) => {
    const { fileId } = args as { fileId: string }
    const absPath = naeManager.resolveFileId(fileId)
    if (!absPath) return fail('File not found or fileId expired')
    const { promises: fsPromises } = await import('node:fs')
    const buf = await fsPromises.readFile(absPath)
    return ok({ data: buf.toString('base64') })
  })

  // ── nae:open-file ──────────────────────────────────────────────────────────
  // Opens the generated file in the user's default OS application.
  // For binary/data formats with no standard OS association (pkl, joblib, etc.)
  // we skip openPath entirely — it triggers an OS "no app" dialog before
  // returning an error — and reveal in Finder/Explorer directly instead.
  handle<void>(ipcMain, IPC.NAE_OPEN_FILE, async (args) => {
    const { fileId } = args as { fileId: string }
    const absPath = naeManager.resolveFileId(fileId)
    if (!absPath) return fail('File not found or fileId expired')
    const { shell } = await import('electron')
    const { extname } = await import('node:path')

    // Extensions with no standard OS app — reveal in Finder/Explorer directly.
    const REVEAL_ONLY = new Set([
      'pkl',
      'joblib',
      'parquet',
      'npz',
      'npy',
      'h5',
      'hdf5',
      'pt',
      'pth',
      'onnx',
      'pb',
    ])
    const ext = extname(absPath).replace('.', '').toLowerCase()

    if (REVEAL_ONLY.has(ext)) {
      shell.showItemInFolder(absPath)
      return ok(undefined)
    }

    const errMsg = await shell.openPath(absPath)
    if (errMsg) {
      // Unexpected failure for a normally openable type — reveal as fallback.
      log.warn(`[nae-open-file] shell.openPath failed: ${errMsg}`)
      shell.showItemInFolder(absPath)
    }
    return ok(undefined)
  })

  // ── Shared async Python runner ─────────────────────────────────────────────
  // Uses spawn (not spawnSync) so the main-process event loop is never blocked.
  // stdout is buffered and resolved on close; stderr is captured for logging.
  async function runPython(
    python: string,
    code: string,
    env: NodeJS.ProcessEnv,
    timeoutMs = 60_000,
    label = 'nae-python'
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> {
    const { spawn } = await import('node:child_process')
    return new Promise((resolve, reject) => {
      const proc = spawn(python, ['-c', code], { env })
      let stdout = ''
      let stderr = ''
      let settled = false

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true
          proc.kill()
          reject(new Error(`${label} timed out after ${timeoutMs / 1000}s`))
        }
      }, timeoutMs)

      proc.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString()
      })
      proc.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString()
      })
      proc.on('error', (err) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          reject(err)
        }
      })
      proc.on('close', (code) => {
        if (!settled) {
          settled = true
          clearTimeout(timer)
          resolve({ stdout, stderr, exitCode: code ?? 1 })
        }
      })
    })
  }

  // ── Shared venv Python resolver ────────────────────────────────────────────
  async function resolvePythonEnv(): Promise<{
    python: string
    naeContextDir: string
    env: NodeJS.ProcessEnv
  }> {
    const { is: _is } = await import('@electron-toolkit/utils')
    const { app: _app } = await import('electron')
    const { join: _join } = await import('node:path')
    const { existsSync: _existsSync } = await import('node:fs')
    const venvPath = _join(_app.getPath('userData'), 'mira-venv')
    const venvPython =
      process.platform === 'win32'
        ? _join(venvPath, 'Scripts', 'python.exe')
        : _join(venvPath, 'bin', 'python3')
    const python = _existsSync(venvPython) ? venvPython : 'python3'
    const naeContextDir = _is.dev ? _join(_app.getAppPath(), 'resources') : process.resourcesPath
    return { python, naeContextDir, env: { ...process.env, NAE_CONTEXT_PATH: naeContextDir } }
  }

  // ── nae:pptx-slides ────────────────────────────────────────────────────────
  // Returns SVG slides for a PPTX file.
  // Fast path: reads the pre-rendered <fileId>.slides.json saved at generation
  // time — no Python invocation needed. Falls back to Python only if the JSON
  // is missing (e.g. interrupted write during first generation).
  handle<{ slides: Array<{ index: number; svg: string }> }>(
    ipcMain,
    IPC.NAE_PPTX_SLIDES,
    async (args) => {
      const { fileId } = args as { fileId: string }
      const absPath = naeManager.resolveFileId(fileId)
      if (!absPath) return fail('File not found or fileId expired')

      // Fast path: pre-rendered JSON saved alongside the .pptx in generated-files/
      const { existsSync: _existsSync, readFileSync: _readFileSync } = await import('node:fs')
      const slidesJsonPath = absPath.replace('.pptx', '.slides.json')
      if (_existsSync(slidesJsonPath)) {
        try {
          const parsed = JSON.parse(_readFileSync(slidesJsonPath, 'utf-8'))
          if (parsed.slides) return ok({ slides: parsed.slides })
        } catch {
          // JSON corrupt — fall through to Python render
        }
      }

      // Fallback: render via Python (only if slides.json is missing or corrupt)
      const { python, naeContextDir, env } = await resolvePythonEnv()
      const code = [
        'import sys, json',
        `sys.path.insert(0, ${JSON.stringify(naeContextDir)})`,
        'from nae_context.doc_generator import pptx_to_svgs',
        `result = pptx_to_svgs(${JSON.stringify(absPath)})`,
        'print(json.dumps(result))',
      ].join('; ')

      let proc: { stdout: string; stderr: string; exitCode: number }
      try {
        proc = await runPython(python, code, env, 60_000, 'nae-pptx-slides')
      } catch (e) {
        return fail(e instanceof Error ? e.message : 'PPTX render process error')
      }

      if (proc.exitCode !== 0) {
        log.warn('[nae-pptx-slides] stderr:', proc.stderr.slice(0, 500))
        return fail(`PPTX render exited with code ${proc.exitCode}`)
      }

      let result: { slides?: Array<{ index: number; svg: string }>; error?: string }
      try {
        result = JSON.parse(proc.stdout.trim())
      } catch {
        return fail('PPTX render returned invalid JSON')
      }

      if (result.error) return fail(result.error)
      return ok({ slides: result.slides ?? [] })
    }
  )

  // ── nae:xlsx-html ──────────────────────────────────────────────────────────
  // Returns HTML sheets for an XLSX file.
  // Fast path: reads the pre-rendered <fileId>.preview.html saved alongside the
  // .xlsx in generated-files/ — no Python invocation needed. Falls back to Python
  // (openpyxl) only if the companion HTML is missing.
  handle<{ sheets: Array<{ name: string; html: string }> }>(
    ipcMain,
    IPC.NAE_XLSX_HTML,
    async (args) => {
      const { fileId } = args as { fileId: string }
      const absPath = naeManager.resolveFileId(fileId)
      if (!absPath) return fail('File not found or fileId expired')

      // Fast path: companion HTML saved alongside the .xlsx in generated-files/
      const { existsSync: _existsSync, readFileSync: _readFileSync } = await import('node:fs')
      const htmlPath = absPath.replace('.xlsx', '.preview.html')
      if (_existsSync(htmlPath)) {
        try {
          const html = _readFileSync(htmlPath, 'utf-8')
          return ok({ sheets: [{ name: 'Preview', html }] })
        } catch {
          // Fall through to Python
        }
      }

      const { python, naeContextDir, env } = await resolvePythonEnv()

      const code = [
        'import sys, json',
        `sys.path.insert(0, ${JSON.stringify(naeContextDir)})`,
        'from nae_context.doc_generator import xlsx_to_html_sheets',
        `result = xlsx_to_html_sheets(${JSON.stringify(absPath)})`,
        'print(json.dumps(result))',
      ].join('; ')

      let proc: { stdout: string; stderr: string; exitCode: number }
      try {
        proc = await runPython(python, code, env, 60_000, 'nae-xlsx-html')
      } catch (e) {
        return fail(e instanceof Error ? e.message : 'XLSX render process error')
      }

      if (proc.exitCode !== 0) {
        log.warn('[nae-xlsx-html] stderr:', proc.stderr.slice(0, 500))
        return fail(`XLSX render exited with code ${proc.exitCode}`)
      }

      let result: { sheets?: Array<{ name: string; html: string }>; error?: string }
      try {
        result = JSON.parse(proc.stdout.trim())
      } catch {
        return fail('XLSX render returned invalid JSON')
      }

      if (result.error) return fail(result.error)
      return ok({ sheets: result.sheets ?? [] })
    }
  )
}
