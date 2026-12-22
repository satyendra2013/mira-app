import { useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { GitBranch } from 'lucide-react'

import { WorkflowList } from './WorkflowList'
import { WorkflowEditor } from './WorkflowEditor'
import { WorkflowVersionHistory } from './WorkflowVersionHistory'
import { useWorkflowStore } from '../../store/workflowStore'

export function WorkflowBuilder({
  onStartChat,
}: {
  onStartChat?: (workflowId: string) => void
}): JSX.Element {
  const { selectedWorkflowId } = useWorkflowStore()
  const [showVersions, setShowVersions] = useState(false)

  return (
    <div className="flex h-full overflow-hidden">
      {/* Left: workflow list */}
      <div className="w-64 shrink-0 border-r border-border-subtle flex flex-col overflow-hidden">
        <WorkflowList />
      </div>

      {/* Center: editor */}
      <div className="flex-1 flex flex-col overflow-hidden min-w-0">
        <AnimatePresence mode="wait">
          {selectedWorkflowId ? (
            <motion.div
              key={selectedWorkflowId}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="flex-1 overflow-hidden flex flex-col"
            >
              <WorkflowEditor
                workflowId={selectedWorkflowId}
                onShowVersions={() => setShowVersions((v) => !v)}
                onStartChat={onStartChat}
              />
            </motion.div>
          ) : (
            <motion.div
              key="empty"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="flex-1 flex items-center justify-center"
            >
              <div className="text-center space-y-3 max-w-xs px-6">
                <div className="w-16 h-16 rounded-2xl bg-accent-green/10 flex items-center justify-center mx-auto">
                  <GitBranch size={32} className="text-accent-green" />
                </div>
                <h3 className="text-sm font-semibold text-text-primary">No workflow selected</h3>
                <p className="text-xs text-text-muted leading-relaxed">
                  Workflows chain multiple AI steps into a pipeline — each step builds on the
                  previous one&apos;s output.
                </p>
                <p className="text-xs text-text-muted">
                  Select a workflow from the list, or create a new one.
                </p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Right: version history panel */}
      <AnimatePresence>
        {showVersions && selectedWorkflowId && (
          <motion.div
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: 220, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="shrink-0 overflow-hidden"
          >
            <WorkflowVersionHistory
              workflowId={selectedWorkflowId}
              onClose={() => setShowVersions(false)}
            />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
