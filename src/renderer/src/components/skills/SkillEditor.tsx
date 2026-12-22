import { clsx } from 'clsx'
import React, { useState, useEffect, useRef, useCallback } from 'react'
import {
  History,
  Trash2,
  Save,
  ToggleLeft,
  ToggleRight,
  Copy,
  Eye,
  Code2,
  MessageSquare,
  Bold,
  Italic,
  List,
  Code,
  Heading2,
  ShieldCheck,
} from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { confirmDialog } from '../../lib/confirm'

import { useSkillStore } from '../../store/skillStore'
import { useMcpStore } from '../../store/mcpStore'
import {
  SKILL_CATEGORY_META,
  type SkillCategory,
  type SkillModelOverrides,
} from '../../../../shared/skill-types'

interface SkillEditorProps {
  skillId: string
  onShowVersions: () => void
  onStartChat?: (skillId: string) => void
}

const PRESET_COLORS = [
  '#a855f7',
  '#0c90f5',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#8b5cf6',
  '#3b82f6',
  '#14b8a6',
  '#f97316',
  '#ec4899',
  '#6366f1',
  '#84cc16',
]

const SKILL_SCAFFOLD = (category: string) =>
  `You are an expert ${category.toLowerCase()} assistant.\n\n# Role & Expertise\n[Describe the AI's persona and specific expertise here]\n\n# Behavior Guidelines\n- [Guideline 1]\n- [Guideline 2]\n- [Guideline 3]\n\n# Tone & Style\n[Describe the desired tone and communication style]\n\n# Constraints\n- [What topics to avoid or how to handle edge cases]`

// Approximate token count (4 chars ≈ 1 token)
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4)
}

// E2.2: Render {{variable}} patterns as teal pill chips inside ReactMarkdown content
function renderWithVarChips(children: React.ReactNode): React.ReactNode {
  if (typeof children !== 'string') return children
  const parts = children.split(/({{[^}]+}})/)
  return parts.map((part, i) =>
    /^{{[^}]+}}$/.test(part) ? (
      <span
        key={i}
        className="inline-flex items-center px-1.5 py-0 rounded-full bg-accent-green/15 text-accent-green border border-accent-green/25 font-mono text-2xs mx-0.5"
      >
        {part}
      </span>
    ) : (
      part
    )
  )
}

const CATEGORIES: SkillCategory[] = [
  'Research',
  'Coding',
  'Domain Expert',
  'Creative',
  'Deterministic',
  'Custom',
]

const ICONS = [
  '🎭',
  '🧪',
  '🔬',
  '💡',
  '⚡',
  '🎯',
  '🚀',
  '🧠',
  '📊',
  '🔧',
  '✍️',
  '🎨',
  '📝',
  '🔍',
  '💼',
  '🌐',
  '🤖',
  '📈',
  '🎓',
  '🔐',
  '🧬',
  '🏗️',
  '🎸',
  '🌿',
  '🦉',
  '🔭',
  '💎',
  '🧩',
  '🛠️',
  '🌊',
  '🦋',
  '🔮',
  '🧲',
  '🌈',
  '🔑',
  '⚗️',
  '📡',
  '🛸',
  '🦾',
  '🌟',
  '🏆',
  '📚',
  '🎵',
  '🌺',
  '🐉',
  '🦊',
  '🧊',
  '🌙',
  '☀️',
  '🎲',
]

