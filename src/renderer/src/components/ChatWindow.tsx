import { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import { Virtuoso, type VirtuosoHandle } from 'react-virtuoso'
import { motion, AnimatePresence } from 'framer-motion'
import {
  ArrowUp,
  Square,
  Paperclip,
  ChevronDown,
  BarChart3,
  Scale,
  BookOpen,
  Lightbulb,
  Network,
  Wand2,
  GitBranch,
  CheckCircle2,
  RotateCcw,
} from 'lucide-react'
import { MiraLogo } from './MiraLogo'
import { useChatStore, optimisticallyCancelledQueryIds } from '../store/chatStore'
import { useDocumentStore } from '../store/documentStore'
import { useRLMStore } from '../store/rlmStore'
import { useMcpStore } from '../store/mcpStore'
import { useSkillStore } from '../store/skillStore'
import { useWorkflowStore } from '../store/workflowStore'
import { useActivityStore } from '../store/activityStore'
import { useNativeAgentStore } from '../store/nativeAgentStore'
import { SkillPicker } from './skills/SkillPicker'
import { WorkflowPicker } from './workflows/WorkflowPicker'
import { WorkflowProgressBar } from './workflows/WorkflowProgressBar'
import { MessageBubble, StreamingBubble } from './MessageBubble'
import type { Message } from '@shared/types'
import { v4 as uuidv4 } from 'uuid'

/**
 * Heuristic: detect short follow-up messages that are likely corrections or
 * preference statements about the previous assistant response. These are sent
 * as implicit `user_correction` signals to the NAE engine.
 *
 * Corrections are short, feedback-like messages. Long initial requests that
 * happen to contain directive words (e.g. "Use dark orange...") should be
 * treated as preferences, not corrections, so they don't create noisy
 * reflection lessons.
 */
function looksLikeCorrection(text: string): boolean {
  const t = text.trim().toLowerCase()
  if (t.length > 160) return false

  // Strong correction markers — can appear anywhere in short follow-ups.
  const correctionMarkers = [
    'no,',
    'no.',
    'actually,',
    'wait,',
    'wrong',
    'incorrect',
    'not quite',
    'not correct',
    'instead',
    'remember',
    'correction:',
    "don't",
    'do not',
  ]
  if (correctionMarkers.some((marker) => t.includes(marker))) return true

  // Directive markers only count if they lead the message, or the message is
  // very short (clear follow-up style).
  const directiveStarters = ['use ', 'make it', 'make sure', 'change', 'prefer', 'always', 'never']
  if (directiveStarters.some((prefix) => t.startsWith(prefix))) return true

  // Very short directive follow-ups are also corrections.
  if (t.length <= 40 && directiveStarters.some((prefix) => t.includes(prefix))) {
    return true
  }

  return false
}

export function ChatWindow() {
  // ── Granular store subscriptions ─────────────────────────────────────────
  // Each selector is scoped to only the slice of state it needs so that
  // ChatWindow does NOT re-render on unrelated state changes (e.g. a background
  // session's streamingBySession update must NOT re-render the active chat view).
  const sessions = useChatStore((s) => s.sessions)
  const messages = useChatStore((s) => s.messages)
  const currentSessionId = useChatStore((s) => s.currentSessionId)
  // Subscribe only to the CURRENT session's streaming slot — not the entire
  // streamingBySession record — so iterations for other sessions are invisible here.
  const sessionStreaming = useChatStore((s) =>
    s.currentSessionId ? (s.streamingBySession[s.currentSessionId] ?? null) : null
  )
  const pendingAutoSends = useChatStore((s) => s.pendingAutoSends)
  const pendingSkillId = useChatStore((s) => s.pendingSkillId)
  const pendingWorkflowId = useChatStore((s) => s.pendingWorkflowId)
  const consumeAutoSend = useChatStore((s) => s.consumeAutoSend)
  const addMessage = useChatStore((s) => s.addMessage)
  const startStreaming = useChatStore((s) => s.startStreaming)
  const stopStreaming = useChatStore((s) => s.stopStreaming)
  const enqueueQuery = useChatStore((s) => s.enqueueQuery)
  const setCurrentSession = useChatStore((s) => s.setCurrentSession)
  const addSession = useChatStore((s) => s.addSession)
  const updateSession = useChatStore((s) => s.updateSession)

  const { addEntry: addActivityEntry } = useActivityStore()
  const { sessionDocuments, setDocPanelOpen, isDocPanelOpen } = useDocumentStore()
  const { statusInfo } = useRLMStore()
  const { servers, sessionLinks } = useMcpStore()
  const { sessionSkills } = useSkillStore()
  const { sessionWorkflows } = useWorkflowStore()

  // ── Native Agent Engine ────────────────────────────────────────────────────
  const engineBySession = useChatStore((s) => s.engineBySession)
  const setEngine = useChatStore((s) => s.setEngine)
  const naeStatusInfo = useNativeAgentStore((s) => s.statusInfo)
  const isNaeEnabled = useNativeAgentStore((s) => s.isEnabled)
  const naeActiveQueries = useNativeAgentStore((s) => s.activeQueries)

  const selectedEngine: 'rlm' | 'nae' = currentSessionId
    ? (engineBySession[currentSessionId] ?? (isNaeEnabled ? 'nae' : 'rlm'))
    : isNaeEnabled
      ? 'nae'
      : 'rlm'
  const isRlmReady = statusInfo.status === 'ready'
  const isNaeReady = naeStatusInfo.status === 'ready' || naeStatusInfo.status === 'busy'
  /** True when the active engine is ready to accept a query */
  const isReady = selectedEngine === 'nae' ? isNaeEnabled && isNaeReady : isRlmReady
  const [atBottom, setAtBottom] = useState(true)
  const [showSkillPicker, setShowSkillPicker] = useState(false)
  const [showWorkflowPicker, setShowWorkflowPicker] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const virtuosoRef = useRef<VirtuosoHandle>(null)
  const [completionToast, setCompletionToast] = useState<string | null>(null)
  /** True when user clicked ↺ Run again — next send will reset + re-arm the pipeline */
  const [workflowArmed, setWorkflowArmed] = useState(false)
  const prevWorkflowStatusRef = useRef<string | null>(null)
  /** Smart-intent disambiguation toast */
  const [intentToast, setIntentToast] = useState<{
    text: string
    onConfirm: () => void
    timer: ReturnType<typeof setTimeout>
  } | null>(null)
  const [intentCountdown, setIntentCountdown] = useState(10)
  /** Tracks how many workflow runs have completed to insert timeline dividers */
  const workflowRunCountRef = useRef(0)
  /** Message IDs where a new workflow run starts — used to render dividers */
  const [runDividerBeforeIds, setRunDividerBeforeIds] = useState<Set<string>>(new Set())
  const [input, setInput] = useState('')

  const activeSkill = currentSessionId ? (sessionSkills[currentSessionId] ?? null) : null
  const activeWorkflow = currentSessionId ? (sessionWorkflows[currentSessionId] ?? null) : null

  const isStreaming = sessionStreaming?.isStreaming ?? false
  const activeDocCount = sessionDocuments.filter((sd) => sd.active).length
  const globalMcpCount = servers.filter((s) => s.isGlobal && s.isEnabled).length
  const sessionMcpCount = sessionLinks.filter((l) => l.isActive).length
  const activeMcpCount = globalMcpCount + sessionMcpCount

  // Auto-resize textarea
  useEffect(() => {
    const ta = textareaRef.current
    if (!ta) return
    ta.style.height = 'auto'
    ta.style.height = `${Math.min(ta.scrollHeight, 180)}px`
  }, [input])

  // Consume pendingAutoSends — fires when the queue dequeues a waiting query
  // for the CURRENT session. Background sessions are handled in App.tsx.
  useEffect(() => {
    if (!currentSessionId) return
    const hasPending = pendingAutoSends.some((p) => p.sessionId === currentSessionId)
    if (!hasPending) return
    const text = consumeAutoSend(currentSessionId)
    if (!text) return
    // Populate input and trigger send on next tick
    setInput(text)
    pendingAutoSendRef.current = true
  }, [pendingAutoSends, currentSessionId, consumeAutoSend])

  // Arm / disarm the workflow for a fresh run
  const handleArmWorkflow = useCallback(() => {
    setWorkflowArmed(true)
    // Clear any pending intent toast
    setIntentToast((prev) => {
      if (prev) clearTimeout(prev.timer)
      return null
    })
  }, [])

  const handleDisarmWorkflow = useCallback(() => {
    setWorkflowArmed(false)
  }, [])

  // Workflow completion toast — fires once when status transitions running → completed
  useEffect(() => {
    const currentStatus = activeWorkflow?.status ?? null
    if (currentStatus === 'completed' && prevWorkflowStatusRef.current === 'running') {
      // Find only the CURRENT run's non-final steps by scoping between the
      // just-completed final step and the previous final step (if any).
      const allFinal = messages.filter((m) => m.metadata?.isWorkflowFinalStep === true)
      const latestFinal = allFinal.at(-1)
      const prevFinal = allFinal.at(-2)
      const latestFinalIdx = latestFinal ? messages.findIndex((m) => m.id === latestFinal.id) : -1
      const prevFinalIdx = prevFinal ? messages.findIndex((m) => m.id === prevFinal.id) : -1
      const stepMessages = messages.filter(
        (m, idx) =>
          m.metadata?.workflowStepOrder !== undefined &&
          !m.metadata?.isWorkflowFinalStep &&
          idx > prevFinalIdx &&
          idx < latestFinalIdx
      )
      if (stepMessages.length > 0) {
        // Start the collapse animation — keep steps visible for 380ms, then drop them
        setCollapsingStepIds(new Set(stepMessages.map((m) => m.id)))
        setTimeout(() => setCollapsingStepIds(new Set()), 420)

        setCompletionToast(
          `Workflow complete · ${stepMessages.length} step${
            stepMessages.length !== 1 ? 's' : ''
          } archived in drilldown`
        )
        setTimeout(() => setCompletionToast(null), 4000)
      }
    }
    // Disarm after a run completes so we return to normal chat mode
    if (currentStatus === 'completed') setWorkflowArmed(false)
    prevWorkflowStatusRef.current = currentStatus
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeWorkflow?.status])

  /** Tick the countdown while the intent toast is visible */
  useEffect(() => {
    if (!intentToast) return
    setIntentCountdown(10)
    const tick = setInterval(() => setIntentCountdown((n) => Math.max(0, n - 1)), 1000)
    return () => clearInterval(tick)
  }, [intentToast])

  /** When smart-intent confirm fires, auto-send after input is set */
  const pendingAutoSendRef = useRef(false)
  /** Signals that the next rlm:query should reset + restart the full workflow pipeline */
  const pendingRestartWorkflowRef = useRef(false)

  // Auto-send after smart-intent confirm repopulates the input
  useEffect(() => {
    if (pendingAutoSendRef.current && input.trim()) {
      pendingAutoSendRef.current = false
      const t = setTimeout(() => {
        void handleSend()
      }, 30)
      return () => clearTimeout(t)
    }
    return undefined
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [input])

  const handleSend = useCallback(
    async (overrideText?: string) => {
      const text = (overrideText ?? input).trim()
      if (!text) return

      // ── Queue if same session is already streaming ───────────────────────────
      // Rather than blocking the send entirely, enqueue it. The queue consumer
      // (autoSendPending effect above) will re-trigger handleSend once the
      // current query finishes.
      if (isStreaming && currentSessionId) {
        const queuedId = uuidv4()
        enqueueQuery(currentSessionId, { queryId: queuedId, text })
        setInput('')
        return
      }

      // ── Workflow re-arm: reset pipeline to idle before sending ──────────────
      const sessionIdForReset = currentSessionId ?? ''
      const swForReset = sessionIdForReset
        ? useWorkflowStore.getState().sessionWorkflows[sessionIdForReset]
        : null
      const isWorkflowCompleted = swForReset?.status === 'completed'

      if (isWorkflowCompleted && workflowArmed) {
        // Reset local store immediately for correct UI (currentStep→0, status→idle).
        // The actual DB reset + Python session wipe happens atomically inside rlm:query
        // via the restartWorkflow flag — no separate IPC call needed.
        useWorkflowStore.getState().resetLocalWorkflow(sessionIdForReset)
        setWorkflowArmed(false)
        workflowRunCountRef.current = 1
        pendingRestartWorkflowRef.current = true
      } else if (isWorkflowCompleted && !workflowArmed) {
        // Smart-intent: detect if this looks like a fresh topic (no pronoun refs)
        const looksLikeNewTopic =
          text.length > 30 &&
          !/\b(it|this|that|they|them|those|these|its|their|above|previous|last|prior)\b/i.test(
            text
          )

        if (looksLikeNewTopic && !intentToast) {
          // Show disambiguation toast — default to safe action (chat) after 10s
          const timer = setTimeout(() => {
            setIntentToast(null)
          }, 10000)
          setIntentToast({
            text,
            onConfirm: async () => {
              clearTimeout(timer)
              setIntentToast(null)
              setIntentCountdown(10)
              // Reset local store so the pending handleSend sees 'idle' not 'completed'
              // (prevents the toast from re-appearing on the auto-send)
              useWorkflowStore.getState().resetLocalWorkflow(sessionIdForReset)
              pendingRestartWorkflowRef.current = true
              setInput(text)
              pendingAutoSendRef.current = true
            },
            timer,
          })
          setIntentCountdown(10)
          return
        }
      }

      if (!overrideText) {
        setInput('')
      }

      // Ensure we have a session
      let sessionId: string = currentSessionId ?? ''
      if (!sessionId) {
        try {
          const result = await window.api.invoke('sessions:create', {
            title: text.slice(0, 60) || 'New Chat',
          })
          if (result.ok) {
            addSession(result.data)
            sessionId = result.data.id
            setCurrentSession(sessionId)
            // Apply any skill the user pre-selected before the session existed
            if (pendingSkillId) {
              await useSkillStore.getState().applySkillToSession(sessionId, pendingSkillId)
              useChatStore.getState().setPendingSkillId(null)
            }
            // Apply any workflow the user pre-selected before the session existed
            if (pendingWorkflowId) {
              await useWorkflowStore.getState().applyWorkflowToSession(sessionId, pendingWorkflowId)
              useChatStore.getState().setPendingWorkflowId(null)
            }
          } else {
            sessionId = uuidv4()
          }
        } catch (_) {
          sessionId = uuidv4()
        }
      }

      const queryId = uuidv4()
      const now = new Date().toISOString()

      // Optimistically add user message to UI
      const userMsg: Message = {
        id: uuidv4(),
        sessionId,
        role: 'user',
        content: text,
        createdAt: now,
      }

      // Persist user message
      try {
        const result = await window.api.invoke('messages:add', {
          sessionId,
          message: { sessionId, role: 'user', content: text, createdAt: now },
        })
        if (result.ok) userMsg.id = result.data.id
      } catch (_) {}

      addMessage(userMsg)
      startStreaming(sessionId, queryId)

      // Track in activity center
      const sessionTitle = sessions.find((s) => s.id === sessionId)?.title ?? 'Session'
      addActivityEntry({
        id: crypto.randomUUID(),
        queryId,
        sessionId,
        sessionTitle,
        queryText: text.slice(0, 120),
        startedAt: now,
        status: 'running',
      })

      // Inject a timeline divider only when a new pipeline run was explicitly triggered
      if (workflowRunCountRef.current > 0) {
        setRunDividerBeforeIds((prev) => new Set([...prev, userMsg.id]))
        workflowRunCountRef.current = 0
      }

      // Optimistically transition workflow idle → running so the progress bar
      // appears immediately (the DB update happens in the main process but the
      // renderer store only learns about it via EVT_WORKFLOW_STEP_COMPLETE).
      const sw = useWorkflowStore.getState().sessionWorkflows[sessionId]
      if (sw && sw.status === 'idle') {
        useWorkflowStore.getState().setSessionWorkflowStatus(sessionId, 'running')
      }

      // Auto-rename session when title is still the default 'New Chat'.
      // Do NOT guard with messages.length === 0 — that check uses stale React state
      // (the previous session's messages are still in the store while the async
      // messages:list for the new session is in-flight).
      const session = sessions.find((s) => s.id === sessionId)
      if (session && session.title === 'New Chat') {
        const newTitle = text.slice(0, 60).trim()
        try {
          await window.api.invoke('sessions:update', { id: sessionId, title: newTitle })
          updateSession(sessionId, { title: newTitle })
        } catch (_) {}
      }

      // Fire query to the selected engine
      // Snapshot and clear the restart flag before the async call
      const doRestartWorkflow = pendingRestartWorkflowRef.current
      pendingRestartWorkflowRef.current = false

      // Detect implicit correction signals for NAE so the engine can learn from
      // short follow-ups like "use bullets" or "always use orange and green".
      let implicitSignals: Array<Record<string, unknown>> | undefined
      if (selectedEngine === 'nae' && looksLikeCorrection(text)) {
        const lastAssistant = [...messages]
          .reverse()
          .find((m) => m.sessionId === sessionId && m.role === 'assistant')
        if (lastAssistant) {
          implicitSignals = [
            {
              type: 'user_correction',
              text,
              context: lastAssistant.content.slice(0, 200),
            },
          ]
        }
      }

      try {
        if (selectedEngine === 'nae') {
          // Initialise NAE query state so chunk/final/error handlers can find it
          useNativeAgentStore.getState().initQuery(sessionId, queryId)
          // Documents, MCP servers, and skill are loaded from DB in the main process
          // (native-agent-ipc-handlers.ts mirrors the rlm:query handler approach)
          await window.api.invoke('nae:query', {
            queryId,
            sessionId,
            query: text,
            forceMode: undefined,
            restartWorkflow: doRestartWorkflow,
            implicitSignals,
          })
        } else {
          await window.api.invoke('rlm:query', {
            queryId,
            sessionId,
            prompt: text,
            restartWorkflow: doRestartWorkflow,
          })
        }
      } catch (err: unknown) {
        stopStreaming(sessionId, queryId)
        addMessage({
          id: uuidv4(),
          sessionId,
          role: 'system',
          content: `❌ Failed to send: ${err instanceof Error ? err.message : 'Unknown error'}`,
          createdAt: new Date().toISOString(),
        })
      }
    },
    [
      input,
      isStreaming,
      currentSessionId,
      sessions,
      workflowArmed,
      intentToast,
      selectedEngine,
      addMessage,
      startStreaming,
      stopStreaming,
      addActivityEntry,
      addSession,
      setCurrentSession,
      updateSession,
    ]
  )

  const handleCancel = useCallback(async () => {
    if (!currentSessionId || !sessionStreaming?.queryId) return
    const { queryId } = sessionStreaming
    // Optimistic UI update — clear streaming state immediately so the button
    // disappears and the input re-enables without waiting for the IPC round-trip.
    stopStreaming(currentSessionId, queryId)
    // Add the cancelled system message immediately so the user sees it right
    // away instead of waiting for the Python bridge to confirm cancellation.
    // Mark the queryId so handleRlmError skips adding a duplicate when it fires.
    optimisticallyCancelledQueryIds.add(queryId)
    addMessage({
      id: crypto.randomUUID(),
      sessionId: currentSessionId,
      role: 'system',
      content: '⏹ Query cancelled',
      createdAt: new Date().toISOString(),
    })
    try {
      if (selectedEngine === 'nae') {
        await window.api.invoke('nae:cancel', { queryId })
      } else {
        await window.api.invoke('rlm:cancel', { queryId })
      }
    } catch (_) {}
  }, [currentSessionId, sessionStreaming, selectedEngine, stopStreaming, addMessage])

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      handleSend()
    }
  }

  const handleRegenerate = useCallback(
    (message: Message) => {
      // Locate the preceding user message to re-send as the regeneration prompt.
      const msgIndex = messages.findIndex((m) => m.id === message.id)
      const prevUser = messages
        .slice(0, msgIndex)
        .reverse()
        .find((m) => m.role === 'user')
      if (!prevUser) return

      // Emit an implicit learning signal so the engine records the request.
      void window.api.invoke('nae:send-signal', {
        sessionId: message.sessionId,
        signals: [
          {
            type: 'artifact_regenerated',
            artifact_type: 'response',
            context: message.content.slice(0, 200),
          },
        ],
      })

      // Re-run the previous user message through NAE.
      void handleSend(prevUser.content)
    },
    [messages, handleSend]
  )

  // ── Workflow step grouping ─────────────────────────────────────────────────
  // Once a workflow completes, collapse intermediate step messages out of the
  // main list and surface them only through the final step's drilldown panel.
  // While the workflow is still running, all step messages stay visible so the
  // user can follow progress in real time.
  const isWorkflowRunning = activeWorkflow?.status === 'running'

  // IDs of intermediate step messages currently playing their collapse animation.
  // They stay in allItems during the animation, then disappear once it's done.
  const [collapsingStepIds, setCollapsingStepIds] = useState<Set<string>>(new Set())

  // Position-based helpers — recomputed only when messages change.
  const allFinalStepMsgs = useMemo(
    () => messages.filter((m) => m.metadata?.isWorkflowFinalStep === true),
    [messages]
  )
  const allNonFinalStepMsgs = useMemo(
    () =>
      messages.filter(
        (m) => m.metadata?.workflowStepOrder !== undefined && !m.metadata?.isWorkflowFinalStep
      ),
    [messages]
  )
  // Build an index map for O(1) position lookups.
  const messageIdxMap = useMemo(() => new Map(messages.map((m, i) => [m.id, i])), [messages])

  // A non-final step is permanently hidden from the main list once a final step
  // exists AFTER it — meaning that run has completed and those steps are archived
  // into the drilldown.  This is purely position-based so it works correctly
  // across multiple runs without depending on the current workflow status flag.
  const permanentlyHiddenStepIds = useMemo(() => {
    return new Set(
      allNonFinalStepMsgs
        .filter((m) => {
          const mIdx = messageIdxMap.get(m.id) ?? -1
          return allFinalStepMsgs.some((f) => (messageIdxMap.get(f.id) ?? -1) > mIdx)
        })
        .map((m) => m.id)
    )
  }, [allNonFinalStepMsgs, allFinalStepMsgs, messageIdxMap])

  // Items in collapsingStepIds are kept in allItems temporarily (for the exit
  // animation) and excluded from the permanent hidden set.
  // Memoized so the Set reference is stable when neither set changes, preventing
  // Virtuoso from receiving a new data array on every unrelated render.
  const hiddenStepIds = useMemo(
    () => new Set([...permanentlyHiddenStepIds].filter((id) => !collapsingStepIds.has(id))),
    [permanentlyHiddenStepIds, collapsingStepIds]
  )

  // Build the list items: existing messages (minus permanently hidden steps) + streaming bubble.
  // Memoized — Virtuoso only re-measures when the actual list contents change, not on every
  // iteration event that updates streamingBySession (which is not in this dep array).
  const allItems = useMemo<Array<Message | '__streaming__'>>(
    () => [
      ...messages.filter((m) => !hiddenStepIds.has(m.id)),
      ...(sessionStreaming ? (['__streaming__'] as const) : []),
    ],
    [messages, hiddenStepIds, sessionStreaming]
  )

  if (messages.length === 0 && !sessionStreaming) {
    return (
      <div className="flex flex-col flex-1 min-w-0 overflow-hidden bg-surface-base">
        <EmptyState isReady={isReady} />
        <ChatInput
          input={input}
          setInput={setInput}
          textareaRef={textareaRef}
          isStreaming={isStreaming}
          isReady={isReady}
          activeDocCount={activeDocCount}
          activeMcpCount={activeMcpCount}
          isDocPanelOpen={isDocPanelOpen}
          sessionId={currentSessionId}
          activeSkill={activeSkill}
          activeWorkflow={activeWorkflow}
          pendingSkillId={pendingSkillId}
          pendingWorkflowId={pendingWorkflowId}
          showSkillPicker={showSkillPicker}
          showWorkflowPicker={showWorkflowPicker}
          engine={selectedEngine}
          isNaeEnabled={isNaeEnabled}
          onToggleEngine={() => {
            if (!currentSessionId) return
            setEngine(currentSessionId, selectedEngine === 'nae' ? 'rlm' : 'nae')
          }}
          onSend={handleSend}
          onCancel={handleCancel}
          onKeyDown={handleKeyDown}
          onToggleDocPanel={() => setDocPanelOpen(!isDocPanelOpen)}
          onToggleSkillPicker={() => {
            setShowSkillPicker((v) => !v)
            setShowWorkflowPicker(false)
          }}
          onToggleWorkflowPicker={() => {
            setShowWorkflowPicker((v) => !v)
            setShowSkillPicker(false)
          }}
          onSelectPendingSkill={(id) => useChatStore.getState().setPendingSkillId(id)}
          onSelectPendingWorkflow={(id) => useChatStore.getState().setPendingWorkflowId(id)}
        />
      </div>
    )
  }

  return (
    <div className="flex flex-col flex-1 min-w-0 overflow-hidden bg-surface-base">
      {/* Session context bar: skill + workflow badges + doc/tool counts */}
      {currentSessionId &&
        (activeSkill || activeWorkflow || activeDocCount > 0 || activeMcpCount > 0) && (
          <div className="flex items-center gap-1.5 px-4 h-10 border-b border-border-subtle bg-surface-base shrink-0 flex-wrap">
            {/* Skill badge */}
            {activeSkill && (
              <button
                onClick={() => {
                  setShowSkillPicker(true)
                  setShowWorkflowPicker(false)
                }}
                className="flex items-center gap-1.5 h-6 px-2 rounded-md bg-accent-purple/10 text-accent-purple text-xs font-medium hover:bg-accent-purple/15 transition-colors cursor-pointer"
                title="Click to change skill"
              >
                <Wand2 size={12} />
                <span>{activeSkill.name}</span>
              </button>
            )}
            {/* Workflow badge */}
            {activeWorkflow && (
              <button
                onClick={() => {
                  setShowWorkflowPicker(true)
                  setShowSkillPicker(false)
                }}
                className="flex items-center gap-1.5 h-6 px-2 rounded-md bg-accent-green/10 text-accent-green text-xs font-medium hover:bg-accent-green/15 transition-colors cursor-pointer"
                title="Click to change workflow"
              >
                <GitBranch size={12} />
                <span>
                  {useWorkflowStore
                    .getState()
                    .workflows.find((w) => w.id === activeWorkflow.workflowId)?.name ?? 'Workflow'}
                </span>
                {/* Workflow status dot */}
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    activeWorkflow.status === 'running'
                      ? 'bg-accent-orange animate-pulse'
                      : activeWorkflow.status === 'completed'
                        ? 'bg-accent-green'
                        : activeWorkflow.status === 'failed'
                          ? 'bg-accent-red'
                          : 'bg-accent-green/40'
                  }`}
                />
              </button>
            )}
            {/* Divider if context info follows */}
            {(activeSkill || activeWorkflow) && (activeDocCount > 0 || activeMcpCount > 0) && (
              <div className="w-px h-3 bg-border-subtle mx-0.5" />
            )}
            {/* Doc count badge */}
            {activeDocCount > 0 && (
              <div className="flex items-center gap-1 h-6 px-2 rounded-md bg-surface-hover text-text-muted text-xs">
                <Paperclip size={12} />
                <span>
                  {activeDocCount} doc{activeDocCount !== 1 ? 's' : ''}
                </span>
              </div>
            )}
            {/* MCP count badge */}
            {activeMcpCount > 0 && (
              <div className="flex items-center gap-1 h-6 px-2 rounded-md bg-surface-hover text-text-muted text-xs">
                <Network size={12} />
                <span>
                  {activeMcpCount} tool{activeMcpCount !== 1 ? 's' : ''}
                </span>
              </div>
            )}
          </div>
        )}

      {/* Workflow progress bar */}
      {currentSessionId && (
        <WorkflowProgressBar
          sessionId={currentSessionId}
          isArmed={workflowArmed}
          onArm={handleArmWorkflow}
          onDisarm={handleDisarmWorkflow}
        />
      )}

      {/* Message list */}
      <div className="flex-1 relative">
        {/* Workflow completion toast — absolute top-centre of the message area */}
        <AnimatePresence>
          {completionToast && (
            <motion.div
              key="wf-toast"
              initial={{ opacity: 0, y: -10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.2 }}
              className="absolute top-3 left-0 right-0 z-20 flex justify-center pointer-events-none"
            >
              <button
                onClick={() => {
                  setCompletionToast(null)
                  virtuosoRef.current?.scrollToIndex({
                    index: allItems.length - 1,
                    behavior: 'smooth',
                  })
                }}
                className="flex items-center gap-2 px-3 h-8 rounded-full bg-surface-elevated border border-border-default text-text-primary text-xs font-medium shadow-popover whitespace-nowrap hover:bg-surface-hover transition-colors cursor-pointer pointer-events-auto"
              >
                <CheckCircle2 size={14} className="text-accent-green" />
                {completionToast}
              </button>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Smart-intent disambiguation toast — rendered at outer column level */}

        <Virtuoso
          ref={virtuosoRef}
          data={allItems}
          style={{ height: '100%' }}
          atBottomStateChange={setAtBottom}
          followOutput={(isAtBottom) => (isAtBottom ? 'smooth' : false)}
          itemContent={(_, item) => {
            if (item === '__streaming__') {
              return (
                <StreamingBubble
                  iterations={sessionStreaming?.iterations ?? []}
                  isStreaming={isStreaming}
                  streamText={sessionStreaming?.streamText}
                  engine={selectedEngine}
                  naeQuery={
                    selectedEngine === 'nae' && sessionStreaming?.queryId
                      ? naeActiveQueries.get(sessionStreaming.queryId)
                      : undefined
                  }
                  naePlots={
                    sessionStreaming?.queryId
                      ? (naeActiveQueries.get(sessionStreaming.queryId)?.plots ?? [])
                      : []
                  }
                />
              )
            }
            // Run divider — shown before the first user message of a new pipeline run
            const showDivider = runDividerBeforeIds.has(item.id)

            // For the final workflow step, pass only the steps from the SAME
            // run — i.e. those that appear between the previous final step and
            // this one in the message list.
            const priorSteps = item.metadata?.isWorkflowFinalStep
              ? (() => {
                  const itemIdx = messageIdxMap.get(item.id) ?? -1
                  // Index of the nearest prior final step (the previous run)
                  const prevFinalIdx = allFinalStepMsgs.reduce((best, f) => {
                    const fi = messageIdxMap.get(f.id) ?? -1
                    return fi < itemIdx && fi > best ? fi : best
                  }, -1)
                  return allNonFinalStepMsgs.filter((m) => {
                    const mi = messageIdxMap.get(m.id) ?? -1
                    return mi > prevFinalIdx && mi < itemIdx
                  })
                })()
              : undefined
            // Mark completed intermediate steps while workflow is still running
            // so they show a subtle ‘done’ indicator on their step badge.
            const isPendingStep =
              isWorkflowRunning &&
              item.metadata?.workflowStepOrder !== undefined &&
              !item.metadata?.isWorkflowFinalStep
            // Play a fade+shrink exit animation before the step is removed from the list
            const isCollapsing = collapsingStepIds.has(item.id)
            const lastMessageIndex = allItems.length - 1 - (sessionStreaming ? 1 : 0)
            const isLast = allItems[lastMessageIndex] === item
            const bubble = (
              <MessageBubble
                message={item}
                iterations={item.metadata?.iterations ?? []}
                isLast={isLast}
                priorWorkflowSteps={priorSteps}
                isWorkflowPending={isPendingStep}
                onRegenerate={item.role === 'assistant' ? handleRegenerate : undefined}
              />
            )
            if (isCollapsing) {
              return (
                <motion.div
                  key={item.id}
                  initial={{ opacity: 1, scaleY: 1, transformOrigin: 'top' }}
                  animate={{ opacity: 0, scaleY: 0.6 }}
                  transition={{ duration: 0.35, ease: 'easeIn' }}
                  style={{ overflow: 'hidden' }}
                >
                  {bubble}
                </motion.div>
              )
            }
            if (showDivider) {
              return (
                <>
                  <div className="mx-auto max-w-[760px] flex items-center gap-3 px-6 py-3">
                    <div className="flex-1 h-px bg-border-subtle" />
                    <span className="flex items-center gap-1.5 text-xs text-text-muted">
                      <RotateCcw size={11} className="text-accent-green" />
                      New workflow run
                    </span>
                    <div className="flex-1 h-px bg-border-subtle" />
                  </div>
                  {bubble}
                </>
              )
            }
            return bubble
          }}
        />

        {/* Scroll-to-bottom FAB */}
        <AnimatePresence>
          {!atBottom && (
            <motion.button
              key="scroll-btn"
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 8 }}
              onClick={() =>
                virtuosoRef.current?.scrollToIndex({
                  index: allItems.length - 1,
                  behavior: 'smooth',
                })
              }
              aria-label="Scroll to bottom"
              className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center justify-center w-8 h-8 rounded-full bg-surface-elevated border border-border-default shadow-popover text-text-secondary hover:text-text-primary transition-colors"
            >
              <ChevronDown size={16} />
            </motion.button>
          )}
        </AnimatePresence>
      </div>

      {/* Intent toast — centred above the input bar, scoped to the chat column */}
      <AnimatePresence>
        {intentToast && (
          <motion.div
            key="intent-toast"
            initial={{ opacity: 0, y: 10, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.97 }}
            transition={{ duration: 0.18, ease: 'easeOut' }}
            className="mx-auto mb-2 w-fit flex items-center gap-2.5 pl-4 pr-2 h-11 rounded-xl bg-surface-elevated border border-border-default text-sm shadow-popover whitespace-nowrap"
          >
            <RotateCcw size={14} className="text-accent-green shrink-0" />
            <span className="text-text-primary font-medium">Run the full pipeline again?</span>
            <span className="text-text-muted text-xs tabular-nums">{intentCountdown}s</span>
            <div className="w-px h-4 bg-border-default mx-0.5" />
            <button
              onClick={intentToast.onConfirm}
              className="flex items-center gap-1.5 h-7 px-3 rounded-md bg-accent hover:bg-accent-hover text-accent-fg text-xs font-medium transition-colors"
            >
              Run workflow
            </button>
            <button
              onClick={() => {
                clearTimeout(intentToast.timer)
                setIntentToast(null)
              }}
              className="h-7 px-3 rounded-md hover:bg-surface-hover text-text-secondary text-xs font-medium transition-colors"
            >
              Just chat
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Input */}
      <ChatInput
        input={input}
        setInput={setInput}
        textareaRef={textareaRef}
        isStreaming={isStreaming}
        isReady={isReady}
        activeDocCount={activeDocCount}
        activeMcpCount={activeMcpCount}
        isDocPanelOpen={isDocPanelOpen}
        sessionId={currentSessionId}
        activeSkill={activeSkill}
        activeWorkflow={activeWorkflow}
        pendingSkillId={pendingSkillId}
        pendingWorkflowId={pendingWorkflowId}
        showSkillPicker={showSkillPicker}
        showWorkflowPicker={showWorkflowPicker}
        isWorkflowArmed={workflowArmed}
        isWorkflowCompleted={activeWorkflow?.status === 'completed'}
        engine={selectedEngine}
        isNaeEnabled={isNaeEnabled}
        onToggleEngine={() => {
          if (!currentSessionId) return
          setEngine(currentSessionId, selectedEngine === 'nae' ? 'rlm' : 'nae')
        }}
        onSend={handleSend}
        onCancel={handleCancel}
        onKeyDown={handleKeyDown}
        onToggleDocPanel={() => setDocPanelOpen(!isDocPanelOpen)}
        onToggleSkillPicker={() => {
          setShowSkillPicker((v) => !v)
          setShowWorkflowPicker(false)
        }}
        onToggleWorkflowPicker={() => {
          setShowWorkflowPicker((v) => !v)
          setShowSkillPicker(false)
        }}
        onSelectPendingSkill={(id) => useChatStore.getState().setPendingSkillId(id)}
        onSelectPendingWorkflow={(id) => useChatStore.getState().setPendingWorkflowId(id)}
      />
    </div>
  )
}

// ── Empty state ────────────────────────────────────────────────────────────

function EmptyState({ isReady }: { isReady: boolean }) {
  return (
    <div className="flex-1 flex flex-col items-center justify-center gap-6 text-center px-8 pb-6 overflow-y-auto">
      <MiraLogo size="md" />
      <div className="space-y-2">
        <h2 className="text-2xl font-semibold text-text-primary">
          {isReady ? 'What can I help you with?' : 'Starting up…'}
        </h2>
        <p className="text-base text-text-muted max-w-md mx-auto">
          {isReady
            ? 'Ask a question, attach documents, or run a skill. MIRA reasons step by step and shows its work.'
            : 'MIRA is initializing the reasoning engine. This may take a few seconds.'}
        </p>
      </div>
      {isReady && (
        <div className="grid grid-cols-2 gap-2.5 max-w-[640px] w-full mt-2">
          {SUGGESTIONS.map((s) => (
            <SuggestionCard key={s.label} {...s} />
          ))}
        </div>
      )}
    </div>
  )
}

const SUGGESTIONS = [
  {
    label: 'Analyze data',
    prompt: 'Help me analyze a dataset and find key trends.',
    icon: BarChart3,
  },
  {
    label: 'Legal & compliance',
    prompt: 'Cross-reference contracts, flag conflicting clauses, and surface jurisdiction risks.',
    icon: Scale,
  },
  {
    label: 'Research',
    prompt: 'Explain the key differences between these two approaches:',
    icon: BookOpen,
  },
  { label: 'Problem solve', prompt: 'Help me solve this problem step-by-step:', icon: Lightbulb },
]

function SuggestionCard({
  label,
  prompt,
  icon: Icon,
}: {
  label: string
  prompt: string
  icon: React.ElementType
}) {
  const handleClick = async () => {
    // Just pre-fill input
    const event = new CustomEvent('mira:prefill', { detail: prompt })
    window.dispatchEvent(event)
  }

  return (
    <button
      onClick={handleClick}
      className="flex items-start gap-3 p-3.5 rounded-xl border border-border-subtle bg-surface-raised hover:bg-surface-hover hover:border-border-default text-left transition-colors duration-fast group"
    >
      <Icon
        size={16}
        strokeWidth={1.75}
        className="text-text-muted group-hover:text-accent shrink-0 mt-0.5 transition-colors"
      />
      <div className="min-w-0">
        <p className="text-sm font-medium text-text-primary">{label}</p>
        <p className="text-xs text-text-muted mt-0.5 line-clamp-2">{prompt}</p>
      </div>
    </button>
  )
}

// ── Chat input bar ─────────────────────────────────────────────────────────

interface ChatInputProps {
  input: string
  setInput: (v: string) => void
  textareaRef: React.RefObject<HTMLTextAreaElement>
  isStreaming: boolean
  /** True when the selected engine is ready to process a query */
  isReady: boolean
  activeDocCount: number
  activeMcpCount: number
  isDocPanelOpen: boolean
  sessionId: string | null
  activeSkill: ReturnType<typeof useSkillStore.getState>['sessionSkills'][string] | null
  activeWorkflow: ReturnType<typeof useWorkflowStore.getState>['sessionWorkflows'][string] | null
  pendingSkillId: string | null
  pendingWorkflowId: string | null
  showSkillPicker: boolean
  showWorkflowPicker: boolean
  isWorkflowArmed?: boolean
  isWorkflowCompleted?: boolean
  /** Currently selected inference engine for this session */
  engine: 'rlm' | 'nae'
  /** Whether NAE is enabled in settings (controls toggle visibility) */
  isNaeEnabled: boolean
  /** Toggle the engine between RLM and NAE */
  onToggleEngine: () => void
  onSend: () => void
  onCancel: () => void
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void
  onToggleDocPanel: () => void
  onToggleSkillPicker: () => void
  onToggleWorkflowPicker: () => void
  onSelectPendingSkill: (skillId: string | null) => void
  onSelectPendingWorkflow: (workflowId: string | null) => void
}

function ChatInput({
  input,
  setInput,
  textareaRef,
  isStreaming,
  isReady,
  activeDocCount,
  activeMcpCount,
  isDocPanelOpen,
  sessionId,
  activeSkill,
  activeWorkflow,
  pendingSkillId,
  pendingWorkflowId,
  showSkillPicker,
  showWorkflowPicker,
  isWorkflowArmed = false,
  isWorkflowCompleted = false,
  engine,
  onSend,
  onCancel,
  onKeyDown,
  onToggleDocPanel,
  onToggleSkillPicker,
  onToggleWorkflowPicker,
  onSelectPendingSkill,
  onSelectPendingWorkflow,
}: Readonly<ChatInputProps>) {
  const { skills: allSkills } = useSkillStore()
  const { workflows: allWorkflows } = useWorkflowStore()
  const pendingSkillInfo = pendingSkillId
    ? (allSkills.find((s) => s.id === pendingSkillId) ?? null)
    : null
  const pendingWorkflowInfo = pendingWorkflowId
    ? (allWorkflows.find((w) => w.id === pendingWorkflowId) ?? null)
    : null
  // Listen for suggestion pre-fill
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<string>).detail
      setInput(detail)
      textareaRef.current?.focus()
    }
    window.addEventListener('mira:prefill', handler)
    return () => window.removeEventListener('mira:prefill', handler)
  }, [setInput, textareaRef])

  const toolBtn = (active: boolean, activeCls: string) =>
    `flex items-center gap-1.5 h-7 px-2 rounded-md text-xs transition-colors ${
      active ? activeCls : 'text-text-muted hover:text-text-primary hover:bg-surface-hover'
    }`

  return (
    <div className="px-6 pt-2 pb-4 shrink-0">
      <div
        className={`relative mx-auto max-w-[760px] rounded-2xl border bg-surface-raised shadow-composer transition-colors duration-fast ${
          isWorkflowArmed
            ? 'border-accent-green/60 ring-2 ring-accent-green/15 focus-within:border-accent-green'
            : 'border-border-default focus-within:border-border-muted'
        }`}
      >
        <textarea
          ref={textareaRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={
            !isReady
              ? engine === 'nae'
                ? 'Waiting for Native Agent to start…'
                : 'Waiting for MIRA to start…'
              : isWorkflowArmed
                ? 'Enter your new topic — the pipeline will run all steps'
                : isWorkflowCompleted
                  ? 'Ask a follow-up, or use Run again to start a new pipeline run'
                  : 'Message MIRA'
          }
          disabled={!isReady}
          rows={1}
          aria-label="Message"
          className="w-full resize-none bg-transparent px-4 pt-3.5 pb-12 text-md text-text-primary placeholder:text-text-muted focus:outline-none focus-visible:outline-none disabled:opacity-50 max-h-[200px] custom-scrollbar"
        />

        {/* Toolbar row */}
        <div className="absolute bottom-2 left-2.5 right-2.5 flex items-center justify-between">
          <div className="flex items-center gap-0.5">
            {/* Doc panel toggle */}
            <button
              onClick={onToggleDocPanel}
              title="Documents (⌘D)"
              aria-label="Toggle documents"
              className={toolBtn(isDocPanelOpen, 'bg-surface-active text-text-primary')}
            >
              <Paperclip size={15} strokeWidth={1.75} />
              {activeDocCount > 0 && (
                <span className="font-medium tabular-nums">{activeDocCount}</span>
              )}
            </button>
            {/* MCP panel toggle */}
            <button
              onClick={() => {
                if (!isDocPanelOpen) onToggleDocPanel()
              }}
              title={`${activeMcpCount} MCP server${activeMcpCount !== 1 ? 's' : ''} active`}
              aria-label="MCP tools"
              className={toolBtn(activeMcpCount > 0, 'text-accent hover:bg-accent/10')}
            >
              <Network size={15} strokeWidth={1.75} />
              {activeMcpCount > 0 && (
                <span className="font-medium tabular-nums">{activeMcpCount}</span>
              )}
            </button>

            {/* Skill picker button */}
            <div className="relative">
              <button
                onClick={onToggleSkillPicker}
                title={
                  activeSkill
                    ? `Skill: ${activeSkill.name} (click to change)`
                    : pendingSkillInfo
                      ? `${pendingSkillInfo.name} pre-applied (click to change)`
                      : 'Attach a skill'
                }
                className={toolBtn(
                  !!(activeSkill || pendingSkillId),
                  'bg-accent-purple/10 text-accent-purple'
                )}
              >
                <Wand2 size={15} strokeWidth={1.75} />
                {activeSkill && (
                  <span className="font-medium max-w-[120px] truncate">{activeSkill.name}</span>
                )}
                {!activeSkill && pendingSkillInfo && (
                  <span className="font-medium max-w-[120px] truncate">
                    {pendingSkillInfo.name}
                  </span>
                )}
              </button>
              {showSkillPicker && (
                <SkillPicker
                  sessionId={sessionId}
                  pendingSkillId={pendingSkillId}
                  onClose={onToggleSkillPicker}
                  onSelectPending={onSelectPendingSkill}
                  direction="up"
                />
              )}
            </div>

            {/* Workflow picker button */}
            <div className="relative">
              <button
                onClick={onToggleWorkflowPicker}
                title={
                  activeWorkflow
                    ? 'Workflow active (click to change)'
                    : pendingWorkflowId
                      ? `"${pendingWorkflowInfo?.name ?? 'Workflow'}" pre-selected (click to change)`
                      : 'Attach a workflow'
                }
                className={toolBtn(
                  !!(activeWorkflow || pendingWorkflowId),
                  'bg-accent-green/10 text-accent-green'
                )}
              >
                <GitBranch size={15} strokeWidth={1.75} />
                {activeWorkflow && (
                  <span className="font-medium max-w-[120px] truncate">
                    {useWorkflowStore
                      .getState()
                      .workflows.find((w) => w.id === activeWorkflow.workflowId)?.name ??
                      'Workflow'}
                  </span>
                )}
                {!activeWorkflow && pendingWorkflowId && (
                  <span className="font-medium max-w-[120px] truncate">
                    {pendingWorkflowInfo?.name ?? 'Workflow'}
                  </span>
                )}
              </button>
              {showWorkflowPicker && (
                <WorkflowPicker
                  sessionId={sessionId ?? null}
                  onClose={onToggleWorkflowPicker}
                  onSelectPending={onSelectPendingWorkflow}
                  direction="up"
                />
              )}
            </div>
          </div>

          {/* Send / cancel */}
          <div className="flex items-center gap-2">
            {input.trim() && !isStreaming && (
              <span className="text-2xs text-text-muted">↵ to send · ⇧↵ new line</span>
            )}
            {isStreaming ? (
              <button
                onClick={onCancel}
                aria-label="Stop"
                className="flex items-center gap-1.5 h-8 px-3 rounded-lg border border-border-default bg-surface-overlay hover:bg-surface-active text-text-primary text-xs font-medium transition-colors"
              >
                <Square size={11} fill="currentColor" />
                Stop
              </button>
            ) : (
              <button
                onClick={onSend}
                aria-label="Send"
                disabled={!input.trim() || !isReady}
                className="flex items-center justify-center w-8 h-8 rounded-lg bg-accent hover:bg-accent-hover disabled:bg-surface-active disabled:text-text-muted disabled:cursor-not-allowed text-accent-fg transition-colors"
              >
                <ArrowUp size={16} strokeWidth={2.25} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
