import { useState } from 'react'
import { X, Check } from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'
import { clsx } from 'clsx'
import { useWorkflowStore } from '../../store/workflowStore'
import { confirmDialog } from '../../lib/confirm'

interface WorkflowPickerProps {
  sessionId: string | null
  onClose: () => void
  direction?: 'down' | 'up'
  /** Called when sessionId is null — caller stores the id to apply on session create */
  onSelectPending?: (workflowId: string | null) => void
}

export function WorkflowPicker({
  sessionId,
  onClose,
  direction = 'down',
  onSelectPending,
}: WorkflowPickerProps): JSX.Element {
  const { workflows, sessionWorkflows, applyWorkflowToSession, detachWorkflowFromSession } =
    useWorkflowStore()
  const activeSession = sessionId ? sessionWorkflows[sessionId] : null
  const [query, setQuery] = useState('')
  const [focusedIndex, setFocusedIndex] = useState(0)

  const filtered = workflows.filter(
    (w) =>
      w.isEnabled &&
      (w.name.toLowerCase().includes(query.toLowerCase()) ||
        w.description.toLowerCase().includes(query.toLowerCase()))
  )

  const handleSelect = async (workflowId: string): Promise<void> => {
    if (!sessionId) {
      onSelectPending?.(workflowId)
      onClose()
      return
    }
    if (activeSession?.workflowId === workflowId) {
      if (
        activeSession.status === 'running' &&
        !(await confirmDialog('This workflow is currently running. Detach it anyway?'))
      ) {
        onClose()
        return
      }
      await detachWorkflowFromSession(sessionId)
    } else {
      await applyWorkflowToSession(sessionId, workflowId)
    }
    onClose()
  }

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0, y: -6, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: -6, scale: 0.97 }}
        transition={{ duration: 0.12 }}
        className={`absolute ${direction === 'up' ? 'bottom-full mb-1' : 'top-full mt-1'} left-0 w-72 bg-surface-raised border border-border-subtle rounded-xl shadow-xl z-50 overflow-hidden`}
      >
        <div className="flex items-center justify-between px-3 py-2 border-b border-border-subtle">
          <span className="text-xs font-semibold text-text-primary">Apply Workflow</span>
          <button
            onClick={onClose}
            className="w-5 h-5 flex items-center justify-center rounded hover:bg-surface-overlay text-text-muted transition-colors"
          >
            <X size={12} />
          </button>
        </div>

        <div className="px-3 py-2 border-b border-border-subtle">
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setFocusedIndex(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setFocusedIndex((i) => Math.min(i + 1, filtered.length - 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setFocusedIndex((i) => Math.max(i - 1, 0))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                const w = filtered[focusedIndex]
                if (w) void handleSelect(w.id)
              } else if (e.key === 'Escape') {
                onClose()
              }
            }}
            placeholder="Search workflows…"
            className="w-full px-2 py-1 text-xs bg-surface-overlay border border-border-subtle rounded-lg focus:outline-none focus:border-accent-blue text-text-primary placeholder:text-text-muted"
          />
        </div>

        {/* None */}
        <button
          onClick={async () => {
            if (!sessionId) {
              onSelectPending?.(null)
              onClose()
              return
            }
            if (
              activeSession?.status === 'running' &&
              !(await confirmDialog('This workflow is currently running. Detach it anyway?'))
            ) {
              onClose()
              return
            }
            detachWorkflowFromSession(sessionId)
            onClose()
          }}
          className={clsx(
            'w-full flex items-center gap-2 px-3 py-2 text-xs transition-colors',
            !activeSession
              ? 'bg-accent-blue/10 text-accent-blue'
              : 'text-text-muted hover:bg-surface-overlay'
          )}
        >
          {!activeSession ? <Check size={12} /> : <div className="w-3" />}
          No workflow
        </button>

        <div className="max-h-60 overflow-y-auto">
          {filtered.map((wf, idx) => {
            const isActive = activeSession?.workflowId === wf.id
            const isFocused = focusedIndex === idx
            return (
              <button
                key={wf.id}
                onClick={() => handleSelect(wf.id)}
                className={clsx(
                  'w-full flex items-center gap-2 px-3 py-2 text-xs transition-colors',
                  isActive
                    ? 'bg-accent-blue/10'
                    : isFocused
                      ? 'bg-surface-overlay'
                      : 'hover:bg-surface-overlay'
                )}
              >
                {isActive ? (
                  <Check size={12} className="text-accent-blue shrink-0" />
                ) : (
                  <div className="w-3 shrink-0" />
                )}
                <div className="flex-1 text-left min-w-0">
                  <div className="font-medium text-text-primary truncate">{wf.name}</div>
                  <div className="text-text-muted truncate">
                    {wf.steps.length} steps{wf.description ? ` · ${wf.description}` : ''}
                  </div>
                </div>
              </button>
            )
          })}
          {filtered.length === 0 && (
            <div className="px-3 py-4 text-center text-xs text-text-muted">No workflows found</div>
          )}
        </div>
      </motion.div>
    </AnimatePresence>
  )
}
