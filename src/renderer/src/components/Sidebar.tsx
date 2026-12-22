import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  SquarePen,
  Search,
  MessageSquare,
  Pin,
  PinOff,
  Pencil,
  Trash2,
  PanelLeftClose,
  PanelLeftOpen,
  X,
  Wand2,
  GitBranch,
  LayoutList,
  CalendarDays,
  Download,
  Square,
  AlertTriangle,
} from 'lucide-react'
import { useChatStore } from '../store/chatStore'
import { useWorkflowStore } from '../store/workflowStore'
import type { Session, SessionType } from '@shared/types'
import { MiraLogo } from './MiraLogo'

// ─── Helpers ──────────────────────────────────────────────────────────────────

function isRecentlyActive(iso: string): boolean {
  return Date.now() - new Date(iso).getTime() < 10 * 60 * 1000
}

function formatRelative(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  if (days < 7) return `${days}d ago`
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

// ─── Grouping ─────────────────────────────────────────────────────────────────

type GroupMode = 'time' | 'type'

function groupByTime(sessions: Session[]): { label: string; items: Session[] }[] {
  const today: Session[] = []
  const yesterday: Session[] = []
  const thisWeek: Session[] = []
  const older: Session[] = []
  const now = new Date()
  const nowDate = new Date(now.getFullYear(), now.getMonth(), now.getDate())

  for (const s of [...sessions].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  )) {
    const d = new Date(s.updatedAt)
    const dDate = new Date(d.getFullYear(), d.getMonth(), d.getDate())
    const diff = Math.round((nowDate.getTime() - dDate.getTime()) / 86_400_000)
    if (diff === 0) today.push(s)
    else if (diff === 1) yesterday.push(s)
    else if (diff < 7) thisWeek.push(s)
    else older.push(s)
  }

  return [
    { label: 'Today', items: today },
    { label: 'Yesterday', items: yesterday },
    { label: 'This week', items: thisWeek },
    { label: 'Older', items: older },
  ].filter((g) => g.items.length > 0)
}

