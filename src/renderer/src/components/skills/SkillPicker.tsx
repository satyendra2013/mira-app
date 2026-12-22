import { clsx } from 'clsx'
import { useState } from 'react'
import { X, Check } from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'

import { useSkillStore } from '../../store/skillStore'
import { SKILL_CATEGORY_META } from '../../../../shared/skill-types'

interface SkillPickerProps {
  sessionId: string | null
  pendingSkillId?: string | null
  onClose: () => void
  onSelectPending?: (skillId: string | null) => void
  direction?: 'down' | 'up'
}

export function SkillPicker({
  sessionId,
  pendingSkillId,
  onClose,
  onSelectPending,
  direction = 'down',
}: SkillPickerProps): JSX.Element {
  const { skills, sessionSkills, applySkillToSession, detachSkillFromSession } = useSkillStore()
  // When a real session exists use the session store; otherwise fall back to the pending prop
  const activeSkill = sessionId ? (sessionSkills[sessionId] ?? null) : null
  const activeSkillId = activeSkill?.id ?? pendingSkillId ?? null
  const [query, setQuery] = useState('')
  const [focusedIndex, setFocusedIndex] = useState(0)

  const filtered = skills.filter(
    (s) =>
      s.isEnabled &&
      (s.name.toLowerCase().includes(query.toLowerCase()) ||
        s.category.toLowerCase().includes(query.toLowerCase()))
  )

  const handleSelect = async (skillId: string): Promise<void> => {
    if (sessionId) {
      // Normal path: session exists — persist to DB
      if (activeSkillId === skillId) {
        await detachSkillFromSession(sessionId)
        onSelectPending?.(null)
      } else {
        await applySkillToSession(sessionId, skillId)
        onSelectPending?.(null)
      }
    } else {
      // Pre-session path: store as pending
      onSelectPending?.(activeSkillId === skillId ? null : skillId)
    }
    onClose()
  }

  const handleDetach = (): void => {
    if (sessionId) {
      detachSkillFromSession(sessionId)
    }
    onSelectPending?.(null)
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
        {/* Header */}
        <div className="flex items-center justify-between px-3 py-2 border-b border-border-subtle">
          <span className="text-xs font-semibold text-text-primary">Apply Skill</span>
          <button
            onClick={onClose}
            className="w-5 h-5 flex items-center justify-center rounded hover:bg-surface-overlay text-text-muted transition-colors"
          >
            <X size={12} />
          </button>
        </div>

        {/* Search */}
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
                const s = filtered[focusedIndex]
                if (s) void handleSelect(s.id)
              } else if (e.key === 'Escape') {
                onClose()
              }
            }}
            placeholder="Search skills…"
            className="w-full px-2 py-1 text-xs bg-surface-overlay border border-border-subtle rounded-lg focus:outline-none focus:border-accent-blue text-text-primary placeholder:text-text-muted"
          />
        </div>

        {/* None option */}
        <button
          onClick={handleDetach}
          className={clsx(
            'w-full flex items-center gap-2 px-3 py-2 text-xs transition-colors',
            !activeSkillId
              ? 'bg-accent-blue/10 text-accent-blue'
              : 'text-text-muted hover:bg-surface-overlay'
          )}
        >
          {!activeSkillId ? <Check size={12} /> : <div className="w-3" />}
          <span>No skill</span>
        </button>

        {/* Skill list */}
        <div className="max-h-60 overflow-y-auto">
          {filtered.map((skill, idx) => {
            const meta = SKILL_CATEGORY_META[skill.category]
            const isActive = activeSkillId === skill.id
            const isFocused = focusedIndex === idx
            return (
              <button
                key={skill.id}
                onClick={() => handleSelect(skill.id)}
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
                <span className="text-lg shrink-0">{skill.icon}</span>
                <div className="flex-1 text-left min-w-0">
                  <div className="font-medium text-text-primary truncate">{skill.name}</div>
                  <div className={`text-2xs mt-0.5 ${meta?.textClass ?? ''}`}>{skill.category}</div>
                </div>
              </button>
            )
          })}
          {filtered.length === 0 && (
            <div className="px-3 py-4 text-center text-xs text-text-muted">No skills found</div>
          )}
        </div>
      </motion.div>
    </AnimatePresence>
  )
}
