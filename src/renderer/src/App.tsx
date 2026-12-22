import { useEffect, useRef, useCallback, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { AlertCircle, CheckCircle2, X } from 'lucide-react'
import { TooltipProvider } from './components/ui/Tooltip'
import {
  useChatStore,
  optimisticallyCancelledQueryIds,
  pendingIterationBuffer,
} from './store/chatStore'
import { useDocumentStore } from './store/documentStore'
import { useRLMStore } from './store/rlmStore'
import { useSettingsStore } from './store/settingsStore'
import { useCredentialStore } from './store/credentialStore'
import { useMcpStore } from './store/mcpStore'
import { useSkillStore } from './store/skillStore'
import { useWorkflowStore } from './store/workflowStore'
import { useActivityStore } from './store/activityStore'
import { useEvalStore } from './store/evalStore'
import { SplashScreen } from './components/SplashScreen'
import { Sidebar } from './components/Sidebar'
import { ChatWindow } from './components/ChatWindow'
import { DocumentPanel } from './components/DocumentPanel'
import { StatusBar } from './components/StatusBar'
import { ReplConsole } from './components/ReplConsole'
import { SettingsModal } from './components/settings/SettingsModal'
import { ActivityBar, type AppView } from './components/ActivityBar'
import { SkillsStudio } from './components/skills/SkillsStudio'
import { WorkflowBuilder } from './components/workflows/WorkflowBuilder'
import { ActivityCenter } from './components/ActivityCenter'
import { EvalStudio } from './components/evals/EvalStudio'
import { BoardStudio } from './components/boards/BoardStudio'
import { UsageDashboard } from './components/UsageDashboard'
import { useNativeAgentStore } from './store/nativeAgentStore'
import type {
  IterationUpdate,
  Message,
  RLMStatusInfo,
  ConsoleLogEntry,
  DocumentParseStatus,
  McpStatusInfo,
  NativeAgentStatusInfo,
  NaeFinalPayload,
  NaeChunkPayload,
  NaeErrorPayload,
  NaeToolCallPayload,
  NaeSubAgentPayload,
  NaePlotPayload,
  NaeFileReadyPayload,
  TokenBudgetInfo,
  NaeAgentPlanPayload,
  NaeAgentStatePayload,
} from '@shared/types'
import { IPC } from '@shared/constants'

// Background completion toast entry
interface BackgroundToast {
  id: string
  sessionId: string
  sessionTitle: string
}

// Store error toast entry
interface ErrorToast {
  id: string
  message: string
  source: 'skill' | 'workflow'
}

const THEME_CLASSES = {
  dark: 'dark',
  light: 'light',
  system: '',
} as const

export default function App() {
  const { settings, isSettingsOpen } = useSettingsStore()
  const { statusInfo, setStatusInfo, addConsoleLog } = useRLMStore()
  // Once true, the full-screen splash never re-appears (engine switches use the status bar instead)
  const [appBooted, setAppBooted] = useState(false)
  const {
    addIteration,
    flushIterations,
    addMessage,
    stopStreaming,
    startStreaming,
    appendStreamText,
    setSessions,
    currentSessionId,
    setCurrentSession,
    setMessages,
    stopAllStreaming,
    pendingAutoSends,
    consumeAutoSend,
  } = useChatStore()

  // RAF-based iteration flush scheduler.
  // A single requestAnimationFrame is kept alive while any session is streaming.
  // When an iteration arrives it is buffered (no React re-render); the next RAF
  // callback flushes all buffered iterations in one batched Zustand set().
  // This caps re-renders at the display refresh rate (~60 fps) regardless of
  // how fast the Python bridge sends iteration events.
  const rafIdRef = useRef<number | null>(null)

  const scheduleFlush = useCallback(() => {
    if (rafIdRef.current !== null) return // already scheduled
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = null
      // Only flush if there is actually something buffered
      if (Object.keys(pendingIterationBuffer).length > 0) {
        flushIterations()
      }
    })
  }, [flushIterations])
  const { addEntry: addActivityEntry, updateEntry: updateActivityEntry } = useActivityStore()
  const { updateDocumentStatus, setSessionDocuments } = useDocumentStore()
  const { setAwsStatus } = useCredentialStore()
  const { setServers, setServerStatus, setSessionLinks } = useMcpStore()
  const mountedRef = useRef(false)
  const [activeView, setActiveView] = useState<AppView>('chat')
  const [backgroundToasts, setBackgroundToasts] = useState<BackgroundToast[]>([])
  const [errorToasts, setErrorToasts] = useState<ErrorToast[]>([])

  // ── Surface store errors as dismissible toasts (B3) ───────────────────────
  const skillError = useSkillStore((s) => s.error)
  const workflowError = useWorkflowStore((s) => s.error)
  const { clearError: clearSkillError } = useSkillStore()
  const { clearError: clearWorkflowError } = useWorkflowStore()

  useEffect(() => {
    if (!skillError) return
    const id = crypto.randomUUID()
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setErrorToasts((prev) => [...prev, { id, message: skillError, source: 'skill' }])
    clearSkillError()
    const t = setTimeout(() => setErrorToasts((prev) => prev.filter((e) => e.id !== id)), 6000)
    return () => clearTimeout(t)
  }, [skillError])

  useEffect(() => {
    if (!workflowError) return
    const id = crypto.randomUUID()
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setErrorToasts((prev) => [...prev, { id, message: workflowError, source: 'workflow' }])
    clearWorkflowError()
    const t = setTimeout(() => setErrorToasts((prev) => prev.filter((e) => e.id !== id)), 6000)
    return () => clearTimeout(t)
  }, [workflowError])

  // ── Load messages when session changes (sidebar click / new chat) ──────────
  useEffect(() => {
    if (!currentSessionId) {
      setMessages([])
      setSessionDocuments([])
      setSessionLinks([])
      return
    }
    window.api
      .invoke('messages:list', { sessionId: currentSessionId })
      .then((result) => {
        if (result.ok) setMessages(result.data)
      })
      .catch(() => {
        /* non-fatal */
      })
    window.api
      .invoke('documents:list-session', { sessionId: currentSessionId })
      .then((result) => {
        if (result.ok) setSessionDocuments(result.data)
      })
      .catch(() => {
        /* non-fatal */
      })
    window.api
      .invoke('mcp:list-session', { sessionId: currentSessionId })
      .then((result) => {
        if (result.ok) setSessionLinks(result.data)
      })
      .catch(() => {
        /* non-fatal */
      })

    // Load session skill and workflow bindings
    useSkillStore.getState().loadSessionSkill(currentSessionId)
    useWorkflowStore.getState().loadSessionWorkflow(currentSessionId)
  }, [currentSessionId, setMessages, setSessionDocuments, setSessionLinks])

  // ── Apply theme ────────────────────────────────────────────────────────────
  useEffect(() => {
    const root = document.documentElement
    const theme = settings?.preferences?.theme ?? 'system'
    const media = window.matchMedia('(prefers-color-scheme: dark)')

    const apply = () => {
      root.classList.remove('dark', 'light')
      if (theme === 'system') {
        root.classList.add(media.matches ? 'dark' : 'light')
      } else {
        root.classList.add(THEME_CLASSES[theme] ?? 'dark')
      }
    }
    apply()

    if (theme !== 'system') return
    media.addEventListener('change', apply)
    return () => media.removeEventListener('change', apply)
  }, [settings?.preferences?.theme])

  // ── Apply font-size ────────────────────────────────────────────────────────
  useEffect(() => {
    const fontSize = settings?.preferences?.fontSize ?? 'medium'
    const root = document.documentElement
    root.classList.remove('font-sm', 'font-md', 'font-lg')
    const map = { small: 'font-sm', medium: 'font-md', large: 'font-lg' }
    root.classList.add(map[fontSize] ?? 'font-md')
  }, [settings?.preferences?.fontSize])

  // ── Bootstrap: load settings + sessions + aws status ─────────────────────
  useEffect(() => {
    if (mountedRef.current) return
    mountedRef.current = true

    const bootstrap = async () => {
      try {
        const settingsResult = await window.api.invoke('settings:get')
        if (settingsResult.ok) {
          useSettingsStore.getState().setSettings(settingsResult.data)
          // Set NAE enabled state immediately from settings so the engine picker
          // shows the correct engine on startup — before the NAE bridge finishes
          // starting (which happens on a 1500ms delay in the main process).
          const naeEnabled = settingsResult.data?.nae?.enabled ?? true
          useNativeAgentStore.getState().setEnabled(naeEnabled)
        }
      } catch (_) {
        /* non-fatal */
      }

      try {
        const sessResult = await window.api.invoke('sessions:list')
        if (sessResult.ok) setSessions(sessResult.data)
      } catch (_) {
        /* non-fatal */
      }

      try {
        const awsResult = await window.api.invoke('credentials:aws-status')
        if (awsResult.ok) setAwsStatus(awsResult.data)
      } catch (_) {
        /* non-fatal */
      }

      try {
        const tokResult = await window.api.invoke('credentials:list-tokens')
        if (tokResult.ok) useCredentialStore.getState().setTokens(tokResult.data)
      } catch (_) {
        /* non-fatal */
      }

      try {
        const docsResult = await window.api.invoke('documents:list')
        if (docsResult.ok) useDocumentStore.getState().setDocuments(docsResult.data)
      } catch (_) {
        /* non-fatal */
      }

      try {
        const mcpResult = await window.api.invoke('mcp:list')
        if (mcpResult.ok) useMcpStore.getState().setServers(mcpResult.data)
      } catch (_) {
        /* non-fatal */
      }

      // Load skills and workflows
      try {
        await useSkillStore.getState().loadSkills()
      } catch (_) {
        /* non-fatal */
      }
      try {
        await useWorkflowStore.getState().loadWorkflows()
      } catch (_) {
        /* non-fatal */
      }

      // Sync initial RLM status (handles race where ready fires before listeners)
      try {
        const rlmResult = await window.api.invoke('rlm:status')
        if (rlmResult.ok) useRLMStore.getState().setStatusInfo(rlmResult.data)
      } catch (_) {
        /* non-fatal */
      }

      // Sync initial NAE status (handles race where ready fires before listeners)
      try {
        const naeResult = await window.api.invoke('nae:status')
        if (naeResult.ok) {
          useNativeAgentStore.getState().setStatusInfo(naeResult.data)
          // Mirror the live nae:status-change listener: if NAE is already running
          // (ready/busy) when the renderer polls, also sync isEnabled so that
          // ChatWindow.isReady resolves correctly without waiting for the next event.
          if (naeResult.data.status === 'ready' || naeResult.data.status === 'busy') {
            useNativeAgentStore.getState().setEnabled(true)
          }
        }
      } catch (_) {
        /* non-fatal */
      }
    }

    bootstrap()
  }, [setSessions, setAwsStatus, setServers])

  // ── IPC: RLM status changes ───────────────────────────────────────────────
  const handleStatusChange = useCallback(
    (info: RLMStatusInfo) => {
      setStatusInfo(info)
      // When the bridge crashes or restarts, stop all streaming sessions and
      // mark them as interrupted so the sidebar can show a warning badge.
      if (
        info.status === 'restarting' ||
        info.status === 'error' ||
        info.status === 'crashed-max-retries'
      ) {
        stopAllStreaming()
      }
    },
    [setStatusInfo, stopAllStreaming]
  )
  // ── IPC: MCP status change ───────────────────────────────────────────────
  const handleMcpStatusChange = useCallback(
    (info: McpStatusInfo) => {
      setServerStatus(info)
    },
    [setServerStatus]
  )
  // ── IPC: RLM iteration (thinking step) ───────────────────────────────────
  const handleIteration = useCallback(
    (update: IterationUpdate) => {
      // Buffer the iteration WITHOUT triggering a React re-render, then
      // schedule a single RAF flush that batches all buffered iterations
      // into one Zustand set(). Caps streaming re-renders at ~60 fps.
      addIteration(update.sessionId, update)
      scheduleFlush()
    },
    [addIteration, scheduleFlush]
  )

  // ── IPC: RLM final answer ─────────────────────────────────────────────────
  const handleFinal = useCallback(
    async (data: {
      queryId: string
      sessionId: string
      content: string
      usage?: { inputTokens: number; outputTokens: number }
    }) => {
      const { queryId, sessionId, content, usage } = data
      const now = new Date().toISOString()

      // Flush any iterations still sitting in the pending buffer (not yet
      // committed to Zustand via RAF) so plots from the last iteration are
      // not lost when handleFinal reads streamingBySession immediately after.
      flushIterations()

      // Capture iterations BEFORE stopStreaming wipes the slot for this session
      const sessionStreaming = useChatStore.getState().streamingBySession[sessionId]
      const iterations =
        sessionStreaming?.queryId === queryId ? (sessionStreaming?.iterations ?? []) : []
      // Collect all plots from all iterations — duplicates are prevented at the
      // Python level (captured figures are deleted from self.locals immediately
      // after capture, so the same figure cannot appear in multiple iterations).
      const rlmPlots = iterations.flatMap((iter) => iter.plots ?? [])

      // ── Workflow step annotation ──────────────────────────────────────────
      // Use workflowStepOrder from the payload (stored in inFlightQueries at
      // sendQuery time) rather than reading the local store — EVT_WORKFLOW_STEP_COMPLETE
      // which advances the local store arrives AFTER EVT_RLM_FINAL, so reading
      // sw.currentStep here would always see the previous step's value.
      const wfState = useWorkflowStore.getState()
      const sw = wfState.sessionWorkflows[sessionId]
      const wf = sw ? wfState.workflows.find((w) => w.id === sw.workflowId) : null
      const isWorkflowActive =
        sw && (sw.status === 'running' || sw.status === 'idle' || sw.status === 'paused')
      const workflowStepOrder = isWorkflowActive
        ? ((data as { workflowStepOrder?: number }).workflowStepOrder ?? sw?.currentStep)
        : undefined
      const workflowTotalSteps = wf?.steps.length
      const workflowStepName =
        wf?.steps.find((s) => s.stepOrder === workflowStepOrder)?.name ?? undefined
      const isWorkflowFinalStep =
        wf && workflowStepOrder !== undefined ? workflowStepOrder === wf.steps.length - 1 : false
      const workflowStepType =
        wf?.steps.find((s) => s.stepOrder === workflowStepOrder)?.stepType ?? undefined

      const message: Omit<Message, 'id'> = {
        sessionId,
        role: 'assistant',
        content,
        createdAt: now,
        metadata: {
          queryId,
          usage: usage
            ? {
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                totalTokens: usage.inputTokens + usage.outputTokens,
              }
            : undefined,
          iterations,
          rlmPlots: rlmPlots.length > 0 ? rlmPlots : undefined,
          // Workflow step metadata (only when a workflow is active)
          ...(workflowStepOrder !== undefined && {
            workflowStepOrder,
            workflowStepName,
            workflowStepType,
            workflowTotalSteps,
            isWorkflowFinalStep: isWorkflowFinalStep || undefined,
          }),
        },
      }

      try {
        const result = await window.api.invoke('messages:add', { sessionId, message })
        if (result.ok) {
          addMessage({ ...message, id: result.data.id })
        }
      } catch (_) {
        addMessage({ ...message, id: crypto.randomUUID() })
      }

      stopStreaming(sessionId, queryId)

      // ── Activity store: mark completed ─────────────────────────────────────
      const startEntry = useActivityStore.getState().entries.find((e) => e.queryId === queryId)
      const elapsedMs = startEntry
        ? Date.now() - new Date(startEntry.startedAt).getTime()
        : undefined
      updateActivityEntry(queryId, {
        status: 'completed',
        completedAt: now,
        elapsedMs,
        inputTokens: usage?.inputTokens,
        outputTokens: usage?.outputTokens,
      })

      // ── Background completion toast ────────────────────────────────────────
      // Only show when the completing session is NOT the one currently viewed.
      const notifyEnabled =
        useSettingsStore.getState().settings?.rlm.backgroundNotifications !== false
      if (sessionId !== useChatStore.getState().currentSessionId && notifyEnabled) {
        const sessionTitle =
          useChatStore.getState().sessions.find((s) => s.id === sessionId)?.title ?? 'Session'
        const toastId = crypto.randomUUID()
        setBackgroundToasts((prev) => [...prev, { id: toastId, sessionId, sessionTitle }])
        setTimeout(() => {
          setBackgroundToasts((prev) => prev.filter((t) => t.id !== toastId))
        }, 6000)
        if (useSettingsStore.getState().settings?.rlm.autoFocusOnCompletion) {
          useChatStore.getState().setCurrentSession(sessionId)
          setActiveView('chat')
        }
      }
    },
    [addMessage, flushIterations, stopStreaming, updateActivityEntry]
  )

  // ── IPC: RLM error ────────────────────────────────────────────────────────
  const handleRlmError = useCallback(
    async (data: { queryId: string; sessionId: string; error: string; code?: string }) => {
      const { queryId, sessionId, error, code } = data
      // Stop streaming for this specific session
      stopStreaming(sessionId, queryId)

      // Check if the UI already added a "cancelled" message optimistically
      // (ChatWindow stop button). If so, skip addMessage to avoid a duplicate
      // bubble — but still persist to DB so it survives navigation.
      const wasOptimistic = code === 'CANCELLED' && optimisticallyCancelledQueryIds.has(queryId)
      if (wasOptimistic) {
        optimisticallyCancelledQueryIds.delete(queryId)
      }

      // Always persist to DB (fixes messages vanishing on session navigation)
      const message: Omit<Message, 'id'> = {
        sessionId,
        role: 'system',
        content: code === 'CANCELLED' ? '⏹ Query cancelled' : `❌ RLM Error: ${error}`,
        createdAt: new Date().toISOString(),
      }
      try {
        const result = await window.api.invoke('messages:add', { sessionId, message })
        if (!wasOptimistic) {
          addMessage({ ...message, id: result.ok ? result.data.id : crypto.randomUUID() })
        }
      } catch (_) {
        if (!wasOptimistic) {
          addMessage({ ...message, id: crypto.randomUUID() })
        }
      }

      // Update activity store
      updateActivityEntry(queryId, {
        status: code === 'CANCELLED' ? 'cancelled' : 'error',
        completedAt: new Date().toISOString(),
        error: code !== 'CANCELLED' ? error : undefined,
      })
    },
    [stopStreaming, addMessage, updateActivityEntry]
  )

  // ── IPC: NAE chunk ─────────────────────────────────────────────────────────
  // Forwards token text into both the NAE store (for detail tracking) and the
  // chatStore streaming slot (so StreamingBubble renders the streamed text).
  const handleNaeChunk = useCallback(
    (payload: NaeChunkPayload) => {
      // Board Q&A, explainability, and board spec generation run in isolated sessions — never stream into main chat
      if (payload.sessionId.startsWith('board-qa-') || payload.sessionId.startsWith('explain-'))
        return
      if (payload.queryId?.startsWith('board-spec-')) return
      useNativeAgentStore.getState().appendChunk(payload)
      appendStreamText(payload.sessionId, payload.text)
    },
    [appendStreamText]
  )

  // ── IPC: NAE final answer ─────────────────────────────────────────────────
  // Full mirror of handleFinal: persists to DB, adds message to chatStore,
  // stops streaming, updates activity store, shows background toast if needed.
  const handleNaeFinal = useCallback(
    async (payload: NaeFinalPayload) => {
      const { queryId, sessionId, content, usage } = payload
      // Board Q&A, explainability, and board spec generation are handled in their own panels — skip main chat
      if (sessionId.startsWith('board-qa-') || sessionId.startsWith('explain-')) return
      if (queryId.startsWith('board-spec-')) return
      const naeStore = useNativeAgentStore.getState()
      naeStore.setFinal(payload)
      if (payload.tokenBudget) naeStore.setTokenBudget(payload.tokenBudget)

      // Capture activity steps BEFORE clearQuery() wipes the query state.
      // This mirrors how handleFinal captures `iterations` before stopStreaming().
      const queryState = naeStore.getQueryState(queryId)
      const naeSteps = queryState?.steps ?? []
      const naePlots = queryState?.plots ?? []
      const naeFiles = queryState?.files ?? []
      const naeQuerySummary = queryState
        ? {
            steps: naeSteps,
            currentState: queryState.currentState,
            plan: queryState.plan,
            truncation: queryState.truncation,
            memoryFacts: queryState.memoryFacts,
            resumeNotice: queryState.resumeNotice,
          }
        : undefined

      naeStore.clearQuery(queryId)

      // ── Workflow step annotation (mirrors handleFinal for RLM) ────────────
      // Use workflowStepOrder from the payload (stored in inFlightQueries at
      // sendQuery time) rather than reading the local store — the store is
      // updated by EVT_WORKFLOW_STEP_COMPLETE which arrives AFTER EVT_NAE_FINAL,
      // so reading it here would always see the previous step's value.
      const wfState = useWorkflowStore.getState()
      const sw = wfState.sessionWorkflows[sessionId]
      const wf = sw ? wfState.workflows.find((w) => w.id === sw.workflowId) : null
      const isWorkflowActive =
        sw && (sw.status === 'running' || sw.status === 'idle' || sw.status === 'paused')
      // payload.workflowStepOrder is set when this query was a workflow step
      const workflowStepOrder = isWorkflowActive
        ? (payload.workflowStepOrder ?? sw?.currentStep)
        : undefined
      const workflowTotalSteps = wf?.steps.length
      const workflowStepName =
        wf?.steps.find((s) => s.stepOrder === workflowStepOrder)?.name ?? undefined
      const isWorkflowFinalStep =
        wf && workflowStepOrder !== undefined ? workflowStepOrder === wf.steps.length - 1 : false
      const workflowStepType =
        wf?.steps.find((s) => s.stepOrder === workflowStepOrder)?.stepType ?? undefined

      const now = new Date().toISOString()
      const message: Omit<Message, 'id'> = {
        sessionId,
        role: 'assistant',
        content,
        createdAt: now,
        metadata: {
          queryId,
          engine: 'nae',
          model: payload.model,
          usage: usage
            ? {
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                totalTokens: usage.inputTokens + usage.outputTokens,
              }
            : undefined,
          // Persist reasoning steps so NaeActivityPanel stays visible post-streaming
          naeSteps: naeSteps.length > 0 ? naeSteps : undefined,
          // Persist full query summary (state, plan, notices) for the unified reasoning panel
          naeQuerySummary,
          // Persist plots so they render even after streaming ends
          naePlots: naePlots.length > 0 ? naePlots : undefined,
          // Persist generated document file cards
          naeFiles:
            naeFiles.length > 0
              ? naeFiles.map((f) => ({
                  fileType: f.fileType,
                  filename: f.filename,
                  sizeBytes: f.sizeBytes,
                  fileId: f.fileId,
                }))
              : undefined,
          // Workflow step metadata — same as RLM so ChatWindow can collapse prior
          // steps into the drilldown beneath the final answer
          ...(workflowStepOrder !== undefined && {
            workflowStepOrder,
            workflowStepName,
            workflowStepType,
            workflowTotalSteps,
            isWorkflowFinalStep: isWorkflowFinalStep || undefined,
          }),
        },
      }

      try {
        const result = await window.api.invoke('messages:add', { sessionId, message })
        if (result.ok) {
          addMessage({ ...message, id: result.data.id })
        }
      } catch (_) {
        addMessage({ ...message, id: crypto.randomUUID() })
      }

      stopStreaming(sessionId, queryId)

      // Activity store: mark completed
      const startEntry = useActivityStore.getState().entries.find((e) => e.queryId === queryId)
      const elapsedMs = startEntry
        ? Date.now() - new Date(startEntry.startedAt).getTime()
        : undefined
      updateActivityEntry(queryId, {
        status: 'completed',
        completedAt: now,
        elapsedMs,
        inputTokens: usage?.inputTokens,
        outputTokens: usage?.outputTokens,
      })

      // Background completion toast (only when session is not currently viewed)
      const notifyEnabled =
        useSettingsStore.getState().settings?.rlm.backgroundNotifications !== false
      if (sessionId !== useChatStore.getState().currentSessionId && notifyEnabled) {
        const sessionTitle =
          useChatStore.getState().sessions.find((s) => s.id === sessionId)?.title ?? 'Session'
        const toastId = crypto.randomUUID()
        setBackgroundToasts((prev) => [...prev, { id: toastId, sessionId, sessionTitle }])
        setTimeout(() => {
          setBackgroundToasts((prev) => prev.filter((t) => t.id !== toastId))
        }, 6000)
        if (useSettingsStore.getState().settings?.rlm.autoFocusOnCompletion) {
          useChatStore.getState().setCurrentSession(sessionId)
          setActiveView('chat')
        }
      }
    },
    [addMessage, stopStreaming, updateActivityEntry]
  )

  // ── IPC: NAE error ────────────────────────────────────────────────────────
  const handleNaeError = useCallback(
    async (payload: NaeErrorPayload) => {
      const { queryId, sessionId, error, code } = payload
      // Board Q&A, explainability, and spec generation errors are handled in their own panels
      if (sessionId.startsWith('board-qa-') || sessionId.startsWith('explain-')) return
      if (queryId.startsWith('board-spec-')) return
      useNativeAgentStore.getState().setError(payload)
      useNativeAgentStore.getState().clearQuery(queryId)

      stopStreaming(sessionId, queryId)

      const wasOptimistic = code === 'CANCELLED' && optimisticallyCancelledQueryIds.has(queryId)
      if (wasOptimistic) {
        optimisticallyCancelledQueryIds.delete(queryId)
      }

      const message: Omit<Message, 'id'> = {
        sessionId,
        role: 'system',
        content: code === 'CANCELLED' ? '⏹ Query cancelled' : `❌ NAE Error: ${error}`,
        createdAt: new Date().toISOString(),
      }
      try {
        const result = await window.api.invoke('messages:add', { sessionId, message })
        if (!wasOptimistic) {
          addMessage({ ...message, id: result.ok ? result.data.id : crypto.randomUUID() })
        }
      } catch (_) {
        if (!wasOptimistic) {
          addMessage({ ...message, id: crypto.randomUUID() })
        }
      }

      updateActivityEntry(queryId, {
        status: code === 'CANCELLED' ? 'cancelled' : 'error',
        completedAt: new Date().toISOString(),
        error: code === 'CANCELLED' ? undefined : error,
      })
    },
    [stopStreaming, addMessage, updateActivityEntry]
  )

  // ── IPC: console log ──────────────────────────────────────────────────────
  const handleConsoleLog = useCallback(
    (entry: ConsoleLogEntry) => {
      addConsoleLog(entry)
    },
    [addConsoleLog]
  )

  // ── IPC: workflow step complete ────────────────────────────────────────────
  const handleWorkflowStepComplete = useCallback(
    (data: { sessionId: string; stepId: string; stepOrder: number; output: string }) => {
      const store = useWorkflowStore.getState()
      // Advance the local workflow step counter (optimistic UI update)
      store.advanceLocalStep(data.sessionId)
    },
    []
  )

  // When the orchestration loop auto-fires the next workflow step, this event
  // arrives BEFORE the first rlm:iteration — so we call startStreaming here to
  // ensure all reasoning steps from step 2 onwards are captured and displayed.
  // IMPORTANT: also restore status to 'running' and sync currentStep if the
  // workflow was paused for a human_review step. Without this, handleNaeFinal /
  // handleFinal reads sw.status === 'paused' and skips all workflow metadata on
  // the final step message, breaking the drilldown collapse entirely.
  const handleWorkflowStepStart = useCallback(
    (data: { sessionId: string; queryId: string; stepOrder: number }) => {
      // Initialise the NAE query state BEFORE startStreaming so that tool-call
      // and reasoning events for this step have a slot to be written into.
      // Without this, addNaeStep() bails early (query not found) and the
      // activity panel never populates for steps 2 onwards.
      useNativeAgentStore.getState().initQuery(data.sessionId, data.queryId)
      startStreaming(data.sessionId, data.queryId)
      // If local store is paused (human_review gate released) or its currentStep
      // is behind the actual step that's starting, snap it forward so that
      // handleNaeFinal / handleFinal can compute isWorkflowFinalStep correctly.
      const store = useWorkflowStore.getState()
      const sw = store.sessionWorkflows[data.sessionId]
      if (sw && (sw.status === 'paused' || sw.currentStep !== data.stepOrder)) {
        store.syncLocalStep(data.sessionId, data.stepOrder)
      }
    },
    [startStreaming]
  )

  const handleWorkflowComplete = useCallback((data: { sessionId: string; workflowId: string }) => {
    const store = useWorkflowStore.getState()
    store.setSessionWorkflowStatus(data.sessionId, 'completed')
  }, [])

  // ── IPC: workflow human review ─────────────────────────────────────────────
  // When a human_review step is reached, the main process emits this event
  // instead of auto-firing the next query. We render the review form as a
  // system message in chat and update the workflow status to 'paused' so the
  // progress bar shows the yellow "Resume" indicator. The human types their
  // decision in the chat input; that message triggers the next step.
  const handleWorkflowHumanReview = useCallback(
    async (data: {
      sessionId: string
      stepId: string
      stepOrder: number
      stepName: string
      renderedPrompt: string
    }) => {
      const { sessionId, stepName, renderedPrompt } = data
      // Update local workflow store so progress bar shows paused state
      useWorkflowStore.getState().setSessionWorkflowStatus(sessionId, 'paused')
      // Add a system message showing the review form so the human can see it in chat
      const reviewMessage: Omit<Message, 'id'> = {
        sessionId,
        role: 'system',
        content: `**👤 Human Review Required — ${stepName}**\n\n${renderedPrompt}`,
        createdAt: new Date().toISOString(),
        metadata: {
          workflowHumanReview: true,
          workflowStepOrder: data.stepOrder,
          workflowStepName: stepName,
          workflowStepType: 'human_review',
        },
      }
      try {
        const result = await window.api.invoke('messages:add', {
          sessionId,
          message: reviewMessage,
        })
        addMessage({ ...reviewMessage, id: result.ok ? result.data.id : crypto.randomUUID() })
      } catch (_) {
        addMessage({ ...reviewMessage, id: crypto.randomUUID() })
      }
    },
    [addMessage]
  )
  // ── Background queue auto-send ─────────────────────────────────────────────────────────────
  // When a session finishes while the user views a different one, any queued
  // query is dequeued here and fired directly — bypassing ChatWindow which
  // only handles the active session (Bug #1 fix).
  useEffect(() => {
    const bgPending = pendingAutoSends.filter((p) => p.sessionId !== currentSessionId)
    if (bgPending.length === 0) return

    for (const pending of bgPending) {
      const text = consumeAutoSend(pending.sessionId)
      if (!text) continue

      void (async () => {
        const { sessionId } = pending
        const queryId = crypto.randomUUID()
        const now = new Date().toISOString()
        const sessionTitle =
          useChatStore.getState().sessions.find((s) => s.id === sessionId)?.title ?? 'Session'

        const userMsg: Message = {
          id: crypto.randomUUID(),
          sessionId,
          role: 'user',
          content: text,
          createdAt: now,
        }

        // Persist user message to DB
        try {
          const result = await window.api.invoke('messages:add', { sessionId, message: userMsg })
          if (result.ok) userMsg.id = result.data.id
        } catch (_) {}

        // Update sessions[] (sidebar preview); addMessage skips messages[] for non-current sessions
        addMessage(userMsg)
        startStreaming(sessionId, queryId)
        addActivityEntry({
          id: crypto.randomUUID(),
          queryId,
          sessionId,
          sessionTitle,
          queryText: text.slice(0, 120),
          startedAt: now,
          status: 'running',
        })

        try {
          // Respect the per-session engine choice — background sessions use whichever
          // engine is configured, defaulting to NAE when enabled, otherwise RLM.
          const sessionEngine =
            useChatStore.getState().engineBySession[sessionId] ??
            (useNativeAgentStore.getState().isEnabled ? 'nae' : 'rlm')
          if (sessionEngine === 'nae') {
            useNativeAgentStore.getState().initQuery(sessionId, queryId)
            await window.api.invoke('nae:query', { queryId, sessionId, query: text })
          } else {
            await window.api.invoke('rlm:query', { queryId, sessionId, prompt: text })
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Failed to send query'
          stopStreaming(sessionId, queryId)
          // Surface the error in the chat so the UI does not stay stuck on “Thinking…”
          addMessage({
            id: crypto.randomUUID(),
            sessionId,
            role: 'assistant',
            content: `⚠️ Query failed: ${message}`,
            createdAt: new Date().toISOString(),
            metadata: { error: true },
          })
          const sessionEngine =
            useChatStore.getState().engineBySession[sessionId] ??
            (useNativeAgentStore.getState().isEnabled ? 'nae' : 'rlm')
          if (sessionEngine === 'nae') {
            useNativeAgentStore.getState().setError({
              queryId,
              sessionId,
              error: message,
              code: 'IPC_ERROR',
            } as NaeErrorPayload)
          }
        }
      })()
    }
  }, [
    pendingAutoSends,
    currentSessionId,
    consumeAutoSend,
    addMessage,
    startStreaming,
    stopStreaming,
    addActivityEntry,
  ])
  // ── IPC: document parse progress ─────────────────────────────────────────
  const handleDocParseProgress = useCallback(
    (data: {
      documentId: string
      status: string
      error?: string
      chunkCount?: number
      metadata?: Record<string, unknown>
    }) => {
      updateDocumentStatus(
        data.documentId,
        data.status as DocumentParseStatus,
        data.error,
        data.chunkCount,
        data.metadata
      )
    },
    [updateDocumentStatus]
  )

  // ── IPC: update available ─────────────────────────────────────────────────
  const handleUpdateAvailable = useCallback(
    (info: { version: string }) => {
      addConsoleLog({
        id: crypto.randomUUID(),
        stream: 'system',
        text: `Update available: v${info.version}. Restart to install.`,
        timestamp: new Date().toISOString(),
      })
    },
    [addConsoleLog]
  )

  // ── Register all event listeners ──────────────────────────────────────────
  useEffect(() => {
    const unsubs = [
      window.api.on(IPC.RLM_STATUS_CHANGE, handleStatusChange),
      window.api.on(IPC.RLM_ITERATION, handleIteration),
      window.api.on(IPC.RLM_FINAL, handleFinal),
      window.api.on(IPC.RLM_ERROR, handleRlmError),
      window.api.on(IPC.CONSOLE_LOG, handleConsoleLog),
      window.api.on(IPC.DOCUMENT_PARSE_PROGRESS, handleDocParseProgress),
      window.api.on(IPC.APP_UPDATE_AVAILABLE, handleUpdateAvailable),
      window.api.on(IPC.EVT_MCP_STATUS_CHANGE, handleMcpStatusChange),
      window.api.on(IPC.EVT_WORKFLOW_STEP_COMPLETE, handleWorkflowStepComplete),
      window.api.on(IPC.EVT_WORKFLOW_STEP_START, handleWorkflowStepStart),
      window.api.on(IPC.EVT_WORKFLOW_COMPLETE, handleWorkflowComplete),
      window.api.on(IPC.EVT_WORKFLOW_HUMAN_REVIEW, handleWorkflowHumanReview),
      window.api.on('eval:worker:status', (s) => useEvalStore.getState().handleWorkerStatus(s)),
      window.api.on('eval:complete', (p) => useEvalStore.getState().handleEvalComplete(p)),
      window.api.on('eval:throttle:status', (s) => useEvalStore.getState().handleThrottleStatus(s)),
      // ── Native Agent Engine listeners ─────────────────────────────────────
      window.api.on('nae:status-change', (info: NativeAgentStatusInfo) => {
        useNativeAgentStore.getState().setStatusInfo(info)
        // Mirror crash states: stop all streaming if NAE crashes
        if (
          info.status === 'error' ||
          info.status === 'restarting' ||
          info.status === 'crashed-max-retries'
        ) {
          stopAllStreaming()
        }
        // Keep isEnabled in sync: if NAE reports ready/busy it is definitely enabled
        if (info.status === 'ready' || info.status === 'busy') {
          useNativeAgentStore.getState().setEnabled(true)
        }
      }),
      window.api.on('nae:chunk', handleNaeChunk),
      window.api.on('nae:final', handleNaeFinal),
      window.api.on('nae:error', handleNaeError),
      window.api.on('nae:plot', (payload: NaePlotPayload) => {
        useNativeAgentStore.getState().addPlot(payload)
      }),
      window.api.on('nae:file-ready', (payload: NaeFileReadyPayload) => {
        useNativeAgentStore.getState().addFile(payload)

        // Safety net: if EVT_NAE_FINAL already fired before this event arrived
        // (e.g. under extreme load), the in-flight query state has been cleared and
        // handleNaeFinal saved the message without this file.  Find that message by
        // queryId and append the file to its metadata so it renders correctly.
        const queryStillActive = useNativeAgentStore.getState().getQueryState(payload.queryId)
        if (!queryStillActive) {
          const chatMessages = useChatStore.getState().messages
          const target = [...chatMessages]
            .reverse()
            .find((m) => m.metadata?.queryId === payload.queryId)
          if (target) {
            const existingFiles = target.metadata?.naeFiles ?? []
            const alreadyAdded = existingFiles.some((f) => f.fileId === payload.fileId)
            if (!alreadyAdded) {
              useChatStore.getState().updateMessage(target.id, {
                metadata: {
                  ...target.metadata,
                  naeFiles: [
                    ...existingFiles,
                    {
                      fileType: payload.fileType as 'pdf' | 'xlsx' | 'docx' | 'pptx',
                      filename: payload.filename,
                      sizeBytes: payload.sizeBytes,
                      fileId: payload.fileId,
                    },
                  ],
                },
              })
            }
          }
        }
      }),
      window.api.on('nae:citation-verification', (payload: any) => {
        // Find the message by queryId and attach verification results
        const chatMessages = useChatStore.getState().messages
        const target = [...chatMessages]
          .reverse()
          .find((m) => m.metadata?.queryId === payload.queryId)
        if (target) {
          const citationVerification = {
            totalCitations: payload.totalCitations,
            verified: payload.verified,
            unverified: payload.unverified,
            verificationRate: payload.verificationRate,
            details: payload.details,
          }
          useChatStore.getState().updateMessage(target.id, {
            metadata: {
              ...target.metadata,
              citationVerification,
            },
          })
          // Persist to DB
          window.api.invoke('messages:update-metadata', {
            id: target.id,
            metadata: { citationVerification },
          })
        }
      }),
      window.api.on('nae:tool-call', (payload: NaeToolCallPayload) => {
        useNativeAgentStore.getState().recordToolCall(payload)
        const inputStr = payload.toolInput ? JSON.stringify(payload.toolInput, null, 2) : undefined
        const isSubAgent = payload.agentIndex != null
        useNativeAgentStore.getState().addNaeStep(payload.queryId, {
          type: 'tool_call',
          label: isSubAgent
            ? `Sub-agent ${payload.agentIndex! + 1} → Tool: ${payload.toolName}`
            : `Tool: ${payload.toolName}`,
          detail: inputStr ? inputStr.slice(0, 120) : undefined,
          input: inputStr,
          agentIndex: payload.agentIndex ?? undefined,
          ts: Date.now(),
        })
      }),
      window.api.on(
        'nae:tool-result',
        (payload: {
          queryId: string
          toolName: string
          result: string
          agentIndex?: number | null
        }) => {
          const isSubAgent = payload.agentIndex != null
          useNativeAgentStore.getState().addNaeStep(payload.queryId, {
            type: 'tool_result',
            label: isSubAgent
              ? `Sub-agent ${payload.agentIndex! + 1} ← Result: ${payload.toolName}`
              : `Result: ${payload.toolName}`,
            detail: payload.result?.slice(0, 120),
            output: payload.result,
            agentIndex: payload.agentIndex ?? undefined,
            ts: Date.now(),
          })
        }
      ),
      window.api.on(
        'nae:sub-agent',
        (payload: NaeSubAgentPayload & { taskDescription?: string; taskOutput?: string }) => {
          useNativeAgentStore.getState().updateSubAgent(payload)
          useNativeAgentStore.getState().addNaeStep(payload.queryId, {
            type: 'sub_agent',
            label: `Sub-agent ${payload.agentIndex + 1}/${payload.agentTotal}`,
            detail: payload.subStatus,
            input: payload.taskDescription,
            output: payload.taskOutput,
            agentIndex: payload.agentIndex,
            ts: Date.now(),
          })
        }
      ),
      window.api.on('nae:agent-plan', (payload: NaeAgentPlanPayload) => {
        useNativeAgentStore.getState().setPlan(payload)
      }),
      window.api.on('nae:agent-state', (payload: NaeAgentStatePayload) => {
        useNativeAgentStore.getState().setAgentState(payload)
        // Mirror state transitions into the activity step log for the permanent panel
        const store = useNativeAgentStore.getState()
        const label =
          payload.state === 'planning'
            ? 'Planning…'
            : payload.state === 'executing'
              ? payload.stepGoal
                ? `Executing: ${payload.stepGoal}`
                : 'Executing…'
              : payload.state === 'reflecting'
                ? 'Checking result…'
                : payload.state === 'completed'
                  ? 'Task completed'
                  : payload.state === 'error'
                    ? `Error: ${payload.explanation ?? payload.state}`
                    : payload.state
        store.addNaeStep(payload.queryId, {
          type:
            payload.state === 'reflecting'
              ? 'thinking'
              : payload.state === 'executing'
                ? 'tool_call'
                : 'thinking',
          label,
          detail: payload.explanation,
          ts: Date.now(),
        })
      }),
      window.api.on(
        'nae:status-update',
        (p: {
          sessionId: string
          queryId: string
          status: string
          tokenBudget?: TokenBudgetInfo | null
          metadata?: Record<string, unknown> | null
        }) => {
          if (p.tokenBudget) useNativeAgentStore.getState().setTokenBudget(p.tokenBudget)
          // Map status transitions to activity panel steps
          const store = useNativeAgentStore.getState()
          if (p.status === 'thinking') {
            // Check for synthesising sub-event
            if (p.metadata?.event === 'synthesising') {
              store.addNaeStep(p.queryId, {
                type: 'summarising',
                label: 'Synthesising answer…',
                input: (p.metadata?.results_summary as string) || undefined,
                ts: Date.now(),
              })
            } else {
              // Deduplicate: don't add a second consecutive Thinking step
              const lastStep = store.getQueryState(p.queryId)?.steps.at(-1)
              if (lastStep?.type !== 'thinking') {
                store.addNaeStep(p.queryId, {
                  type: 'thinking',
                  label: 'Thinking…',
                  ts: Date.now(),
                })
              }
            }
          } else if (p.status === 'compacting') {
            store.addNaeStep(p.queryId, {
              type: 'compacting',
              label: 'Compacting context',
              ts: Date.now(),
            })
          } else if (p.status === 'summarising') {
            store.addNaeStep(p.queryId, {
              type: 'summarising',
              label: 'Summarising history',
              ts: Date.now(),
            })
          } else if (p.status === 'spawning-agents') {
            store.addNaeStep(p.queryId, {
              type: 'sub_agent',
              label: 'Spawning sub-agents',
              ts: Date.now(),
            })
          }

          // Capture explicit status sub-events for banners / indicators
          const eventKey = p.metadata?.event
          if (eventKey === 'context_truncated' && p.tokenBudget) {
            store.setTruncation(p.queryId, {
              dropped: (p.metadata?.dropped as string) ?? 'older context',
              budget: p.tokenBudget,
            })
          } else if (eventKey === 'memory_loaded') {
            store.setMemoryFacts(p.queryId, (p.metadata?.fact_count as number) ?? 0)
          } else if (eventKey === 'task_completed') {
            store.setAgentState({
              sessionId: p.sessionId,
              queryId: p.queryId,
              state: 'completed',
              status: 'thinking',
            })
          } else if (eventKey === 'retry' && p.metadata?.reason) {
            store.addNaeStep(p.queryId, {
              type: 'thinking',
              label: `Retrying: ${p.metadata.reason}`,
              detail: `Attempt ${(p.metadata?.attempt as number) ?? 1}`,
              ts: Date.now(),
            })
          } else if (eventKey === 'welcome_back' && p.metadata?.message) {
            store.setResumeNotice(p.queryId, p.metadata.message as string)
          }
        }
      ),
      window.api.on('nae:warning', (p: { message: string; queryId?: string }) => {
        addConsoleLog({
          id: crypto.randomUUID(),
          stream: 'system',
          text: `NAE warning: ${p.message}`,
          timestamp: new Date().toISOString(),
        })
      }),
      window.api.on('nae:active-queries', (p: Array<{ queryId: string; sessionId: string }>) => {
        // Reconcile: if any known streaming sessions have no active query, stop them
        // Note: emitActiveQueries() sends a bare array, not { activeQueries: [...] }
        const activeIds = new Set((Array.isArray(p) ? p : []).map((q) => q.queryId))
        const streaming = useChatStore.getState().streamingBySession
        for (const [sid, slot] of Object.entries(streaming)) {
          if (slot && !activeIds.has(slot.queryId)) {
            useChatStore.getState().stopStreaming(sid, slot.queryId)
          }
        }
      }),
    ]
    return () => unsubs.forEach((fn) => fn())
  }, [
    handleStatusChange,
    handleIteration,
    handleFinal,
    handleRlmError,
    handleNaeChunk,
    handleNaeFinal,
    handleNaeError,
    handleConsoleLog,
    handleDocParseProgress,
    handleUpdateAvailable,
    handleMcpStatusChange,
    handleWorkflowStepComplete,
    handleWorkflowStepStart,
    handleWorkflowComplete,
    handleWorkflowHumanReview,
    stopAllStreaming,
    addConsoleLog,
  ])

  // ── Keyboard shortcuts ────────────────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey

      // Cmd/Ctrl+1/2/3 → view switching
      if (meta && e.key === '1') {
        e.preventDefault()
        setActiveView('chat')
      }
      if (meta && e.key === '2') {
        e.preventDefault()
        setActiveView('skills')
      }
      if (meta && e.key === '3') {
        e.preventDefault()
        setActiveView('workflows')
      }
      if (meta && e.key === '4') {
        e.preventDefault()
        setActiveView('boards')
      }
      if (meta && e.key === '5') {
        e.preventDefault()
        setActiveView('activity')
      }
      if (meta && e.key === '6') {
        e.preventDefault()
        setActiveView('evals')
      }

      // Cmd/Ctrl+N → new chat
      if (meta && e.key === 'n') {
        e.preventDefault()
        useChatStore.getState().setCurrentSession(null)
      }
      // Cmd/Ctrl+, → settings
      if (meta && e.key === ',') {
        e.preventDefault()
        useSettingsStore.getState().setSettingsOpen(true)
      }
      // Cmd/Ctrl+` → toggle console
      if (meta && e.key === '`') {
        e.preventDefault()
        const cur = useRLMStore.getState().isConsoleOpen
        useRLMStore.getState().setConsoleOpen(!cur)
      }
      // Cmd/Ctrl+D → toggle doc panel
      if (meta && e.key === 'd') {
        e.preventDefault()
        const cur = useDocumentStore.getState().isDocPanelOpen
        useDocumentStore.getState().setDocPanelOpen(!cur)
      }
      // Escape → close settings
      if (e.key === 'Escape' && isSettingsOpen) {
        useSettingsStore.getState().setSettingsOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [isSettingsOpen])

  const naeEnabled = useNativeAgentStore((s) => s.isEnabled)
  const naeStatusInfo = useNativeAgentStore((s) => s.statusInfo)

  // Mark app as booted once the active engine first reaches ready/busy
  useEffect(() => {
    if (appBooted) return
    const activeStatus = naeEnabled ? naeStatusInfo.status : statusInfo.status
    if (activeStatus === 'ready' || activeStatus === 'busy') {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setAppBooted(true)
    }
  }, [appBooted, naeEnabled, naeStatusInfo.status, statusInfo.status])

  const isSplash =
    !appBooted &&
    (naeEnabled
      ? naeStatusInfo.status === 'not-started' || naeStatusInfo.status === 'starting'
      : statusInfo.status === 'not-started' || statusInfo.status === 'starting')

  return (
    <TooltipProvider delayDuration={350} skipDelayDuration={150}>
      <div className="flex flex-col h-screen w-screen overflow-hidden bg-surface-base text-text-primary select-none">
        {/* Titlebar drag region */}
        <div className="titlebar-drag-region h-9 shrink-0 flex items-center justify-center bg-surface-base border-b border-border-subtle">
          <span className="text-xs font-medium text-text-muted tracking-wide">MIRA</span>
        </div>

        {/* Main content */}
        <div className="flex flex-1 min-h-0 overflow-hidden">
          {/* Activity bar (leftmost column) */}
          <ActivityBar
            activeView={activeView}
            onViewChange={setActiveView}
            onSettingsClick={() => useSettingsStore.getState().setSettingsOpen(true)}
          />

          {/* Chat view */}
          {activeView === 'chat' && (
            <>
              <Sidebar />
              <ChatWindow />
              <DocumentPanel />
            </>
          )}

          {/* Skills view */}
          {activeView === 'skills' && (
            <div className="flex-1 min-w-0 overflow-hidden">
              <SkillsStudio
                onStartChat={(skillId) => {
                  useChatStore.getState().setCurrentSession(null)
                  useChatStore.getState().setPendingWorkflowId(null)
                  useChatStore.getState().setPendingSkillId(skillId)
                  setActiveView('chat')
                }}
              />
            </div>
          )}

          {/* Workflows view */}
          {activeView === 'workflows' && (
            <div className="flex-1 min-w-0 overflow-hidden">
              <WorkflowBuilder
                onStartChat={(workflowId) => {
                  useChatStore.getState().setCurrentSession(null)
                  useChatStore.getState().setPendingSkillId(null)
                  useChatStore.getState().setPendingWorkflowId(workflowId)
                  setActiveView('chat')
                }}
              />
            </div>
          )}

          {/* Boards view */}
          {activeView === 'boards' && (
            <div className="flex-1 min-w-0 overflow-hidden">
              <BoardStudio />
            </div>
          )}

          {/* Activity view */}
          {activeView === 'activity' && (
            <div className="flex-1 min-w-0 overflow-hidden">
              <ActivityCenter
                onNavigateToSession={(sessionId) => {
                  setCurrentSession(sessionId)
                  setActiveView('chat')
                }}
              />
            </div>
          )}

          {/* Evals view */}
          {activeView === 'evals' && (
            <div className="flex-1 min-w-0 overflow-hidden flex">
              <EvalStudio />
            </div>
          )}

          {/* Usage view */}
          {activeView === 'usage' && (
            <div className="flex-1 min-w-0 overflow-hidden">
              <UsageDashboard />
            </div>
          )}
        </div>

        {/* Status bar */}
        <StatusBar />

        {/* Overlays */}
        <ReplConsole />

        {/* Background session completion toasts */}
        <div className="fixed bottom-16 right-4 z-50 flex flex-col gap-2 pointer-events-none">
          <AnimatePresence>
            {backgroundToasts.map((toast) => (
              <motion.div
                key={toast.id}
                initial={{ opacity: 0, x: 40, scale: 0.95 }}
                animate={{ opacity: 1, x: 0, scale: 1 }}
                exit={{ opacity: 0, x: 40, scale: 0.95 }}
                transition={{ duration: 0.22, ease: 'easeOut' }}
                className="pointer-events-auto flex items-center gap-2.5 pl-3 pr-1.5 py-2 rounded-xl bg-surface-elevated shadow-popover text-sm max-w-[320px]"
              >
                <CheckCircle2 size={16} className="text-accent-green shrink-0" />
                <span className="text-text-primary flex-1 truncate">
                  “{toast.sessionTitle}” finished
                </span>
                <button
                  onClick={() => {
                    useChatStore.getState().setCurrentSession(toast.sessionId)
                    setActiveView('chat')
                    setBackgroundToasts((prev) => prev.filter((t) => t.id !== toast.id))
                  }}
                  className="shrink-0 h-6 px-2 rounded-md text-xs font-medium text-accent hover:bg-accent/10 transition-colors"
                >
                  View
                </button>
                <button
                  aria-label="Dismiss"
                  onClick={() =>
                    setBackgroundToasts((prev) => prev.filter((t) => t.id !== toast.id))
                  }
                  className="shrink-0 flex items-center justify-center w-6 h-6 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors"
                >
                  <X size={14} />
                </button>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>

        {/* Store error toasts (B3) */}
        <div className="fixed bottom-16 left-4 z-50 flex flex-col gap-2 pointer-events-none">
          <AnimatePresence>
            {errorToasts.map((toast) => (
              <motion.div
                key={toast.id}
                initial={{ opacity: 0, x: -40, scale: 0.95 }}
                animate={{ opacity: 1, x: 0, scale: 1 }}
                exit={{ opacity: 0, x: -40, scale: 0.95 }}
                transition={{ duration: 0.22, ease: 'easeOut' }}
                className="pointer-events-auto flex items-start gap-2.5 pl-3 pr-1.5 py-2 rounded-xl bg-surface-elevated shadow-popover text-sm max-w-[340px]"
              >
                <AlertCircle size={16} className="text-accent-red shrink-0 mt-0.5" />
                <span className="text-text-primary flex-1 leading-snug">
                  <span className="font-medium capitalize">{toast.source}</span>
                  <span className="text-text-secondary">: {toast.message}</span>
                </span>
                <button
                  aria-label="Dismiss"
                  onClick={() => setErrorToasts((prev) => prev.filter((e) => e.id !== toast.id))}
                  className="shrink-0 flex items-center justify-center w-6 h-6 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors"
                >
                  <X size={14} />
                </button>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>

        <AnimatePresence>{isSettingsOpen && <SettingsModal key="settings" />}</AnimatePresence>

        <AnimatePresence>
          {isSplash && <SplashScreen key="splash" status={statusInfo} />}
        </AnimatePresence>
      </div>
    </TooltipProvider>
  )
}