function groupByType(sessions: Session[]): { label: string; items: Session[] }[] {
  const sorted = [...sessions].sort(
    (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
  )
  const chats = sorted.filter((s) => (s.sessionType ?? 'chat') === 'chat')
  const skills = sorted.filter((s) => s.sessionType === 'skill')
  const workflows = sorted.filter((s) => s.sessionType === 'workflow')
  return [
    { label: 'Workflows', items: workflows },
    { label: 'Skills', items: skills },
    { label: 'Chats', items: chats },
  ].filter((g) => g.items.length > 0)
}

// ─── Smart search ─────────────────────────────────────────────────────────────

function filterSessions(sessions: Session[], query: string): Session[] {
  const q = query.trim().toLowerCase()
  if (!q) return sessions

  // Prefix modifiers: type:workflow, type:skill, type:chat, skill:<name>, @today
  if (q === '@today') {
    const now = new Date()
    const nowDate = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    return sessions.filter((s) => {
      const d = new Date(s.updatedAt)
      const dDate = new Date(d.getFullYear(), d.getMonth(), d.getDate())
      return Math.round((nowDate.getTime() - dDate.getTime()) / 86_400_000) === 0
    })
  }

  const typeMatch = q.match(/^type:(chat|skill|workflow)\s*(.*)$/)
  if (typeMatch) {
    const typeFilter = typeMatch[1] as SessionType
    const rest = typeMatch[2].trim()
    const byType = sessions.filter((s) => (s.sessionType ?? 'chat') === typeFilter)
    return rest ? byType.filter((s) => s.title.toLowerCase().includes(rest)) : byType
  }

  const skillMatch = q.match(/^skill:(.+)$/)
  if (skillMatch) {
    const skillQ = skillMatch[1].trim()
    return sessions.filter((s) => s.skillName?.toLowerCase().includes(skillQ))
  }

  const wfMatch = q.match(/^workflow:(.+)$/)
  if (wfMatch) {
    const wfQ = wfMatch[1].trim()
    return sessions.filter((s) => s.workflowName?.toLowerCase().includes(wfQ))
  }

  return sessions.filter(
    (s) =>
      s.title.toLowerCase().includes(q) ||
      s.skillName?.toLowerCase().includes(q) ||
      s.workflowName?.toLowerCase().includes(q)
  )
}

// ─── Session type config ───────────────────────────────────────────────────────

const TYPE_CONFIG: Record<
  SessionType,
  {
    icon: React.ElementType
    activeAccent: string
    mutedAccent: string
    border: string
    badge: string
    label: string
  }
> = {
  chat: {
    icon: MessageSquare,
    activeAccent: 'text-accent-blue',
    mutedAccent: 'text-text-muted',
    border: '',
    badge: 'bg-accent-blue/15 text-accent-blue',
    label: 'Chat',
  },
  skill: {
    icon: Wand2,
    activeAccent: 'text-accent-purple',
    mutedAccent: 'text-accent-purple/70',
    border: '',
    badge: 'bg-accent-purple/10 text-accent-purple',
    label: 'Skill',
  },
  workflow: {
    icon: GitBranch,
    activeAccent: 'text-accent-green',
    mutedAccent: 'text-accent-green/70',
    border: '',
    badge: 'bg-accent-green/10 text-accent-green',
    label: 'Workflow',
  },
}

// ─── Filter tab bar ────────────────────────────────────────────────────────────

interface FilterTabsProps {
  sessions: Session[]
  activeFilter: SessionType | 'all'
  onChange: (f: SessionType | 'all') => void
}

function FilterTabs({ sessions, activeFilter, onChange }: FilterTabsProps) {
  const counts = {
    all: sessions.length,
    chat: sessions.filter((s) => (s.sessionType ?? 'chat') === 'chat').length,
    skill: sessions.filter((s) => s.sessionType === 'skill').length,
    workflow: sessions.filter((s) => s.sessionType === 'workflow').length,
  }

  const tabs: { key: SessionType | 'all'; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'chat', label: 'Chats' },
    { key: 'skill', label: 'Skills' },
    { key: 'workflow', label: 'Flows' },
  ]

  return (
    <div className="flex gap-0.5 mx-3 mb-2 p-0.5 rounded-lg bg-surface-overlay border border-border-subtle">
      {tabs.map((t) => {
        const isActive = activeFilter === t.key
        const count = counts[t.key]
        if (t.key !== 'all' && count === 0) return null
        return (
          <button
            key={t.key}
            onClick={() => onChange(t.key)}
            className={`flex-1 flex items-center justify-center gap-1 h-6 px-1.5 rounded-md text-xs font-medium transition-colors ${
              isActive
                ? 'bg-surface-raised text-text-primary shadow-sm'
                : 'text-text-muted hover:text-text-primary'
            }`}
            title={`Show ${t.label} (${count})`}
          >
            {t.label}
            {count > 0 && <span className="text-2xs tabular-nums text-text-muted">{count}</span>}
          </button>
        )
      })}
    </div>
  )
}

// ─── Workflow progress chip ────────────────────────────────────────────────────