// Emoji name lookup for search
const ICON_NAMES: Record<string, string> = {
  '🎭': 'theatre drama role',
  '🧪': 'test lab science',
  '🔬': 'microscope science research',
  '💡': 'idea light bulb',
  '⚡': 'lightning fast auto',
  '🎯': 'target precision goal',
  '🚀': 'rocket launch fast',
  '🧠': 'brain intelligence smart',
  '📊': 'chart data analytics',
  '🔧': 'wrench tool fix',
  '✍️': 'writing edit author',
  '🎨': 'art creative design',
  '📝': 'notes memo document',
  '🔍': 'search magnify find',
  '💼': 'briefcase business work',
  '🌐': 'globe web network',
  '🤖': 'robot ai bot',
  '📈': 'trend growth increase',
  '🎓': 'graduation education learn',
  '🔐': 'lock security privacy',
  '🧬': 'dna biology genetics',
  '🏗️': 'construction build architecture',
  '🎸': 'guitar music creative',
  '🌿': 'plant nature green',
  '🦉': 'owl wise knowledge',
  '🔭': 'telescope astronomy observe',
  '💎': 'diamond gem value',
  '🧩': 'puzzle piece logic',
  '🛠️': 'tools build repair',
  '🌊': 'wave ocean flow',
  '🦋': 'butterfly transform change',
  '🔮': 'crystal ball predict magic',
  '🧲': 'magnet attract pull',
  '🌈': 'rainbow color spectrum',
  '🔑': 'key access unlock',
  '⚗️': 'flask chemistry experiment',
  '📡': 'satellite signal transmit',
  '🛸': 'ufo space explore',
  '🦾': 'robot arm strength',
  '🌟': 'star shine highlight',
  '🏆': 'trophy win achievement',
  '📚': 'books library knowledge',
  '🎵': 'music note sound',
  '🌺': 'flower nature beauty',
  '🐉': 'dragon power fantasy',
  '🦊': 'fox clever smart',
  '🧊': 'ice cool freeze',
  '🌙': 'moon night dark',
  '☀️': 'sun light day bright',
  '🎲': 'dice game random',
}

