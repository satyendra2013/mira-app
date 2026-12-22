/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * All ipcMain.handle() registrations.
 * Every handler is wrapped in try/catch and returns typed IpcResult objects.
 */

import { shell, app, dialog, nativeImage, type IpcMain, type BrowserWindow } from 'electron'
import { join } from 'path'
import { readFile, rm } from 'fs/promises'
import log from 'electron-log'
import { is } from '@electron-toolkit/utils'
import { v4 as uuidv4 } from 'uuid'

import type { DatabaseManager } from './db'
import type { RLMManager } from './rlm-manager'
import type { NAEManager } from './nae-manager'
import { CredentialStore } from './credential-store'
import { setupSkillIpcHandlers } from './skill-ipc-handlers'
import { setupEvalIpcHandlers } from './eval-ipc-handlers'
import { setupBoardIpcHandlers } from './board-ipc-handlers'
import { setupUsageIpcHandlers } from './usage-ipc-handlers'
import { BoardCacheManager } from './board-cache'
import { RefreshScheduler } from './board-refresh-scheduler'
import type { EvalCapture } from './eval-capture'
import type { EvalDatabaseManager } from './eval-db'
import type { EvalWorkerManager } from './eval-worker-manager'
import { testAwsConnection } from './aws-validator'
import { parseDocument } from './document-parser'
import { checkContextBudget, getOllamaModelContextLimit } from './context-budget-gate'
import { getLogFilePath } from './logger'
import { applyNativeTheme } from './window-theme'
import type { IpcResult, AwsCredentials, AppSettings } from '../shared/types'
import {
  IPC,
  MAX_FILE_SIZE_BYTES,
  RLM_DEFAULT_CHUNK_SIZE,
  RLM_DEFAULT_CHUNK_OVERLAP,
  CONTEXT_SELECTOR_CHUNK_SIZE,
  CONTEXT_SELECTOR_CHUNK_OVERLAP,
} from '../shared/constants'

function ok<T>(data: T): IpcResult<T> {
  return { ok: true, data }
}
function err(error: unknown): IpcResult<never> {
  const message = error instanceof Error ? error.message : String(error)
  return { ok: false, error: message }
}

interface SetupIpcOpts {
  evalDb?: EvalDatabaseManager
  evalWorkerManager?: EvalWorkerManager
  naeManager?: NAEManager
  evalCapture?: EvalCapture
}