function WorkflowStatusChip({ sessionId }: { sessionId: string }) {
  const sw = useWorkflowStore((s) => s.sessionWorkflows[sessionId])
  const workflows = useWorkflowStore((s) => s.workflows)
  if (!sw) return null
  const wf = workflows.find((w) => w.id === sw.workflowId)
  const totalSteps = wf?.steps.length ?? 0
  const stepLabel =
    totalSteps > 0 ? `${Math.min(sw.currentStep + 1, totalSteps)}/${totalSteps}` : null

  const statusColors: Record<string, string> = {
    idle: 'bg-surface-overlay text-text-muted',
    running: 'bg-accent-orange/10 text-accent-orange',
    completed: 'bg-accent-green/10 text-accent-green',
    failed: 'bg-accent-red/10 text-accent-red',
  }
  const dotColors: Record<string, string> = {
    idle: 'bg-text-muted',
    running: 'bg-accent-orange animate-pulse',
    completed: 'bg-accent-green',
    failed: 'bg-accent-red',
  }

  return (
    <div
      className={`inline-flex items-center gap-1 h-4 px-1.5 rounded-md text-2xs font-medium tabular-nums shrink-0 ${statusColors[sw.status] ?? statusColors.idle}`}
    >
      <div className={`w-1.5 h-1.5 rounded-full ${dotColors[sw.status] ?? dotColors.idle}`} />
      {stepLabel && <span>{stepLabel}</span>}
    </div>
  )
}

// ─── Export helper ────────────────────────────────────────────────────────────

type ExportMessage = {
  role: string
  content: string
  createdAt?: string
  metadata?: {
    workflowHumanReview?: boolean
    workflowStepName?: string
    workflowStepOrder?: number
    workflowStepType?: string
    isWorkflowFinalStep?: boolean
  }
}

function stepPrefix(meta: ExportMessage['metadata']): string {
  if (!meta?.workflowStepName) return ''
  const order = meta.workflowStepOrder
  const num = order == null ? '' : `Step ${order + 1} · `
  return `*${num}${meta.workflowStepName}*\n\n`
}

function renderMessageBlock(msg: ExportMessage): string[] {
  const meta = msg.metadata
  const isHumanReview = meta?.workflowHumanReview === true
  const ts = msg.createdAt ? `*${new Date(msg.createdAt).toLocaleString()}*` : ''

  if (isHumanReview) {
    const stepName = meta?.workflowStepName ?? 'Human Review'
    const order = meta?.workflowStepOrder
    const num = order == null ? '' : `Step ${order + 1} · `
    return [`### ⏸ ${num}${stepName}`, ts, ``, msg.content, ``, `---`, ``]
  }

  const speaker = msg.role === 'user' ? '**You**' : '**Mira**'
  return [`### ${speaker}`, ts, ``, `${stepPrefix(meta)}${msg.content}`, ``, `---`, ``]
}

function buildExportMarkdown(s: Session, messages: ExportMessage[]): string {
  const typeLabel = s.sessionType
    ? s.sessionType.charAt(0).toUpperCase() + s.sessionType.slice(1)
    : 'Chat'
  const skillPart = s.skillName ? `  |  **Skill:** ${s.skillName}` : ''
  const wfPart = s.workflowName ? `  |  **Workflow:** ${s.workflowName}` : ''

  const lines: string[] = [
    `# ${s.title}`,
    ``,
    `**Type:** ${typeLabel}${skillPart}${wfPart}`,
    `**Exported:** ${new Date().toLocaleString()}`,
    ``,
    `---`,
    ``,
  ]

  for (const msg of messages) {
    const isHumanReview = msg.metadata?.workflowHumanReview === true
    if (msg.role === 'system' && !isHumanReview) continue
    if (!msg.content?.trim() && !isHumanReview) continue
    lines.push(...renderMessageBlock(msg))
  }

  return lines.join('\n')
}

interface ContextMenu {
  sessionId: string
  x: number
  y: number
}

// ─── Sidebar ──────────────────────────────────────────────────────────────────

