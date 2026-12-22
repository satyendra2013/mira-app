import { useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { Wand2 } from 'lucide-react'

import { SkillList } from './SkillList'
import { SkillEditor } from './SkillEditor'
import { SkillVersionHistory } from './SkillVersionHistory'
import { useSkillStore } from '../../store/skillStore'

export function SkillsStudio({
  onStartChat,
}: {
  onStartChat?: (skillId: string) => void
}): JSX.Element {
  const { selectedSkillId } = useSkillStore()
  const [showVersions, setShowVersions] = useState(false)

  return (
    <div className="flex h-full overflow-hidden">
      {/* Left: skill list */}
      <div className="w-64 shrink-0 border-r border-border-subtle flex flex-col overflow-hidden">
        <SkillList />
      </div>

      {/* Center: editor */}
      <div className="flex-1 flex flex-col overflow-hidden min-w-0">
        <AnimatePresence mode="wait">
          {selectedSkillId ? (
            <motion.div
              key={selectedSkillId}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.15 }}
              className="flex-1 overflow-hidden flex flex-col"
            >
              <SkillEditor
                skillId={selectedSkillId}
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
                <div className="w-16 h-16 rounded-2xl bg-accent-blue/10 flex items-center justify-center mx-auto">
                  <Wand2 size={32} className="text-accent-blue" />
                </div>
                <h3 className="text-sm font-semibold text-text-primary">No skill selected</h3>
                <p className="text-xs text-text-muted leading-relaxed">
                  Skills are reusable AI configurations — they set the model&apos;s behavior, tone,
                  expertise, and constraints for a specific task.
                </p>
                <p className="text-xs text-text-muted">
                  Select a skill from the list, or create a new one.
                </p>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Right: version history (slide-in panel) */}
      <AnimatePresence>
        {showVersions && selectedSkillId && (
          <motion.div
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: 220, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="shrink-0 overflow-hidden"
          >
            <SkillVersionHistory skillId={selectedSkillId} onClose={() => setShowVersions(false)} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