export function setupIpcHandlers(
  ipcMain: IpcMain,
  mainWindow: BrowserWindow,
  db: DatabaseManager,
  rlmManager: RLMManager,
  opts: SetupIpcOpts = {}
): void {
  const { evalDb, evalWorkerManager, naeManager, evalCapture } = opts
  // Register skills & workflows IPC handlers
  setupSkillIpcHandlers(mainWindow, db, rlmManager)

  // Register board IPC handlers
  const boardCache = new BoardCacheManager()
  boardCache.initialize().catch((e) => {
    // Log but don't block startup — boards will work without cache
    console.error('Failed to initialize board cache:', e)
  })
  const refreshScheduler = new RefreshScheduler(mainWindow, db, boardCache)
  setupBoardIpcHandlers(mainWindow, db, boardCache, refreshScheduler, naeManager)

  // Register usage tracking IPC handlers
  setupUsageIpcHandlers(db)

  // Start refresh schedules after a short delay to allow full app initialization
  setTimeout(() => {
    refreshScheduler.startAll().catch((e) => console.error('Failed to start refresh scheduler:', e))
    refreshScheduler.startPurgeEnforcement()
  }, 3000)

  // Register eval IPC handlers if eval framework is initialized
  if (evalDb && evalWorkerManager && evalCapture) {
    setupEvalIpcHandlers(
      ipcMain,
      mainWindow,
      evalDb,
      evalWorkerManager,
      evalCapture,
      rlmManager,
      naeManager
    )
  }

  // Per-session workflow tracking: original prompt + all completed step outputs.
  // This enables true sequential chaining — each subsequent step receives the
  // full accumulated context (all prior step outputs) as {{prev_output}} so that
  // no step is isolated from the work done before it.
  interface WorkflowSession {
    originalPrompt: string
    stepOutputs: Array<{ stepOrder: number; stepName: string; output: string }>
  }
  const workflowSessions = new Map<string, WorkflowSession>()
  // Stores accumulated context while paused at a human_review step so it is
  // available when the human submits their response and the next step fires.
  const humanReviewPending = new Map<
    string,
    { originalPrompt: string; accumulatedOutput: string }
  >()

  function handle<T>(channel: string, fn: (...args: unknown[]) => Promise<IpcResult<T>>): void {
    ipcMain.handle(channel, async (_event, args) => {
      try {
        return await fn(args)
      } catch (e) {
        log.error(`IPC error [${channel}]:`, e)
        return err(e)
      }
    })
  }

  // ─── Native dialogs ────────────────────────────────────────────────────────

  handle('dialog:confirm', async (args: any) => {
    const iconPath = is.dev
      ? join(__dirname, '../../resources/icons/icon.png')
      : join(process.resourcesPath, 'icons/icon.png')
    const result = await dialog.showMessageBox(mainWindow, {
      type: 'warning',
      buttons: ['Cancel', 'OK'],
      defaultId: 1,
      cancelId: 0,
      message: args.message ?? '',
      detail: args.detail,
      icon: nativeImage.createFromPath(iconPath),
    })
    return ok(result.response === 1)
  })

  // ─── Sessions ──────────────────────────────────────────────────────────────

  handle(IPC.SESSIONS_LIST, async () => ok(db.listSessions()))

  handle(IPC.SESSIONS_GET, async (args: any) => {
    const session = db.getSession(args.id)
    if (!session) return err(`Session not found: ${args.id}`)
    return ok(session)
  })

  handle(IPC.SESSIONS_CREATE, async (args: any) => {
    const session = db.createSession(args?.title)
    // 3.2: Apply global-scope skills automatically on new session
    const globalSkills = db.listSkills().filter((s) => s.scope === 'global' && s.isEnabled)
    if (globalSkills.length > 0) {
      db.applySkillToSession(session.id, globalSkills[0].id)
      db.stampSkillLastUsed(globalSkills[0].id)
      db.updateSession(session.id, { sessionType: 'skill', skillName: globalSkills[0].name })
    }
    // 3.3: Apply auto-trigger workflows automatically on new session
    const autoWorkflows = db.listWorkflows().filter((w) => w.trigger === 'auto' && w.isEnabled)
    if (autoWorkflows.length > 0) {
      db.applyWorkflowToSession(session.id, autoWorkflows[0].id)
      db.updateSession(session.id, { sessionType: 'workflow', workflowName: autoWorkflows[0].name })
    }
    return ok(session)
  })

  handle(IPC.SESSIONS_UPDATE, async (args: any) => {
    const updated = db.updateSession(args.id, {
      title: args.title,
      pinned: args.pinned,
      tags: args.tags,
    })
    if (!updated) return err(`Session not found: ${args.id}`)
    return ok(updated)
  })

  handle(IPC.SESSIONS_DELETE, async (args: any) => {
    const { promoteSessionById } = await import('./memory-promoter-ipc')
    await promoteSessionById(args.id, db)
    rlmManager.resetSession(args.id)
    db.deleteSession(args.id)
    return ok(undefined)
  })

  // ─── Messages ─────────────────────────────────────────────────────────────

  handle(IPC.MESSAGES_LIST, async (args: any) => ok(db.listMessages(args.sessionId)))

  handle(IPC.MESSAGES_ADD, async (args: any) => {
    const { sessionId, message } = args as { sessionId: string; message: any }
    const msg = db.addMessage(sessionId, message.role, message.content, message.metadata)
    return ok(msg)
  })

  handle(IPC.MESSAGES_DELETE, async (args: any) => {
    db.deleteMessage(args.id)
    return ok(undefined)
  })

  handle(IPC.MESSAGES_UPDATE_META, async (args: any) => {
    db.updateMessageMetadata(args.id, args.metadata)
    return ok(undefined)
  })

  // ─── RLM ──────────────────────────────────────────────────────────────────

  handle(IPC.RLM_QUERY, async (args: any) => {
    const { sessionId, queryId, prompt } = args as {
      sessionId: string
      queryId: string
      prompt: string
    }

    // Enforce max concurrent sessions limit
    const { rlm: rlmCfg } = db.getSettings()
    const maxConcurrent = rlmCfg.maxConcurrentSessions ?? 3
    if (rlmManager.inFlightCount() >= maxConcurrent) {
      mainWindow.webContents.send(IPC.EVT_RLM_ERROR, {
        sessionId,
        queryId,
        error: `Concurrency limit reached (${maxConcurrent} active session${
          maxConcurrent !== 1 ? 's' : ''
        }). Please wait for a running session to complete.`,
        code: 'CONCURRENCY_LIMIT',
      })
      return ok(undefined)
    }

    // Gather active document context
    // Large documents (CSV etc.) are excluded from the context string — the engine writes
    // read them from disk via injected file paths, avoiding context overflow.
    let ctx: string | undefined
    const sessionDocs = db.getSessionDocuments(sessionId)
    const activeDocs = sessionDocs.filter((d) => d.isActive && d.document.parseStatus === 'done')
    const largeDocs = activeDocs.filter((d) => d.document.mimeType === 'text/csv')
    const inlineDocs = activeDocs.filter((d) => d.document.mimeType !== 'text/csv')
    const largeDocumentPaths = largeDocs
      .map((d) => d.document.filePath)
      .filter((p): p is string => Boolean(p))

    // Gather active MCP servers: session-specific + global enabled servers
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

    // Gather active skill for this session
    const sessionSkill = db.getSessionSkill(sessionId)
    const skillInstructions = sessionSkill?.instructions
    const skillModelOverrides = sessionSkill?.modelOverrides as unknown as
      | Record<string, unknown>
      | undefined

    // Gather active workflow step for this session
    let workflowStep: Parameters<typeof rlmManager.sendQuery>[8] | undefined
    let workflowPrevOutput: string | undefined
    const restartWorkflow = (args as any)?.restartWorkflow === true
    let sw = db.getSessionWorkflow(sessionId)

    // ── Inline restart ────────────────────────────────────────────────────────
    // When the renderer passes restartWorkflow:true, reset the DB and Python
    // session right here — atomically in the same handler as the query. This is
    // the only reliable approach: a separate reset IPC call (sent before rlm:query)
    // can fail silently, leaving the DB in 'completed' state so workflow_step is
    // never set and the pipeline never chains past step 0.
    if (restartWorkflow && sw && sw.status !== 'idle') {
      log.info(
        `[workflow] Restart: resetting session ${sessionId} inline (was ${sw.status} step=${sw.currentStep})`
      )
      db.resetWorkflowSession(sessionId) // DB → status=idle, step=0
      rlmManager.resetSession(sessionId) // Python → wipe conversation history
      workflowSessions.delete(sessionId) // clear step accumulator
      sw = db.getSessionWorkflow(sessionId) // re-read: now idle/step=0
      log.info(`[workflow] Inline reset complete: status=${sw?.status} step=${sw?.currentStep}`)
    }

    log.info(
      `[workflow] rlm:query session=${sessionId} sw.status=${sw?.status ?? 'none'} sw.step=${sw?.currentStep ?? 'n/a'}`
    )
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
            `[workflow] No step found at order ${sw.currentStep} for workflow ${sw.workflowId}`
          )
        }
      } else {
        log.warn(`[workflow] Workflow not found: ${sw.workflowId}`)
      }
      // Transition idle → running and initialise the session accumulator
      if (sw.status === 'idle') {
        db.updateWorkflowSessionStatus(sessionId, 'running')
        workflowSessions.set(sessionId, { originalPrompt: prompt, stepOutputs: [] })
        log.info(
          `[workflow] Initialized session accumulator for ${sessionId}, prompt="${prompt.slice(0, 60)}"`
        )
      } else if (sw.status === 'running' && !workflowSessions.has(sessionId)) {
        // Defensive: re-initialize accumulator if it was lost (e.g. status was already
        // 'running' from a prior stuck state — the reset didn't transition through 'idle').
        // Without this, originalPrompt falls back to '' and Python rejects step 1 as empty.
        workflowSessions.set(sessionId, { originalPrompt: prompt, stepOutputs: [] })
        log.warn(
          `[workflow] Re-initialized session accumulator for ${sessionId} (was running but had no entry). prompt="${prompt.slice(0, 60)}"`
        )
      }
    } else if (sw?.status === 'completed') {
      log.warn(
        `[workflow] rlm:query called but workflow is already completed for session ${sessionId} — workflowStep will not be set`
      )
    } else if (sw?.status === 'paused') {
      // ── Human review step: user's message IS the review output ────────────
      const wf = db.getWorkflow(sw.workflowId)
      const humanStep = wf?.steps.find((s) => s.stepOrder === sw.currentStep)
      if (humanStep?.stepType === 'human_review') {
        log.info(
          `[workflow] Human review submitted for session ${sessionId} step ${sw.currentStep}`
        )
        const pending = humanReviewPending.get(sessionId)
        // Record human's input as the human_review step output
        const sessionData = workflowSessions.get(sessionId) ?? {
          originalPrompt: prompt,
          stepOutputs: [],
        }
        sessionData.stepOutputs.push({
          stepOrder: humanStep.stepOrder,
          stepName: humanStep.name,
          output: prompt,
        })
        workflowSessions.set(sessionId, sessionData)
        humanReviewPending.delete(sessionId)
        // Advance DB past the human_review step
        db.updateWorkflowSessionStatus(sessionId, 'running')
        const nextSw = db.advanceWorkflowStep(sessionId)
        if (!nextSw || nextSw.status === 'completed') {
          mainWindow.webContents.send(IPC.EVT_WORKFLOW_COMPLETE, {
            sessionId,
            workflowId: nextSw?.workflowId,
          })
          workflowSessions.delete(sessionId)
          return ok(undefined) // workflow done — no AI call needed
        }
        const nextWf = db.getWorkflow(nextSw.workflowId)
        const nextStep = nextWf?.steps.find((s) => s.stepOrder === nextSw.currentStep)
        if (!nextStep) {
          return ok(undefined)
        }
        // Rebuild accumulated output (includes the human's review response)
        const originalPromptForNext = pending?.originalPrompt ?? sessionData.originalPrompt
        const accumulatedOutput = sessionData.stepOutputs
          .map((s) => `### Step ${s.stepOrder + 1}: ${s.stepName}\n\n${s.output}`)
          .join('\n\n---\n\n')
        const nextQueryId = uuidv4()
        log.info(
          `[workflow] Advancing past human_review to step ${nextSw.currentStep} (${nextQueryId})`
        )
        mainWindow.webContents.send(IPC.EVT_WORKFLOW_STEP_START, {
          sessionId,
          queryId: nextQueryId,
          stepOrder: nextSw.currentStep,
        })
        rlmManager.sendQuery(
          sessionId,
          nextQueryId,
          originalPromptForNext,
          ctx,
          mcpServers,
          skillInstructions,
          skillModelOverrides,
          largeDocumentPaths.length > 0 ? largeDocumentPaths : undefined,
          {
            id: nextStep.id,
            stepOrder: nextStep.stepOrder,
            name: nextStep.name,
            promptTemplate: nextStep.promptTemplate,
            outputFormat: nextStep.outputFormat,
          },
          accumulatedOutput
        )
        return ok(undefined)
      }
    }

    // ── Context Budget Gate ─────────────────────────────────────────────────
    // Pre-flight check: ensure the total payload fits within the model's context
    // window. If not, apply progressive reduction (history trim, chunk selection).
    const currentModelId = (skillModelOverrides?.modelId as string) || rlmCfg?.modelId || ''
    const currentProvider = (rlmCfg?.provider || 'bedrock') as string

    let contextLimitOverride: number | undefined
    if (currentProvider === 'ollama') {
      try {
        contextLimitOverride = await getOllamaModelContextLimit(
          currentModelId,
          rlmCfg?.baseUrl || undefined
        )
      } catch {
        /* use registry default */
      }
    }

    if (inlineDocs.length > 0 || workflowPrevOutput) {
      const budgetResult = checkContextBudget({
        modelId: currentModelId,
        query: prompt,
        documents: inlineDocs.map((d) => ({
          filename: d.document.filename,
          content: d.document.content,
          mimeType: d.document.mimeType,
        })),
        workflowPrevOutput,
        conversationHistory: [], // RLM manages its own history in the REPL
        contextLimitOverride,
      })

      ctx = budgetResult.documentContext
      workflowPrevOutput = budgetResult.workflowPrevOutput

      if (budgetResult.warning) {
        log.info(`[budget-gate] ${budgetResult.warning}`)
        mainWindow.webContents.send(IPC.EVT_RLM_WARNING, {
          sessionId,
          queryId,
          message: budgetResult.warning,
        })
      }
      log.info(
        `[budget-gate] session=${sessionId} model=${currentModelId} ` +
          `total=${budgetResult.budget.totalEstimated}/${budgetResult.budget.effectiveLimit} ` +
          `docs=${budgetResult.budget.documentTokens} workflow=${budgetResult.budget.workflowTokens} ` +
          `fit=${budgetResult.fitsWithoutReduction}`
      )
    }

    rlmManager.sendQuery(
      sessionId,
      queryId,
      prompt,
      ctx,
      mcpServers,
      skillInstructions,
      skillModelOverrides,
      largeDocumentPaths.length > 0 ? largeDocumentPaths : undefined,
      workflowStep,
      workflowPrevOutput
    )
    return ok(undefined)
  })

  handle(IPC.RLM_CANCEL, async (args: any) => {
    rlmManager.cancelQuery(args.queryId)
    return ok(undefined)
  })

  handle(IPC.RLM_STATUS, async () => ok(rlmManager.getStatus()))

  handle(IPC.RLM_RESTART, async () => {
    const settings = db.getSettings()
    await rlmManager.reinitialize({
      pythonPath: settings.rlm.pythonPath || undefined,
      rlmPath: settings.rlm.rlmPath || undefined,
      provider: settings.rlm.provider || 'bedrock',
      modelId: settings.rlm.modelId,
      region: settings.rlm.awsRegion,
      baseUrl: settings.rlm.baseUrl || undefined,
      temperature: settings.rlm.temperature,
      maxTokens: settings.rlm.maxTokens,
      maxIterations: settings.rlm.maxIterations,
    })
    return ok(undefined)
  })

  // ─── Documents ────────────────────────────────────────────────────────────

  handle(IPC.DOCS_LIST, async () => ok(db.listDocuments()))

  handle(IPC.DOCS_LIST_SESSION, async (args: any) => {
    const sessionDocs = db.getSessionDocuments(args.sessionId)
    return ok(sessionDocs.map((sd) => ({ documentId: sd.document.id, active: sd.isActive })))
  })

  handle(IPC.DOCS_UPLOAD, async (args: any) => {
    const { filePath, filename, mimeType, size } = args as {
      filePath?: string
      filename: string
      mimeType: string
      size: number
    }

    if (size > MAX_FILE_SIZE_BYTES) {
      return err(`File too large (max ${MAX_FILE_SIZE_BYTES / 1024 / 1024} MB)`)
    }

    // Read file from disk path (Electron gives us the real path)
    const resolvedPath = filePath && filePath !== filename ? filePath : null
    let buffer: Buffer
    if (resolvedPath) {
      try {
        buffer = await readFile(resolvedPath)
      } catch (e) {
        return err(`Cannot read file: ${e instanceof Error ? e.message : String(e)}`)
      }
    } else {
      return err('filePath is required for document upload')
    }

    // Create placeholder record (parsing will update it)
    const doc = db.createDocument({
      filename,
      filePath: resolvedPath,
      size: buffer.length,
      mimeType,
      content: '',
      chunkCount: 0,
      parseStatus: 'parsing',
      metadata: {},
    })

    // Emit parsing-started event immediately
    mainWindow.webContents.send(IPC.EVT_DOC_PARSE_PROGRESS, {
      documentId: doc.id,
      status: 'parsing',
    })

    // Parse in worker thread (non-blocking)
    parseDocument({
      buffer,
      filename,
      mimeType,
      chunkSize: RLM_DEFAULT_CHUNK_SIZE,
      chunkOverlap: RLM_DEFAULT_CHUNK_OVERLAP,
    })
      .then((result) => {
        db.updateDocumentParsed(doc.id, result.content, result.chunkCount, 'done')
        mainWindow.webContents.send(IPC.EVT_DOC_PARSE_PROGRESS, {
          documentId: doc.id,
          status: 'done',
          chunkCount: result.chunkCount,
          metadata: result.metadata,
        })
      })
      .catch((parseErr) => {
        const msg = parseErr instanceof Error ? parseErr.message : String(parseErr)
        db.updateDocumentParsed(doc.id, '', 0, 'error', msg)
        mainWindow.webContents.send(IPC.EVT_DOC_PARSE_PROGRESS, {
          documentId: doc.id,
          status: 'error',
          error: msg,
        })
      })

    // Return public doc shape (without content field)
    const { content: _c, ...publicDoc } = doc
    return ok(publicDoc)
  })

  handle(IPC.DOCS_REMOVE, async (args: any) => {
    db.deleteDocument(args.id)
    return ok(undefined)
  })

  handle(IPC.DOCS_GET_CHUNK, async (args: any) => {
    const { filename, chunkIndex, sessionId } = args as {
      filename: string
      chunkIndex: number
      sessionId?: string
    }
    // Find document by filename — prefer session-scoped lookup, fall back to global
    let content: string | undefined
    if (sessionId) {
      const sessionDocs = db.getSessionDocuments(sessionId)
      const sessionDoc = sessionDocs.find((d) => d.document.filename === filename)
      if (sessionDoc?.document.content) {
        content = sessionDoc.document.content
      }
    }
    if (!content) {
      const allDocs = db.listDocuments()
      // Try exact match first, then case-insensitive
      let doc = allDocs.find((d) => d.filename === filename)
      if (!doc) {
        doc = allDocs.find((d) => d.filename.toLowerCase() === filename.toLowerCase())
      }
      if (!doc) return ok(null)
      const fullDoc = db.getDocument(doc.id) as (typeof doc & { content: string }) | null
      if (!fullDoc?.content) return ok(null)
      content = fullDoc.content
    }
    // Split into chunks (same logic as context-budget-gate: 8000 chars, 200 overlap)
    const chunkSize = CONTEXT_SELECTOR_CHUNK_SIZE
    const overlap = CONTEXT_SELECTOR_CHUNK_OVERLAP
    const chunks: Array<{ content: string; charStart: number; charEnd: number }> = []
    let start = 0
    while (start < content.length) {
      const end = Math.min(start + chunkSize, content.length)
      chunks.push({ content: content.slice(start, end), charStart: start, charEnd: end })
      if (end >= content.length) break
      start = end - overlap
    }
    // chunkIndex is 1-based from citations
    const idx = chunkIndex - 1
    if (idx < 0 || idx >= chunks.length) return ok(null)
    return ok(chunks[idx])
  })

  handle(IPC.DOCS_TOGGLE_SESSION, async (args: any) => {
    const { documentId, sessionId, active } = args as {
      documentId: string
      sessionId: string
      active: boolean
    }
    db.attachDocumentToSession(sessionId, documentId, active)
    return ok(undefined)
  })

  // ─── AWS Credentials ──────────────────────────────────────────────────────

  handle(IPC.CREDS_AWS_STATUS, async () => {
    const status = await CredentialStore.getAwsCredentialStatus()
    return ok(status)
  })

  handle(IPC.CREDS_AWS_SAVE, async (args: any) => {
    await CredentialStore.saveAwsCredentials(args as AwsCredentials)
    // Reinitialize the bridge so it picks up the new credentials immediately
    try {
      const settings = db.getSettings()
      await rlmManager.reinitialize({
        provider: settings.rlm.provider || 'bedrock',
        modelId: settings.rlm.modelId,
        region: settings.rlm.awsRegion,
        baseUrl: settings.rlm.baseUrl || undefined,
        temperature: settings.rlm.temperature,
        maxTokens: settings.rlm.maxTokens,
        maxIterations: settings.rlm.maxIterations,
      })
    } catch (err) {
      log.warn('Bridge reinit after credential save failed:', err)
    }
    if (evalWorkerManager) {
      evalWorkerManager
        .refreshCredentials()
        .catch((e: unknown) => log.warn('Eval worker credential refresh failed:', e))
    }
    return ok(undefined)
  })

  handle(IPC.CREDS_AWS_CLEAR, async () => {
    await CredentialStore.deleteAwsCredentials()
    try {
      await rlmManager.reinitialize({})
    } catch (err) {
      log.warn('Bridge reinit after credential clear failed:', err)
    }
    if (evalWorkerManager) {
      evalWorkerManager
        .refreshCredentials()
        .catch((e: unknown) => log.warn('Eval worker credential refresh failed:', e))
    }
    return ok(undefined)
  })

  handle(IPC.CREDS_AWS_TEST, async () => {
    const result = await testAwsConnection()
    return ok(result)
  })

  // ─── API Tokens ───────────────────────────────────────────────────────────

  handle(IPC.CREDS_TOKENS_LIST, async () => {
    const tokens = await CredentialStore.listTokens()
    return ok(tokens)
  })

  handle(IPC.CREDS_TOKENS_SAVE, async (args: any) => {
    const { label, envVar, value, description } = args as {
      label: string
      envVar: string
      value: string
      description?: string
    }
    const token = await CredentialStore.saveToken({
      label,
      envVar: envVar || CredentialStore.normalizeLabel(label),
      value,
      description,
    })
    if (evalWorkerManager) {
      evalWorkerManager
        .refreshCredentials()
        .catch((e: unknown) => log.warn('Eval worker credential refresh failed:', e))
    }
    return ok(token)
  })

  handle(IPC.CREDS_ENCRYPTION_AVAILABLE, async () => ok(CredentialStore.isEncryptionAvailable()))

  handle(IPC.CREDS_TOKENS_DELETE, async (args: any) => {
    await CredentialStore.deleteToken(args.id)
    if (evalWorkerManager) {
      evalWorkerManager
        .refreshCredentials()
        .catch((e: unknown) => log.warn('Eval worker credential refresh failed:', e))
    }
    return ok(undefined)
  })

  // ─── MCP Servers ──────────────────────────────────────────────────────────

  handle(IPC.MCP_LIST, async () => ok(db.listMcpServers()))

  handle(IPC.MCP_ADD, async (args: any) => {
    const server = db.createMcpServer(args)
    return ok(server)
  })

  handle(IPC.MCP_UPDATE, async (args: any) => {
    const { id, ...updates } = args as { id: string; [key: string]: unknown }
    const updated = db.updateMcpServer(id, updates)
    if (!updated) return err(`MCP server not found: ${id}`)
    return ok(updated)
  })

  handle(IPC.MCP_REMOVE, async (args: any) => {
    // Also clean up stored secrets
    await CredentialStore.deleteMcpSecrets(args.id)
    db.deleteMcpServer(args.id)
    return ok(undefined)
  })

  handle(IPC.MCP_TOGGLE, async (args: any) => {
    const { id, enabled } = args as { id: string; enabled: boolean }
    const server = db.getMcpServer(id)
    if (!server) return err(`MCP server not found: ${id}`)
    db.toggleMcpServer(id, enabled)
    return ok({ ...server, isEnabled: enabled })
  })

  handle(IPC.MCP_TEST, async (args: any) => {
    // Lightweight connectivity test — just verify config is valid
    const { id } = args as { id: string }
    const server = db.getMcpServer(id)
    if (!server) return err(`MCP server not found: ${id}`)
    if (server.transport === 'stdio' && !server.command) {
      return err('stdio transport requires a command')
    }
    if (server.transport === 'sse' && !server.url) {
      return err('sse transport requires a URL')
    }
    return ok({ reachable: true })
  })

  handle(IPC.MCP_LIST_SESSION, async (args: any) => {
    const raw = db.getSessionMcpServers(args.sessionId)
    const links = raw.map((l) => ({ serverId: l.server.id, isActive: l.isActive }))
    return ok(links)
  })

  handle(IPC.MCP_TOGGLE_SESSION, async (args: any) => {
    const { sessionId, serverId, active } = args as {
      sessionId: string
      serverId: string
      active: boolean
    }
    db.attachMcpToSession(sessionId, serverId, active)
    return ok(undefined)
  })

  handle(IPC.MCP_LIST_TOOLS, async (args: any) => {
    // Tools are reported by the bridge at runtime; here we just return DB metadata
    const { sessionId } = args as { sessionId: string }
    const links = db.getSessionMcpServers(sessionId)
    return ok(links)
  })

  handle(IPC.MCP_SAVE_SECRETS, async (args: any) => {
    const { serverId, secrets } = args as {
      serverId: string
      secrets: Array<{ key: string; type: 'env' | 'header'; value: string }>
    }
    await CredentialStore.saveMcpSecrets(serverId, secrets)
    // Re-send header secrets to bridge so SSE servers added after startup
    // receive their auth headers on next connection attempt.
    try {
      await rlmManager.updateCredentials()
    } catch (_) {}
    return ok(undefined)
  })

  handle(IPC.MCP_DELETE_SECRETS, async (args: any) => {
    await CredentialStore.deleteMcpSecrets(args.serverId)
    return ok(undefined)
  })

  handle(IPC.MCP_LIST_SECRET_KEYS, async (args: any) => {
    const keys = await CredentialStore.listMcpSecretKeys(args.serverId)
    return ok(keys)
  })

  // ─── Settings ─────────────────────────────────────────────────────────────

  handle(IPC.SETTINGS_GET, async () => ok(db.getSettings()))

  handle(IPC.SETTINGS_SAVE, async (args: any) => {
    const current = db.getSettings()
    const merged = deepMerge(
      current as unknown as Record<string, unknown>,
      args as Record<string, unknown>
    ) as unknown as AppSettings
    db.saveSettings(merged)
    if (args?.preferences?.theme) applyNativeTheme(merged.preferences?.theme)

    // ── RLM config hot-reload ───────────────────────────────────────────────
    // When RLM is the active engine and its config changes, reinitialize the
    // bridge so the new provider/model/credentials take effect immediately
    // (same pattern as NAE config-change handling below).
    if (!merged.nae?.enabled && rlmManager.isRunning()) {
      const prevRlm = current?.rlm
      const nextRlm = merged.rlm
      if (nextRlm) {
        const rlmConfigChanged =
          prevRlm?.provider !== nextRlm.provider ||
          prevRlm?.modelId !== nextRlm.modelId ||
          prevRlm?.awsRegion !== nextRlm.awsRegion ||
          prevRlm?.baseUrl !== nextRlm.baseUrl ||
          prevRlm?.temperature !== nextRlm.temperature ||
          prevRlm?.maxTokens !== nextRlm.maxTokens ||
          prevRlm?.maxIterations !== nextRlm.maxIterations
        if (rlmConfigChanged) {
          log.info('SETTINGS_SAVE: RLM config changed — reinitializing bridge…')
          rlmManager
            .reinitialize({
              provider: nextRlm.provider || 'bedrock',
              modelId: nextRlm.modelId,
              region: nextRlm.awsRegion,
              baseUrl: nextRlm.baseUrl || undefined,
              temperature: nextRlm.temperature,
              maxTokens: nextRlm.maxTokens,
              maxIterations: nextRlm.maxIterations,
            })
            .catch((e: unknown) => log.error('RLM reinit on config change failed:', e))
        }
      }
    }

    // ── Live engine switching + config hot-reload (NAE) ────────────────────
    // • Toggled ON  → start NAE immediately
    // • Toggled OFF → stop  NAE immediately
    // • Config-only change while enabled → reinitialize with new settings
    //   (provider, model, context budget, etc.) so no restart is needed.
    if (naeManager) {
      const wasEnabled = current?.nae?.enabled === true
      const isEnabled = merged.nae?.enabled === true

      if (isEnabled && !wasEnabled) {
        const nae = merged.nae!
        log.info('SETTINGS_SAVE: nae.enabled toggled ON — starting NAE…')
        naeManager
          .reinitialize({
            provider: nae.provider,
            modelId: nae.modelId,
            baseUrl: nae.baseUrl,
            contextBudgetCeiling: nae.contextBudgetCeiling,
            maxOutputTokens: nae.maxOutputTokens,
            compactionWarnThreshold: nae.compactionWarnThreshold,
            maxSubAgents: nae.maxSubAgents,
            subAgentParallelism: nae.subAgentParallelism,
            mcpToolTimeout: nae.mcpToolTimeout,
          })
          .catch((e: unknown) => log.error('NAE start-on-enable failed:', e))
      } else if (!isEnabled && wasEnabled) {
        log.info('SETTINGS_SAVE: nae.enabled toggled OFF — stopping NAE, starting RLM…')
        naeManager.shutdown().catch((e: unknown) => log.warn('NAE stop-on-disable failed:', e))
        // Start RLM if it is not already running (it was skipped at startup when NAE was active)
        if (!rlmManager.isRunning()) {
          const rlm = merged.rlm
          rlmManager
            .start({
              pythonPath: rlm?.pythonPath || undefined,
              rlmPath: rlm?.rlmPath || undefined,
              provider: rlm?.provider || 'bedrock',
              modelId: rlm?.modelId,
              region: rlm?.awsRegion,
              baseUrl: rlm?.baseUrl || undefined,
              temperature: rlm?.temperature,
              maxTokens: rlm?.maxTokens,
              maxIterations: rlm?.maxIterations,
            })
            .catch((e: unknown) => log.error('RLM start-on-nae-disable failed:', e))
        }
      } else if (isEnabled && wasEnabled && naeManager.isRunning()) {
        // Config-only change while NAE is running — reinit to pick up new model/provider/budget
        const prev = current?.nae
        const next = merged.nae!
        const configChanged =
          prev?.provider !== next.provider ||
          prev?.modelId !== next.modelId ||
          prev?.baseUrl !== next.baseUrl ||
          prev?.contextBudgetCeiling !== next.contextBudgetCeiling ||
          prev?.maxOutputTokens !== next.maxOutputTokens ||
          prev?.compactionWarnThreshold !== next.compactionWarnThreshold ||
          prev?.maxSubAgents !== next.maxSubAgents ||
          prev?.subAgentParallelism !== next.subAgentParallelism ||
          prev?.mcpToolTimeout !== next.mcpToolTimeout
        if (configChanged) {
          log.info('SETTINGS_SAVE: NAE config changed while enabled — reinitializing…')
          naeManager
            .reinitialize({
              provider: next.provider,
              modelId: next.modelId,
              baseUrl: next.baseUrl,
              contextBudgetCeiling: next.contextBudgetCeiling,
              maxOutputTokens: next.maxOutputTokens,
              compactionWarnThreshold: next.compactionWarnThreshold,
              maxSubAgents: next.maxSubAgents,
              subAgentParallelism: next.subAgentParallelism,
              mcpToolTimeout: next.mcpToolTimeout,
            })
            .catch((e: unknown) => log.error('NAE reinit on config change failed:', e))
        }
      }
    }

    return ok(merged)
  })

  // ─── App ──────────────────────────────────────────────────────────────────

  handle(IPC.APP_OPEN_LOGS, async () => {
    shell.showItemInFolder(getLogFilePath())
    return ok(undefined)
  })

  handle(IPC.APP_GET_VERSION, async () => ok(app.getVersion()))

  handle(IPC.APP_CHECK_UPDATE, async () => {
    // Handled by electron-updater; this is a manual trigger
    return ok({ hasUpdate: false })
  })

  handle(IPC.APP_RESET_DATA, async () => {
    db.clearAllData()
    evalDb?.clearAllData()
    // NAE learned preferences, lessons and episode files
    await rm(join(app.getPath('userData'), 'memory'), { recursive: true, force: true })
    return ok(undefined)
  })

  // ─── Workflow step-chaining orchestration ──────────────────────────────────
  // When the Python bridge completes a workflow step, this callback is invoked
  // from the main process (rlm-manager.ts) to:
  //   1. Advance the DB step counter
  //   2. Emit EVT_WORKFLOW_COMPLETE to renderer if all steps are done
  //   3. Otherwise build context and fire sendQuery() for the next step automatically
  rlmManager.setWorkflowStepCallback(({ sessionId, stepId, stepOrder, output }) => {
    // ── 1. Record the just-completed step's output ─────────────────────────
    // Look up the step name before advancing so we can label it in the log.
    const currentSw = db.getSessionWorkflow(sessionId)
    const currentWf = currentSw ? db.getWorkflow(currentSw.workflowId) : null
    const completedStep = currentWf?.steps.find((s) => s.id === stepId)
    const completedStepName = completedStep?.name ?? `Step ${stepOrder + 1}`

    const sessionData = workflowSessions.get(sessionId)
    log.info(
      `[workflow] stepCallback: session=${sessionId} stepOrder=${stepOrder} name="${completedStepName}" hasSessionData=${!!sessionData}`
    )
    if (sessionData) {
      sessionData.stepOutputs.push({ stepOrder, stepName: completedStepName, output })
    } else {
      log.warn(
        `[workflow] No session accumulator for ${sessionId} at step ${stepOrder} — re-initialising from output`
      )
    }

    // ── 2. Advance the DB step counter ────────────────────────────────────
    const nextSw = db.advanceWorkflowStep(sessionId)

    if (!nextSw || nextSw.status === 'completed') {
      // All steps done — notify renderer
      mainWindow.webContents.send(IPC.EVT_WORKFLOW_COMPLETE, {
        sessionId,
        workflowId: nextSw?.workflowId,
      })
      // Clean up accumulated data for this session
      workflowSessions.delete(sessionId)
      return
    }

    // ── 3. Get the next step definition ───────────────────────────────────
    const wf = db.getWorkflow(nextSw.workflowId)
    const nextStep = wf?.steps.find((s) => s.stepOrder === nextSw.currentStep)
    if (!nextStep) {
      log.warn(
        `[workflow] No step found at order ${nextSw.currentStep} for workflow ${nextSw.workflowId}`
      )
      return
    }

    // ── 4. Rebuild document context for this session ───────────────────────
    const sessionDocs = db.getSessionDocuments(sessionId)
    const activeDocs = sessionDocs.filter((d) => d.isActive && d.document.parseStatus === 'done')
    const largeDocumentPaths = activeDocs
      .filter((d) => d.document.mimeType === 'text/csv')
      .map((d) => d.document.filePath)
      .filter((p): p is string => Boolean(p))
    const inlineDocs = activeDocs.filter((d) => d.document.mimeType !== 'text/csv')

    // ── 5. Rebuild MCP server list for this session ────────────────────────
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

    // ── 6. Get skill overrides ─────────────────────────────────────────────
    const sessionSkill = db.getSessionSkill(sessionId)
    const skillInstructions = sessionSkill?.instructions
    const skillModelOverrides = sessionSkill?.modelOverrides as unknown as
      | Record<string, unknown>
      | undefined

    // ── 7. Build the accumulated context for {{prev_output}} ───────────────
    // Pass ALL prior step outputs concatenated, not just the immediately previous
    // step. This ensures the final (and every subsequent) step has the full
    // picture rather than only the last step's isolated output.
    // For example, if Step 2 is a condition check that outputs "YES", the final
    // step still receives Step 1's full analysis alongside the condition result.
    const originalPrompt = sessionData?.originalPrompt || output.slice(0, 200)
    if (!sessionData?.originalPrompt) {
      log.warn(
        `[workflow] originalPrompt was empty for session ${sessionId} step ${stepOrder} — using step output as fallback query`
      )
    }
    const accumulatedOutput =
      sessionData && sessionData.stepOutputs.length > 0
        ? sessionData.stepOutputs
            .map((s) => `### Step ${s.stepOrder + 1}: ${s.stepName}\n\n${s.output}`)
            .join('\n\n---\n\n')
        : output

    // ── Budget gate for workflow step context ──────────────────────────────
    const stepSettings = db.getSettings()
    const stepModelId = stepSettings.rlm?.modelId || ''
    const stepBudgetResult = checkContextBudget({
      modelId: stepModelId,
      query: originalPrompt,
      documents: inlineDocs.map((d) => ({
        filename: d.document.filename,
        content: d.document.content,
        mimeType: d.document.mimeType,
      })),
      workflowPrevOutput: accumulatedOutput,
    })
    const ctx = stepBudgetResult.documentContext
    const budgetedAccumulatedOutput = stepBudgetResult.workflowPrevOutput ?? accumulatedOutput

    if (stepBudgetResult.warning) {
      log.info(`[budget-gate][workflow-step] ${stepBudgetResult.warning}`)
    }

    // ── 8. Human review gate ───────────────────────────────────────────────
    // If the next step is a human_review, pause the workflow and send the
    // rendered review template to the renderer as a chat message.  The
    // pipeline resumes when the human types their response (rlm:query with
    // sw.status === 'paused' branch above).
    if (nextStep.stepType === 'human_review') {
      db.updateWorkflowSessionStatus(sessionId, 'paused')
      const renderedPrompt = nextStep.promptTemplate
        .replaceAll('{{prev_output}}', accumulatedOutput)
        .replaceAll('{{input}}', originalPrompt)
      humanReviewPending.set(sessionId, { originalPrompt, accumulatedOutput })
      log.info(`[workflow] Pausing for human_review at step ${nextSw.currentStep}`)
      mainWindow.webContents.send(IPC.EVT_WORKFLOW_HUMAN_REVIEW, {
        sessionId,
        stepId: nextStep.id,
        stepOrder: nextStep.stepOrder,
        stepName: nextStep.name,
        renderedPrompt,
      })
      return // do NOT call sendQuery — wait for human
    }

    // ── 9. Fire the next step query ────────────────────────────────────────
    const nextQueryId = uuidv4()
    log.info(
      `[workflow] Auto-advancing to step ${nextSw.currentStep} (query ${nextQueryId}) for session ${sessionId}`
    )
    // Notify renderer BEFORE sendQuery so startStreaming is called before
    // the first rlm:iteration arrives — otherwise iteration events are dropped.
    mainWindow.webContents.send(IPC.EVT_WORKFLOW_STEP_START, {
      sessionId,
      queryId: nextQueryId,
      stepOrder: nextSw.currentStep,
    })
    rlmManager.sendQuery(
      sessionId,
      nextQueryId,
      originalPrompt,
      ctx,
      mcpServers,
      skillInstructions,
      skillModelOverrides,
      largeDocumentPaths.length > 0 ? largeDocumentPaths : undefined,
      {
        id: nextStep.id,
        stepOrder: nextStep.stepOrder,
        name: nextStep.name,
        promptTemplate: nextStep.promptTemplate,
        outputFormat: nextStep.outputFormat,
      },
      budgetedAccumulatedOutput // budget-managed accumulated prior-step context → {{prev_output}}
    )
  })
}

// ─── Utility ──────────────────────────────────────────────────────────────────

function deepMerge<T extends Record<string, unknown>>(target: T, source: Partial<T>): T {
  const result = { ...target }
  for (const key in source) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      const sv = source[key]
      const tv = target[key]
      if (sv && typeof sv === 'object' && !Array.isArray(sv) && tv && typeof tv === 'object') {
        ;(result as Record<string, unknown>)[key] = deepMerge(
          tv as Record<string, unknown>,
          sv as Record<string, unknown>
        )
      } else if (sv !== undefined) {
        ;(result as Record<string, unknown>)[key] = sv
      }
    }
  }
  return result
}