export function Sidebar() {
  const [collapsed, setCollapsed] = useState(false)
  const [query, setQuery] = useState('')
  const [contextMenu, setContextMenu] = useState<ContextMenu | null>(null)
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [activeFilter, setActiveFilter] = useState<SessionType | 'all'>('all')
  const [groupMode, setGroupMode] = useState<GroupMode>('time')

  const renameRef = useRef<HTMLInputElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const contextMenuRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [focusedIdx, setFocusedIdx] = useState<number>(-1)

  const {
    sessions,
    currentSessionId,
    setCurrentSession,
    updateSession,
    removeSession,
    addSession,
    streamingBySession,
    interruptedSessionIds,
    clearInterrupted,
  } = useChatStore()

  // ── Filter & group ──────────────────────────────────────────────────────────

  const pinned = sessions.filter((s) => s.pinned)
  const unpinned = sessions.filter((s) => !s.pinned)

  const typeFiltered = (arr: Session[]) => {
    const t =
      activeFilter === 'all' ? arr : arr.filter((s) => (s.sessionType ?? 'chat') === activeFilter)
    return filterSessions(t, query)
  }

  const pinnedFiltered = typeFiltered(pinned)
  const unpinnedFiltered = typeFiltered(unpinned)

  const groups =
    groupMode === 'time' ? groupByTime(unpinnedFiltered) : groupByType(unpinnedFiltered)

  // Flat list for keyboard nav
  const flatItems = useMemo(
    () => [...pinnedFiltered, ...unpinnedFiltered],
    [pinnedFiltered, unpinnedFiltered] // eslint-disable-line react-hooks/preserve-manual-memoization
  )

  // ── Keyboard navigation ─────────────────────────────────────────────────────

  const handleDelete = useCallback(
    async (sessionId: string) => {
      setContextMenu(null)
      try {
        await window.api.invoke('sessions:delete', { id: sessionId })
      } catch (_) {}
      removeSession(sessionId)
      if (currentSessionId === sessionId) setCurrentSession(null)
    },
    [currentSessionId, removeSession, setCurrentSession]
  )

  const handleKeyNav = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setFocusedIdx((i) => Math.min(i + 1, flatItems.length - 1))
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        setFocusedIdx((i) => Math.max(i - 1, 0))
      } else if (e.key === 'Enter' && focusedIdx >= 0) {
        const s = flatItems[focusedIdx]
        if (s) setCurrentSession(s.id)
      } else if (e.key === 'Delete' && focusedIdx >= 0) {
        const s = flatItems[focusedIdx]
        if (s) handleDelete(s.id)
      }
    },
    [flatItems, focusedIdx, setCurrentSession, handleDelete]
  )

  // ── Outside-click closes context menu ───────────────────────────────────────

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (contextMenuRef.current && !contextMenuRef.current.contains(e.target as Node)) {
        setContextMenu(null)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])

  useEffect(() => {
    if (renamingId && renameRef.current) renameRef.current.focus()
  }, [renamingId])

  // ── Actions ─────────────────────────────────────────────────────────────────

  const handleNewChat = async () => {
    try {
      const result = await window.api.invoke('sessions:create', { title: 'New Chat' })
      if (result.ok) {
        addSession(result.data)
        // Clear any pending skill/workflow from "Test in Chat" navigation
        useChatStore.getState().setPendingSkillId(null)
        useChatStore.getState().setPendingWorkflowId(null)
        setCurrentSession(result.data.id)
      }
    } catch (_) {
      setCurrentSession(null)
    }
  }

  const handleContextMenu = (e: React.MouseEvent, sessionId: string) => {
    e.preventDefault()
    e.stopPropagation()
    setContextMenu({ sessionId, x: e.clientX, y: e.clientY })
  }

  const startRename = (s: Session) => {
    setContextMenu(null)
    setRenamingId(s.id)
    setRenameValue(s.title)
  }

  const commitRename = async () => {
    if (!renamingId) return
    const title = renameValue.trim() || 'Untitled'
    try {
      const result = await window.api.invoke('sessions:update', { id: renamingId, title })
      if (result.ok) updateSession(renamingId, { title })
    } catch (_) {
      updateSession(renamingId, { title })
    }
    setRenamingId(null)
  }

  const handlePin = async (s: Session) => {
    setContextMenu(null)
    const pinned = !s.pinned
    try {
      await window.api.invoke('sessions:update', { id: s.id, pinned })
    } catch (_) {}
    updateSession(s.id, { pinned })
  }

  const handleExport = async (s: Session) => {
    setContextMenu(null)
    let messages: ExportMessage[] = []
    try {
      const result = await window.api.invoke('messages:list', { sessionId: s.id })
      if (result.ok && Array.isArray(result.data)) messages = result.data
    } catch (_) {}

    const markdown = buildExportMarkdown(s, messages)
    const blob = new Blob([markdown], { type: 'text/markdown' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${s.title.replaceAll(' ', '_')}.md`
    a.click()
    URL.revokeObjectURL(url)
  }

  const ctxSession = contextMenu ? sessions.find((s) => s.id === contextMenu.sessionId) : null

  // ── Collapsed rail ──────────────────────────────────────────────────────────

  if (collapsed) {
    return (
      <motion.div
        initial={false}
        animate={{ width: 52 }}
        className="flex flex-col items-center py-3 gap-2 bg-surface-base border-r border-border-subtle shrink-0"
      >
        <MiraLogo size="sm" />
        <button
          onClick={handleNewChat}
          aria-label="New chat"
          className="mt-1 flex items-center justify-center w-8 h-8 rounded-lg text-text-secondary hover:bg-surface-hover hover:text-text-primary transition-colors"
          title="New chat (⌘N)"
        >
          <SquarePen size={16} strokeWidth={1.75} />
        </button>
        <button
          onClick={() => setCollapsed(false)}
          aria-label="Expand sidebar"
          className="flex items-center justify-center w-8 h-8 rounded-lg text-text-muted hover:bg-surface-hover hover:text-text-primary transition-colors mt-auto"
          title="Expand sidebar"
        >
          <PanelLeftOpen size={16} strokeWidth={1.75} />
        </button>
      </motion.div>
    )
  }

  // ── Full sidebar ────────────────────────────────────────────────────────────

  return (
    <motion.div
      initial={false}
      animate={{ width: 264 }}
      className="flex flex-col w-[264px] shrink-0 bg-surface-base border-r border-border-subtle overflow-hidden"
      onKeyDown={handleKeyNav}
      tabIndex={-1}
    >
      {/* Header */}
      <div className="flex items-center gap-2 px-3 pt-3 pb-2">
        <MiraLogo size="xs" />
        <span className="text-sm font-semibold tracking-[0.18em] text-text-primary flex-1 select-none">
          MIRA
        </span>
        {/* Group-by toggle */}
        <button
          onClick={() => setGroupMode((m) => (m === 'time' ? 'type' : 'time'))}
          aria-label={groupMode === 'time' ? 'Group by type' : 'Group by date'}
          className={`flex items-center justify-center w-7 h-7 rounded-md transition-colors ${groupMode === 'type' ? 'bg-surface-active text-text-primary' : 'text-text-muted hover:text-text-primary hover:bg-surface-hover'}`}
          title={groupMode === 'time' ? 'Group by type' : 'Group by date'}
        >
          {groupMode === 'time' ? (
            <LayoutList size={15} strokeWidth={1.75} />
          ) : (
            <CalendarDays size={15} strokeWidth={1.75} />
          )}
        </button>
        <button
          onClick={() => setCollapsed(true)}
          aria-label="Collapse sidebar"
          className="flex items-center justify-center w-7 h-7 rounded-md text-text-muted hover:text-text-primary hover:bg-surface-hover transition-colors"
          title="Collapse sidebar"
        >
          <PanelLeftClose size={15} strokeWidth={1.75} />
        </button>
      </div>

      {/* New chat */}
      <div className="px-3 pb-2">
        <button
          onClick={handleNewChat}
          className="w-full flex items-center gap-2 h-8 px-2.5 rounded-lg border border-border-default bg-surface-raised text-sm font-medium text-text-primary hover:bg-surface-hover hover:border-border-muted transition-colors"
          title="New chat (⌘N)"
        >
          <SquarePen size={15} strokeWidth={1.75} className="text-text-secondary" />
          <span className="flex-1 text-left">New chat</span>
          <span className="text-2xs text-text-muted font-sans">⌘N</span>
        </button>
      </div>

      {/* Search */}
      <div className="px-3 pb-2">
        <div className="relative">
          <Search
            size={14}
            className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"
          />
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search sessions"
            title="Tip: type:workflow, type:skill, skill:name, @today"
            className="w-full h-8 pl-8 pr-7 text-sm bg-transparent border border-transparent rounded-lg text-text-primary placeholder:text-text-muted hover:bg-surface-hover focus:bg-surface-raised focus:border-border-default focus:outline-none transition-colors"
          />
          {query && (
            <button
              onClick={() => setQuery('')}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-primary"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Filter tabs */}
      <FilterTabs
        sessions={filterSessions(sessions, query)}
        activeFilter={activeFilter}
        onChange={setActiveFilter}
      />

      {/* Session groups */}
      <div ref={listRef} className="flex-1 overflow-y-auto px-2 pb-2 space-y-4 custom-scrollbar">
        {flatItems.length === 0 && (
          <div className="flex flex-col items-center justify-center h-32 gap-2 text-text-muted">
            <MessageSquare size={22} strokeWidth={1.5} className="opacity-50" />
            <p className="text-sm">No sessions found</p>
            {query && <p className="text-xs">Try type:workflow or @today</p>}
          </div>
        )}

        {/* Pinned section */}
        {pinnedFiltered.length > 0 && (
          <div>
            <p className="px-2.5 pb-1 text-xs font-medium text-text-muted flex items-center gap-1.5">
              <Pin size={11} className="rotate-45" />
              Pinned
            </p>
            <div className="space-y-0.5">
              {pinnedFiltered.map((session, i) => (
                <SessionRow
                  key={session.id}
                  session={session}
                  isActive={session.id === currentSessionId}
                  isRenaming={renamingId === session.id}
                  renameValue={renameValue}
                  renameRef={renameRef}
                  isFocused={focusedIdx === i}
                  isStreaming={!!streamingBySession[session.id]?.isStreaming}
                  isInterrupted={interruptedSessionIds.has(session.id)}
                  onStopStream={async () => {
                    const qid = streamingBySession[session.id]?.queryId
                    if (qid) {
                      useChatStore.getState().stopStreaming(session.id, qid)
                      await window.api.invoke('rlm:cancel', { queryId: qid }).catch(() => {})
                    }
                  }}
                  onClearInterrupted={() => clearInterrupted(session.id)}
                  onSelect={() => {
                    useChatStore.getState().setPendingSkillId(null)
                    useChatStore.getState().setPendingWorkflowId(null)
                    setCurrentSession(session.id)
                    setFocusedIdx(i)
                  }}
                  onContextMenu={(e) => handleContextMenu(e, session.id)}
                  onRenameChange={setRenameValue}
                  onRenameCommit={commitRename}
                  onRenameCancel={() => setRenamingId(null)}
                />
              ))}
            </div>
          </div>
        )}

        {/* Time / type groups */}
        {groups.map((group) => (
          <div key={group.label}>
            <p className="px-2.5 pb-1 text-xs font-medium text-text-muted">{group.label}</p>
            <div className="space-y-0.5">
              {group.items.map((session) => {
                const globalIdx = flatItems.indexOf(session)
                return (
                  <SessionRow
                    key={session.id}
                    session={session}
                    isActive={session.id === currentSessionId}
                    isRenaming={renamingId === session.id}
                    renameValue={renameValue}
                    renameRef={renameRef}
                    isFocused={focusedIdx === globalIdx}
                    isStreaming={!!streamingBySession[session.id]?.isStreaming}
                    isInterrupted={interruptedSessionIds.has(session.id)}
                    onStopStream={async () => {
                      const qid = streamingBySession[session.id]?.queryId
                      if (qid) {
                        useChatStore.getState().stopStreaming(session.id, qid)
                        await window.api.invoke('rlm:cancel', { queryId: qid }).catch(() => {})
                      }
                    }}
                    onClearInterrupted={() => clearInterrupted(session.id)}
                    onSelect={() => {
                      useChatStore.getState().setPendingSkillId(null)
                      useChatStore.getState().setPendingWorkflowId(null)
                      setCurrentSession(session.id)
                      setFocusedIdx(globalIdx)
                    }}
                    onContextMenu={(e) => handleContextMenu(e, session.id)}
                    onRenameChange={setRenameValue}
                    onRenameCommit={commitRename}
                    onRenameCancel={() => setRenamingId(null)}
                  />
                )
              })}
            </div>
          </div>
        ))}
      </div>

      {/* Context menu */}
      <AnimatePresence>
        {contextMenu && ctxSession && (
          <motion.div
            ref={contextMenuRef}
            key="ctx"
            initial={{ opacity: 0, scale: 0.95 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95 }}
            transition={{ duration: 0.1 }}
            style={{ top: contextMenu.y, left: contextMenu.x }}
            className="fixed z-50 w-48 bg-surface-elevated rounded-xl shadow-popover p-1 text-sm"
          >
            <button
              onClick={() => startRename(ctxSession)}
              className="w-full flex items-center gap-2.5 h-8 px-2.5 rounded-md hover:bg-surface-hover text-text-primary"
            >
              <Pencil size={14} className="text-text-muted" /> Rename
            </button>
            <button
              onClick={() => handlePin(ctxSession)}
              className="w-full flex items-center gap-2.5 h-8 px-2.5 rounded-md hover:bg-surface-hover text-text-primary"
            >
              {ctxSession.pinned ? (
                <PinOff size={14} className="text-text-muted" />
              ) : (
                <Pin size={14} className="text-text-muted" />
              )}
              {ctxSession.pinned ? 'Unpin' : 'Pin'}
            </button>
            <button
              onClick={() => handleExport(ctxSession)}
              className="w-full flex items-center gap-2.5 h-8 px-2.5 rounded-md hover:bg-surface-hover text-text-primary"
            >
              <Download size={14} className="text-text-muted" /> Export
            </button>
            <div className="h-px bg-border-subtle mx-1 my-1" />
            <button
              onClick={() => handleDelete(ctxSession.id)}
              className="w-full flex items-center gap-2.5 h-8 px-2.5 rounded-md hover:bg-accent-red/10 text-accent-red"
            >
              <Trash2 size={14} /> Delete
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  )
}

// ─── SessionRow ───────────────────────────────────────────────────────────────

interface SessionRowProps {
  session: Session
  isActive: boolean
  isRenaming: boolean
  isFocused: boolean
  renameValue: string
  renameRef: React.RefObject<HTMLInputElement>
  isStreaming: boolean
  isInterrupted: boolean
  onSelect: () => void
  onContextMenu: (e: React.MouseEvent) => void
  onRenameChange: (v: string) => void
  onRenameCommit: () => void
  onRenameCancel: () => void
  onStopStream: () => void
  onClearInterrupted: () => void
}

function SessionRow({
  session,
  isActive,
  isRenaming,
  isFocused,
  renameValue,
  renameRef,
  isStreaming,
  isInterrupted,
  onSelect,
  onContextMenu,
  onRenameChange,
  onRenameCommit,
  onRenameCancel,
  onStopStream,
  onClearInterrupted,
}: SessionRowProps) {
  const type = (session.sessionType ?? 'chat') as SessionType
  const cfg = TYPE_CONFIG[type]
  const Icon = cfg.icon
  const recent = isRecentlyActive(session.updatedAt)

  return (
    <div
      onClick={onSelect}
      onContextMenu={onContextMenu}
      title={session.lastMessage ? `${session.title}\n${session.lastMessage}` : session.title}
      className={`group relative flex items-start gap-2.5 px-2.5 py-2 rounded-lg cursor-pointer transition-colors duration-fast ${
        isActive
          ? 'bg-surface-active text-text-primary'
          : isFocused
            ? 'bg-surface-hover text-text-primary ring-1 ring-border-default'
            : 'text-text-secondary hover:bg-surface-hover hover:text-text-primary'
      }`}
    >
      {/* Type icon */}
      <Icon
        size={15}
        strokeWidth={1.75}
        className={`mt-0.5 shrink-0 ${isActive ? cfg.activeAccent : cfg.mutedAccent}`}
      />

      {/* Content */}
      <div className="flex-1 min-w-0">
        {isRenaming ? (
          <input
            ref={renameRef}
            value={renameValue}
            onChange={(e) => onRenameChange(e.target.value)}
            onBlur={onRenameCommit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') onRenameCommit()
              if (e.key === 'Escape') onRenameCancel()
            }}
            onClick={(e) => e.stopPropagation()}
            className="w-full bg-surface-raised border border-accent rounded-md px-1.5 py-0.5 text-sm text-text-primary focus:outline-none"
          />
        ) : (
          <p className="text-sm truncate leading-5">{session.title}</p>
        )}

        {/* Sub-label: skill/workflow name OR last message */}
        {!isRenaming && (
          <div className="flex items-center gap-1 min-w-0">
            {type === 'skill' && session.skillName && (
              <span className="text-xs text-text-muted truncate">{session.skillName}</span>
            )}
            {type === 'workflow' && session.workflowName && (
              <span className="text-xs text-text-muted truncate">{session.workflowName}</span>
            )}
            {type === 'chat' && session.lastMessage && (
              <span className="text-xs text-text-muted truncate">{session.lastMessage}</span>
            )}
          </div>
        )}

        {/* Bottom row: date + workflow chip */}
        <div className="flex items-center gap-1.5 mt-0.5">
          <div className="flex items-center gap-1">
            {isStreaming ? (
              <span
                className="w-1.5 h-1.5 rounded-full bg-accent-orange animate-pulse shrink-0"
                title="Processing…"
              />
            ) : recent ? (
              <span
                className="w-1.5 h-1.5 rounded-full bg-accent-green shrink-0"
                title="Active recently"
              />
            ) : null}
            <p className="text-2xs text-text-muted tabular-nums">
              {formatRelative(session.updatedAt)}
            </p>
          </div>
          {type === 'workflow' && <WorkflowStatusChip sessionId={session.id} />}
          {session.pinned && <Pin size={11} className="text-text-muted rotate-45 ml-auto" />}
        </div>
      </div>

      {/* Trailing actions: interrupted badge or stop button */}
      <div className="flex items-center gap-1 shrink-0 self-center">
        {isInterrupted && !isStreaming && (
          <button
            onClick={(e) => {
              e.stopPropagation()
              onClearInterrupted()
            }}
            title="Query was interrupted. Click to dismiss."
            className="flex items-center justify-center w-5 h-5 rounded-md bg-accent-orange/10 text-accent-orange hover:bg-accent-orange/20 transition-colors"
          >
            <AlertTriangle size={12} />
          </button>
        )}
        {isStreaming && (
          <button
            onClick={(e) => {
              e.stopPropagation()
              onStopStream()
            }}
            title="Cancel query"
            aria-label="Cancel query"
            className="flex items-center justify-center w-5 h-5 rounded-md text-text-muted hover:text-accent-red hover:bg-accent-red/10 transition-colors opacity-0 group-hover:opacity-100"
          >
            <Square size={10} fill="currentColor" />
          </button>
        )}
      </div>
    </div>
  )
}