export function SkillEditor({
  skillId,
  onShowVersions,
  onStartChat,
}: SkillEditorProps): JSX.Element {
  const { skills, updateSkill, deleteSkill, duplicateSkill } = useSkillStore()
  const { servers: mcpServers } = useMcpStore()
  const skill = skills.find((s) => s.id === skillId)

  const [name, setName] = useState(skill?.name ?? '')
  const [description, setDescription] = useState(skill?.description ?? '')
  const [category, setCategory] = useState<SkillCategory>(skill?.category ?? 'Custom')
  const [icon, setIcon] = useState(skill?.icon ?? '🎭')
  const [instructions, setInstructions] = useState(skill?.instructions ?? '')
  const [overrides, setOverrides] = useState<SkillModelOverrides>(
    skill?.modelOverrides ?? {
      temperatureEnabled: false,
      maxIterationsEnabled: false,
      maxTokensEnabled: false,
    }
  )
  const [mcpAllowlist, setMcpAllowlist] = useState<string[]>(skill?.mcpAllowlist ?? [])
  const [isDirty, setIsDirty] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [showIconPicker, setShowIconPicker] = useState(false)
  const [showColorPicker, setShowColorPicker] = useState(false)
  const [iconSearch, setIconSearch] = useState('')
  const [color, setColor] = useState(skill?.color ?? '#a855f7')
  const [previewMode, setPreviewMode] = useState(() => !!skill?.instructions?.trim())
  const [hasScaffolded, setHasScaffolded] = useState(false)
  const previewSkillIdRef = useRef<string | null>(skill ? skillId : null)
  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const instructionsRef = useRef<HTMLTextAreaElement>(null)

  // E1.7: Auto-resize textarea
  useEffect(() => {
    const ta = instructionsRef.current
    if (!ta || previewMode) return
    ta.style.height = 'auto'
    ta.style.height = `${Math.min(ta.scrollHeight, 320)}px`
  }, [instructions, previewMode])

  const markDirty = (): void => setIsDirty(true)

  // Toolbar helper: wrap selected text
  const wrapSelection = useCallback(
    (prefix: string, suffix = prefix): void => {
      const ta = instructionsRef.current
      if (!ta) return
      const start = ta.selectionStart
      const end = ta.selectionEnd
      const selected = instructions.slice(start, end)
      const newText =
        instructions.slice(0, start) + prefix + selected + suffix + instructions.slice(end)
      setInstructions(newText)
      markDirty()
      requestAnimationFrame(() => {
        ta.focus()
        ta.setSelectionRange(start + prefix.length, end + prefix.length)
      })
    },
    [instructions]
  ) // eslint-disable-line react-hooks/exhaustive-deps

  const insertAtCursor = useCallback(
    (text: string): void => {
      const ta = instructionsRef.current
      if (!ta) return
      const start = ta.selectionStart
      const newText = instructions.slice(0, start) + text + instructions.slice(start)
      setInstructions(newText)
      markDirty()
      requestAnimationFrame(() => {
        ta.focus()
        ta.setSelectionRange(start + text.length, start + text.length)
      })
    },
    [instructions]
  ) // eslint-disable-line react-hooks/exhaustive-deps

  // Sync when skill changes from outside
  useEffect(() => {
    if (!skill) return
    setName(skill.name)
    setDescription(skill.description)
    setCategory(skill.category)
    setIcon(skill.icon)
    setColor(skill.color ?? '#a855f7')
    setInstructions(skill.instructions)
    setOverrides(skill.modelOverrides)
    setMcpAllowlist(skill.mcpAllowlist ?? [])
    setIsDirty(false)
    setHasScaffolded(false)
    // Only reset the view when switching skills; auto-save also bumps updatedAt.
    if (previewSkillIdRef.current !== skillId) {
      previewSkillIdRef.current = skillId
      setPreviewMode(!!skill.instructions?.trim())
    }
  }, [skillId, skill?.updatedAt]) // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * forceVersion = true  → explicit Save button click → always creates a version snapshot
   * forceVersion = false → auto-save (every 2 s of inactivity) → only creates a version
   *                        if ≥ 30 min has elapsed since the last one (prevents version flood)
   */
  const handleSave = async (forceVersion = false): Promise<void> => {
    if (!isDirty) return
    setIsSaving(true)
    await updateSkill(
      skillId,
      {
        name,
        description,
        category,
        icon,
        color,
        instructions,
        modelOverrides: overrides,
        mcpAllowlist,
      },
      { forceVersion }
    )
    setIsDirty(false)
    setIsSaving(false)
  }

  // Auto-save after 2 seconds of inactivity — does NOT force a version snapshot
  useEffect(() => {
    if (!isDirty) return
    if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current)
    saveTimeoutRef.current = setTimeout(() => handleSave(false), 2000)
    return () => {
      if (saveTimeoutRef.current) clearTimeout(saveTimeoutRef.current)
    }
  }, [isDirty, name, description, category, icon, color, instructions, overrides, mcpAllowlist]) // eslint-disable-line react-hooks/exhaustive-deps

  const handleDelete = async (): Promise<void> => {
    if (!(await confirmDialog(`Delete "${skill?.name}"?`, 'This cannot be undone.'))) return
    await deleteSkill(skillId)
  }

  const setOverride = (key: keyof SkillModelOverrides, value: unknown): void => {
    setOverrides((prev) => ({ ...prev, [key]: value }))
    markDirty()
  }

  if (!skill)
    return (
      <div className="flex-1 flex items-center justify-center text-text-muted text-sm">
        Skill not found
      </div>
    )

  const meta = SKILL_CATEGORY_META[category]

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Toolbar */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-border-subtle bg-surface-raised shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-sm shrink-0">{icon}</span>
          <span className="text-sm font-medium text-text-primary truncate max-w-[200px]">
            {name || 'Untitled skill'}
          </span>
          <span
            className="text-2xs font-medium px-2 py-0.5 rounded-full shrink-0"
            style={{ backgroundColor: `${meta?.color}20`, color: meta?.color }}
          >
            {category}
          </span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <span
            className={clsx(
              'text-xs mr-1 transition-all',
              isSaving
                ? 'text-accent-orange'
                : isDirty
                  ? 'text-text-muted'
                  : 'text-accent-green opacity-60'
            )}
          >
            {isSaving ? 'Saving…' : isDirty ? 'Unsaved' : '✓ Saved'}
          </span>
          {/* Start Chat CTA */}
          {onStartChat && (
            <button
              onClick={() => onStartChat(skillId)}
              title="Open a new chat with this skill active"
              className="flex items-center gap-1 text-2xs px-2 py-1 rounded-lg text-text-muted hover:text-accent-green hover:bg-accent-green/10 border border-transparent hover:border-accent-green/20 transition-all shrink-0"
            >
              <MessageSquare size={11} />
              Chat
            </button>
          )}
          {/* Duplicate */}
          <button
            title="Duplicate skill"
            onClick={async () => {
              await duplicateSkill(skillId)
            }}
            className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-text-secondary hover:bg-surface-overlay transition-colors"
          >
            <Copy size={13} />
          </button>
          <button
            title="Version history"
            onClick={onShowVersions}
            className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-text-secondary hover:bg-surface-overlay transition-colors"
          >
            <History size={14} />
          </button>
          <button
            onClick={() => handleSave(true)}
            disabled={!isDirty}
            className={clsx(
              'flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium transition-all',
              isDirty
                ? 'bg-accent-blue text-white hover:bg-accent-hover shadow-sm shadow-accent-blue/20'
                : 'bg-surface-overlay text-text-muted cursor-default'
            )}
          >
            <Save size={12} />
            Save
          </button>
          {!skill.isBuiltin && (
            <button
              title="Delete skill"
              onClick={handleDelete}
              className="w-7 h-7 flex items-center justify-center rounded-lg text-text-muted hover:text-accent-red hover:bg-surface-overlay transition-colors"
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Scrollable form body */}
      <div className="flex-1 overflow-y-auto bg-surface-base">
        {/* Built-in info banner */}
        {skill.isBuiltin && (
          <div className="flex items-center justify-between px-4 py-2 bg-surface-overlay border-b border-border-subtle text-xs text-text-muted">
            <span className="flex items-center gap-1.5">
              <ShieldCheck size={12} className="shrink-0 text-accent-blue" /> Built-in skill —
              editable but cannot be deleted. Use version history to restore.
            </span>
            <button
              onClick={async () => {
                await duplicateSkill(skillId)
              }}
              className="flex items-center gap-1 px-2 py-0.5 rounded-lg text-accent-blue  hover:bg-accent-blue/10 transition-colors font-medium"
            >
              <Copy size={11} /> Duplicate
            </button>
          </div>
        )}
        {/* Hero: icon + identity */}
        <div className="px-6 pt-6 pb-5 border-b border-border-subtle">
          <div className="flex items-start gap-4">
            {/* Icon + Color picker */}
            <div className="relative shrink-0">
              <button
                onClick={() => {
                  setShowIconPicker(!showIconPicker)
                  setShowColorPicker(false)
                }}
                className="w-14 h-14 rounded-xl flex items-center justify-center text-3xl hover:opacity-80 transition-opacity border border-border-subtle"
                style={{ backgroundColor: `${color}18` }}
                title="Change icon"
              >
                {icon}
              </button>
              {/* Color dot */}
              <button
                onClick={() => {
                  setShowColorPicker(!showColorPicker)
                  setShowIconPicker(false)
                }}
                title="Change color"
                className="absolute -bottom-1 -right-1 w-4 h-4 rounded-full border-2 border-surface-base hover:scale-110 transition-transform"
                style={{ backgroundColor: color }}
              />
              {showIconPicker && (
                <div className="absolute top-full left-0 mt-1 z-20 bg-surface-raised border border-border-subtle rounded-xl shadow-xl p-2 w-60">
                  {/* 2.9: Searchable emoji */}
                  <input
                    autoFocus
                    value={iconSearch}
                    onChange={(e) => setIconSearch(e.target.value)}
                    placeholder="Search emoji…"
                    className="w-full px-2 py-1 mb-1.5 text-xs bg-surface-overlay border border-border-subtle rounded-lg focus:outline-none focus:border-accent-blue text-text-primary placeholder:text-text-muted"
                  />
                  <div className="grid grid-cols-6 gap-1 max-h-40 overflow-y-auto">
                    {ICONS.filter(
                      (ic) =>
                        !iconSearch.trim() ||
                        ic === iconSearch ||
                        (ICON_NAMES[ic] ?? '').toLowerCase().includes(iconSearch.toLowerCase())
                    ).map((ic) => (
                      <button
                        key={ic}
                        onClick={() => {
                          setIcon(ic)
                          setShowIconPicker(false)
                          setIconSearch('')
                          markDirty()
                        }}
                        className={clsx(
                          'w-8 h-8 flex items-center justify-center rounded-lg text-lg hover:bg-surface-overlay transition-colors',
                          icon === ic && 'bg-accent-blue/10 ring-1 ring-accent-blue/40'
                        )}
                      >
                        {ic}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              {showColorPicker && (
                <div className="absolute top-full left-0 mt-1 z-20 bg-surface-raised border border-border-subtle rounded-xl shadow-xl p-2 grid grid-cols-6 gap-1 w-44">
                  {PRESET_COLORS.map((c) => (
                    <button
                      key={c}
                      onClick={() => {
                        setColor(c)
                        setShowColorPicker(false)
                        markDirty()
                      }}
                      className="w-6 h-6 rounded-full border-2 hover:scale-110 transition-transform"
                      style={{
                        backgroundColor: c,
                        borderColor: c === color ? 'white' : 'transparent',
                      }}
                    />
                  ))}
                </div>
              )}
            </div>

            {/* Name + category */}
            <div className="flex-1 min-w-0 space-y-2.5">
              <input
                value={name}
                onChange={(e) => {
                  setName(e.target.value)
                  markDirty()
                }}
                placeholder="Skill name"
                className="w-full text-lg font-semibold bg-transparent text-text-primary focus:outline-none border-b border-transparent focus:border-border-default pb-0.5 transition-colors placeholder:text-text-muted"
              />
              <div className="flex items-center gap-2 flex-wrap">
                <select
                  value={category}
                  onChange={(e) => {
                    setCategory(e.target.value as SkillCategory)
                    markDirty()
                  }}
                  className="text-xs bg-surface-overlay border border-border-subtle rounded-lg px-2 py-1 focus:outline-none focus:ring-1 focus:ring-accent-blue text-text-secondary"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <span className="text-xs text-text-muted">v{skill.currentVersion}</span>
                {skill.isBuiltin && (
                  <span className="text-2xs px-1.5 py-0.5 rounded-full bg-surface-overlay text-text-muted border border-border-subtle">
                    BUILT-IN
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="px-6 py-5 space-y-6">
          {/* Description */}
          <div>
            <label
              htmlFor={`skill-desc-${skillId}`}
              className="block text-xs font-semibold text-text-secondary uppercase tracking-wider mb-1.5"
            >
              Description
            </label>
            <input
              id={`skill-desc-${skillId}`}
              value={description}
              onChange={(e) => {
                setDescription(e.target.value)
                markDirty()
              }}
              placeholder="What does this skill do and when should it be used?"
              className="w-full px-3 py-2 text-sm bg-surface-sunken border border-border-subtle rounded-lg focus:outline-none focus:ring-1 focus:ring-accent-blue text-text-primary placeholder:text-text-muted"
            />
          </div>

          {/* Instructions */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <div>
                <label
                  htmlFor={`skill-instructions-${skillId}`}
                  className="text-xs font-semibold text-text-secondary uppercase tracking-wider"
                >
                  Instructions
                </label>
                <p className="text-xs text-text-muted mt-0.5">
                  Injected as system prompt when this skill is active
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-2xs text-text-muted tabular-nums">
                  {instructions.length} chars · ~{estimateTokens(instructions)} tokens
                </span>
                {/* Write / Preview toggle (E2.1) */}
                <div className="flex items-center gap-0.5 bg-surface-overlay rounded-lg p-0.5">
                  <button
                    onClick={() => setPreviewMode(false)}
                    className={clsx(
                      'flex items-center gap-1 text-2xs px-2 py-0.5 rounded-md transition-colors',
                      !previewMode
                        ? 'bg-surface-raised text-text-primary shadow-sm'
                        : 'text-text-muted hover:text-text-secondary'
                    )}
                  >
                    <Code2 size={9} /> Write
                  </button>
                  <button
                    onClick={() => setPreviewMode(true)}
                    className={clsx(
                      'flex items-center gap-1 text-2xs px-2 py-0.5 rounded-md transition-colors',
                      previewMode
                        ? 'bg-surface-raised text-text-primary shadow-sm'
                        : 'text-text-muted hover:text-text-secondary'
                    )}
                  >
                    <Eye size={9} /> Preview
                  </button>
                </div>
              </div>
            </div>
            {previewMode ? (
              <div className="min-h-[200px] px-3 py-2.5 text-sm bg-surface-sunken border border-border-subtle rounded-lg text-text-primary prose prose-sm dark:prose-invert max-w-none leading-relaxed overflow-auto">
                {instructions ? (
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={{
                      // E2.2: Render {{variable}} as teal pill chips
                      p: ({ children }) => <p>{renderWithVarChips(children)}</p>,
                      li: ({ children }) => <li>{renderWithVarChips(children)}</li>,
                    }}
                  >
                    {instructions}
                  </ReactMarkdown>
                ) : (
                  <span className="text-text-muted italic">Nothing to preview</span>
                )}
              </div>
            ) : (
              <>
                {/* E3.1: Markdown toolbar */}
                <div className="flex items-center gap-0.5 mb-1 px-1">
                  {/* eslint-disable-next-line react-hooks/refs */}
                  {[
                    { icon: Bold, label: 'Bold', action: () => wrapSelection('**') },
                    { icon: Italic, label: 'Italic', action: () => wrapSelection('_') },
                    { icon: Heading2, label: 'Heading', action: () => insertAtCursor('\n## ') },
                    { icon: List, label: 'List', action: () => insertAtCursor('\n- ') },
                    { icon: Code, label: 'Code', action: () => wrapSelection('`') },
                  ].map(({ icon: Icon, label, action }) => (
                    <button
                      key={label}
                      title={label}
                      onMouseDown={(e) => {
                        e.preventDefault()
                        action()
                      }}
                      className="w-6 h-6 flex items-center justify-center rounded text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors"
                    >
                      <Icon size={11} />
                    </button>
                  ))}
                </div>
                <textarea
                  id={`skill-instructions-${skillId}`}
                  ref={instructionsRef}
                  value={instructions}
                  onChange={(e) => {
                    setInstructions(e.target.value)
                    markDirty()
                  }}
                  onFocus={() => {
                    // scaffold on first focus if empty
                    if (!instructions && !hasScaffolded) {
                      setInstructions(SKILL_SCAFFOLD(category))
                      setHasScaffolded(true)
                      markDirty()
                    }
                  }}
                  placeholder={`You are an expert ${category.toLowerCase()} assistant.\n\n• Be specific about the AI's persona and expertise\n• Define tone and communication style\n• Set boundaries on what topics to focus on`}
                  style={{
                    resize: 'none',
                    overflowY: 'auto',
                    minHeight: '160px',
                    maxHeight: '320px',
                  }}
                  className="w-full px-3 py-2.5 text-sm border border-border-subtle rounded-lg focus:outline-none focus:ring-1 focus:ring-accent-blue text-text-primary placeholder:text-text-muted font-mono leading-relaxed bg-surface-sunken"
                />
                {/* E3.3: Token budget bar */}
                {(() => {
                  const tokenCount = estimateTokens(instructions)
                  const limit = 4096
                  const pct = Math.min((tokenCount / limit) * 100, 100)
                  const barColor =
                    pct > 85 ? 'bg-accent-red' : pct > 60 ? 'bg-accent-orange' : 'bg-accent-green'
                  return (
                    <div className="mt-1.5">
                      <div className="w-full h-1 rounded-full bg-surface-overlay overflow-hidden">
                        <div
                          className={clsx('h-full rounded-full transition-all', barColor)}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <p
                        className={clsx(
                          'text-2xs mt-0.5 tabular-nums',
                          pct > 85
                            ? 'text-accent-red'
                            : pct > 60
                              ? 'text-accent-orange'
                              : 'text-text-muted'
                        )}
                      >
                        {tokenCount.toLocaleString()} / {limit.toLocaleString()} tokens (
                        {pct.toFixed(0)}%)
                      </p>
                    </div>
                  )
                })()}
              </>
            )}
          </div>

          {/* MCP Allowlist (3.12) */}
          {mcpServers.length > 0 && (
            <div>
              <div className="mb-2">
                <p className="text-xs font-semibold text-text-secondary uppercase tracking-wider">
                  MCP Allowlist
                </p>
                <p className="text-xs text-text-muted mt-0.5">
                  Restrict which MCP servers are active when this skill is applied. Leave empty to
                  allow all.
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {mcpServers
                  .filter((s) => s.isEnabled)
                  .map((server) => {
                    const isAllowed = mcpAllowlist.includes(server.id)
                    return (
                      <button
                        key={server.id}
                        onClick={() => {
                          setMcpAllowlist((prev) =>
                            isAllowed ? prev.filter((id) => id !== server.id) : [...prev, server.id]
                          )
                          markDirty()
                        }}
                        className={clsx(
                          'flex items-center gap-1 text-2xs px-2 py-0.5 rounded-full border transition-all',
                          isAllowed
                            ? 'bg-accent-blue/15 border-accent-blue/30 text-accent-blue'
                            : 'bg-surface-overlay border-border-subtle text-text-muted hover:text-text-secondary'
                        )}
                      >
                        {isAllowed && <span className="text-accent-blue">✓</span>}
                        {server.name}
                      </button>
                    )
                  })}
              </div>
              {mcpAllowlist.length > 0 && (
                <button
                  onClick={() => {
                    setMcpAllowlist([])
                    markDirty()
                  }}
                  className="mt-1.5 text-2xs text-text-muted hover:text-text-secondary"
                >
                  Clear allowlist (allow all)
                </button>
              )}
            </div>
          )}

          {/* Model Overrides */}
          <div>
            <div className="mb-3">
              <p className="text-xs font-semibold text-text-secondary uppercase tracking-wider">
                Model Overrides
              </p>
              <p className="text-xs text-text-muted mt-0.5">
                Override default model parameters when this skill is active. Toggle to enable.
              </p>
            </div>
            <div className="bg-surface-raised border border-border-subtle rounded-xl overflow-hidden divide-y divide-border-subtle">
              {/* Temperature */}
              <div className="flex items-center gap-3 px-4 py-3">
                <button
                  onClick={() => setOverride('temperatureEnabled', !overrides.temperatureEnabled)}
                  className={clsx(
                    'shrink-0 transition-colors',
                    overrides.temperatureEnabled
                      ? 'text-accent-blue'
                      : 'text-text-muted hover:text-text-secondary'
                  )}
                >
                  {overrides.temperatureEnabled ? (
                    <ToggleRight size={22} />
                  ) : (
                    <ToggleLeft size={22} />
                  )}
                </button>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor={`temp-${skillId}`}
                      className="text-xs font-medium text-text-primary"
                    >
                      Temperature
                    </label>
                    <span className="text-xs text-text-muted tabular-nums">
                      {(overrides.temperature ?? 0.7).toFixed(2)}
                    </span>
                  </div>
                  <input
                    id={`temp-${skillId}`}
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={overrides.temperature ?? 0.7}
                    disabled={!overrides.temperatureEnabled}
                    onChange={(e) => setOverride('temperature', Number.parseFloat(e.target.value))}
                    className="w-full h-1.5 rounded-full appearance-none cursor-pointer disabled:opacity-30 transition-opacity [&::-webkit-slider-thumb]:w-[14px] [&::-webkit-slider-thumb]:h-[14px] [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-accent-blue [&::-webkit-slider-thumb]:shadow [&::-moz-range-thumb]:w-[14px] [&::-moz-range-thumb]:h-[14px] [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-accent-blue [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:cursor-pointer"
                    style={{
                      background: `linear-gradient(to right, var(--accent-blue) 0%, var(--accent-blue) ${(((overrides.temperature ?? 0.7) - 0) / (1 - 0)) * 100}%, var(--border-default) ${(((overrides.temperature ?? 0.7) - 0) / (1 - 0)) * 100}%, var(--border-default) 100%)`,
                    }}
                  />
                  <p className="text-2xs text-text-muted mt-0.5">
                    Higher = more creative · Lower = more precise
                  </p>
                </div>
              </div>

              {/* Max iterations */}
              <div className="flex items-center gap-3 px-4 py-3">
                <button
                  onClick={() =>
                    setOverride('maxIterationsEnabled', !overrides.maxIterationsEnabled)
                  }
                  className={clsx(
                    'shrink-0 transition-colors',
                    overrides.maxIterationsEnabled
                      ? 'text-accent-blue'
                      : 'text-text-muted hover:text-text-secondary'
                  )}
                >
                  {overrides.maxIterationsEnabled ? (
                    <ToggleRight size={22} />
                  ) : (
                    <ToggleLeft size={22} />
                  )}
                </button>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor={`iter-${skillId}`}
                      className="text-xs font-medium text-text-primary"
                    >
                      Max Iterations
                    </label>
                    <span className="text-xs text-text-muted tabular-nums">
                      {overrides.maxIterations ?? 10}
                    </span>
                  </div>
                  <input
                    id={`iter-${skillId}`}
                    type="range"
                    min={1}
                    max={30}
                    step={1}
                    value={overrides.maxIterations ?? 10}
                    disabled={!overrides.maxIterationsEnabled}
                    onChange={(e) => setOverride('maxIterations', Number.parseInt(e.target.value))}
                    className="w-full h-1.5 rounded-full appearance-none cursor-pointer disabled:opacity-30 transition-opacity [&::-webkit-slider-thumb]:w-[14px] [&::-webkit-slider-thumb]:h-[14px] [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-accent-blue [&::-webkit-slider-thumb]:shadow [&::-moz-range-thumb]:w-[14px] [&::-moz-range-thumb]:h-[14px] [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-accent-blue [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:cursor-pointer"
                    style={{
                      background: `linear-gradient(to right, var(--accent-blue) 0%, var(--accent-blue) ${(((overrides.maxIterations ?? 10) - 1) / (30 - 1)) * 100}%, var(--border-default) ${(((overrides.maxIterations ?? 10) - 1) / (30 - 1)) * 100}%, var(--border-default) 100%)`,
                    }}
                  />
                  <p className="text-2xs text-text-muted mt-0.5">
                    How many reasoning loops the model can perform
                  </p>
                </div>
              </div>

              {/* Max tokens */}
              <div className="flex items-center gap-3 px-4 py-3">
                <button
                  onClick={() => setOverride('maxTokensEnabled', !overrides.maxTokensEnabled)}
                  className={clsx(
                    'shrink-0 transition-colors',
                    overrides.maxTokensEnabled
                      ? 'text-accent-blue'
                      : 'text-text-muted hover:text-text-secondary'
                  )}
                >
                  {overrides.maxTokensEnabled ? (
                    <ToggleRight size={22} />
                  ) : (
                    <ToggleLeft size={22} />
                  )}
                </button>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between mb-1">
                    <label
                      htmlFor={`tokens-${skillId}`}
                      className="text-xs font-medium text-text-primary"
                    >
                      Max Output Tokens
                    </label>
                    <span className="text-xs text-text-muted tabular-nums">
                      {(overrides.maxTokens ?? 4096).toLocaleString()}
                    </span>
                  </div>
                  <input
                    id={`tokens-${skillId}`}
                    type="range"
                    min={256}
                    max={32768}
                    step={256}
                    value={overrides.maxTokens ?? 4096}
                    disabled={!overrides.maxTokensEnabled}
                    onChange={(e) => setOverride('maxTokens', Number.parseInt(e.target.value))}
                    className="w-full h-1.5 rounded-full appearance-none cursor-pointer disabled:opacity-30 transition-opacity [&::-webkit-slider-thumb]:w-[14px] [&::-webkit-slider-thumb]:h-[14px] [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:bg-white [&::-webkit-slider-thumb]:cursor-pointer [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-accent-blue [&::-webkit-slider-thumb]:shadow [&::-moz-range-thumb]:w-[14px] [&::-moz-range-thumb]:h-[14px] [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-accent-blue [&::-moz-range-thumb]:bg-white [&::-moz-range-thumb]:cursor-pointer"
                    style={{
                      background: `linear-gradient(to right, var(--accent-blue) 0%, var(--accent-blue) ${(((overrides.maxTokens ?? 4096) - 256) / (32768 - 256)) * 100}%, var(--border-default) ${(((overrides.maxTokens ?? 4096) - 256) / (32768 - 256)) * 100}%, var(--border-default) 100%)`,
                    }}
                  />
                  <p className="text-2xs text-text-muted mt-0.5">Maximum length of each response</p>
                </div>
              </div>
            </div>
          </div>

          {/* Metadata footer */}
          <div className="flex items-center justify-between pt-2 border-t border-border-subtle text-xs text-text-muted">
            <span>Version {skill.currentVersion}</span>
            <span>
              Created {new Date(skill.createdAt).toLocaleDateString()} · Updated{' '}
              {new Date(skill.updatedAt).toLocaleDateString()}
            </span>
          </div>
        </div>
      </div>
    </div>
  )
}
