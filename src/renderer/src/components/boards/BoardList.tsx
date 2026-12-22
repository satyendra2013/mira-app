import { useState, useEffect, useRef } from 'react'
import { clsx } from 'clsx'
import { Plus, Search, Copy, Trash2, Download, Upload, BarChart3 } from 'lucide-react'
import { motion, AnimatePresence } from 'framer-motion'

import { useBoardStore } from '../../store/boardStore'
import type { Board } from '../../../../shared/board-types'

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime()
  const min = Math.floor(ms / 60000)
  if (min < 1) return 'just now'
  if (min < 60) return `${min}m ago`
  const hr = Math.floor(min / 60)
  if (hr < 24) return `${hr}h ago`
  const day = Math.floor(hr / 24)
  return `${day}d ago`
}

export function BoardList({
  onBoardCreated,
  onBoardSelected,
}: Readonly<{
  onBoardCreated?: (boardId: string) => void
  onBoardSelected?: (boardId: string) => void
}>): JSX.Element {
  const {
    boards,
    selectedBoardId,
    selectBoard,
    createBoard,
    deleteBoard,
    duplicateBoard,
    loadBoards,
  } = useBoardStore()
  const [query, setQuery] = useState('')
  const [isCreating, setIsCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [isCreatingLoading, setIsCreatingLoading] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)
  const importInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    loadBoards()
  }, [loadBoards])

  const filtered = boards.filter((b) => {
    if (!query) return true
    return (
      b.name.toLowerCase().includes(query.toLowerCase()) ||
      b.description.toLowerCase().includes(query.toLowerCase()) ||
      b.tags.some((t) => t.toLowerCase().includes(query.toLowerCase()))
    )
  })

  const handleCreate = async (): Promise<void> => {
    if (!newName.trim() || isCreatingLoading) return
    setIsCreatingLoading(true)
    const board = await createBoard({
      name: newName.trim(),
      spec: { panels: [] },
      layout: [],
    })
    if (board) {
      selectBoard(board.id)
      onBoardCreated?.(board.id)
    }
    setNewName('')
    setIsCreating(false)
    setIsCreatingLoading(false)
  }

  const handleExport = async (boardId: string): Promise<void> => {
    const json = await useBoardStore.getState().exportBoard(boardId)
    if (!json) return
    const board = boards.find((b) => b.id === boardId)
    const blob = new Blob([json], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `board-${board?.name?.replaceAll(/\s+/g, '_') ?? boardId}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setImportError(null)
    const board = await useBoardStore.getState().importBoard(await file.text())
    if (board) {
      selectBoard(board.id)
      onBoardSelected?.(board.id)
    } else {
      setImportError('Import failed — not a valid MIRA board file')
    }
  }

  return (
    <div className="flex flex-col h-full bg-surface-raised">
      {/* Header */}
      <div className="px-3 pt-3 pb-2 space-y-2 border-b border-border-subtle">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-semibold text-text-muted uppercase tracking-wider">Boards</h2>
          <div className="flex items-center gap-1">
            <button
              title="Import board (.json)"
              onClick={() => importInputRef.current?.click()}
              className="p-1 rounded hover:bg-surface-overlay text-text-muted hover:text-text-primary transition-colors"
            >
              <Upload size={14} />
            </button>
            <input
              ref={importInputRef}
              type="file"
              accept=".json"
              onChange={handleImport}
              className="hidden"
            />
            <button
              title="New board"
              onClick={() => setIsCreating(true)}
              className="p-1 rounded hover:bg-surface-overlay text-text-muted hover:text-text-primary transition-colors"
            >
              <Plus size={14} />
            </button>
          </div>
        </div>

        {/* Search */}
        <div className="relative">
          <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-muted" />
          <input
            type="text"
            placeholder="Search boards..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full text-xs bg-surface-overlay border border-border-subtle rounded px-2 py-1 pl-6 text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue"
          />
        </div>
        {importError && <p className="text-2xs text-accent-red">{importError}</p>}
      </div>

      {/* Create row */}
      <AnimatePresence>
        {isCreating && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="overflow-hidden px-3 border-b border-border-subtle"
          >
            <div className="py-2 space-y-1.5">
              <input
                autoFocus
                type="text"
                placeholder="Board name..."
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleCreate()
                  if (e.key === 'Escape') {
                    setIsCreating(false)
                    setNewName('')
                  }
                }}
                className="w-full text-xs bg-surface-overlay border border-border-subtle rounded px-2 py-1.5 text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue"
              />
              <div className="flex items-center gap-1.5">
                <button
                  onClick={handleCreate}
                  disabled={!newName.trim() || isCreatingLoading}
                  className="flex-1 text-2xs font-medium py-1 rounded bg-accent-blue text-white hover:bg-accent-hover disabled:opacity-50 transition-colors"
                >
                  {isCreatingLoading ? 'Creating...' : 'Create'}
                </button>
                <button
                  onClick={() => {
                    setIsCreating(false)
                    setNewName('')
                  }}
                  className="flex-1 text-2xs font-medium py-1 rounded bg-surface-overlay text-text-muted hover:bg-surface-base transition-colors"
                >
                  Cancel
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Board list */}
      <div className="flex-1 overflow-y-auto">
        {filtered.length === 0 ? (
          <div className="flex items-center justify-center h-32 text-xs text-text-muted">
            {boards.length === 0 ? 'No boards yet' : 'No boards match'}
          </div>
        ) : (
          <div className="py-1">
            {filtered.map((board) => (
              <BoardListItem
                key={board.id}
                board={board}
                isSelected={board.id === selectedBoardId}
                onSelect={() => {
                  if (onBoardSelected) onBoardSelected(board.id)
                  else selectBoard(board.id)
                }}
                onDuplicate={() => duplicateBoard(board.id)}
                onDelete={() => deleteBoard(board.id)}
                onExport={() => handleExport(board.id)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

function BoardListItem({
  board,
  isSelected,
  onSelect,
  onDuplicate,
  onDelete,
  onExport,
}: Readonly<{
  board: Board
  isSelected: boolean
  onSelect: () => void
  onDuplicate: () => void
  onDelete: () => void
  onExport: () => void
}>): JSX.Element {
  const [showActions, setShowActions] = useState(false)
  const panelCount = board.spec.panels.length

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') onSelect()
      }}
      onMouseEnter={() => setShowActions(true)}
      onMouseLeave={() => setShowActions(false)}
      className={clsx(
        'group mx-1 px-2 py-2 rounded-md cursor-pointer transition-colors w-[calc(100%-0.5rem)] text-left',
        isSelected
          ? 'bg-accent-blue/15 border border-accent-blue/30'
          : 'hover:bg-surface-overlay border border-transparent'
      )}
    >
      <div className="flex items-start gap-2">
        <div
          className={clsx(
            'w-7 h-7 rounded-lg flex items-center justify-center shrink-0 mt-0.5',
            isSelected ? 'bg-accent-blue/20' : 'bg-surface-overlay'
          )}
        >
          <BarChart3 size={14} className={isSelected ? 'text-accent-blue' : 'text-text-muted'} />
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-xs font-medium text-text-primary truncate">{board.name}</div>
          <div className="text-2xs text-text-muted truncate mt-0.5">
            {panelCount} panel{panelCount === 1 ? '' : 's'} · {timeAgo(board.updatedAt)}
          </div>
          {board.tags.length > 0 && (
            <div className="flex flex-wrap gap-1 mt-1">
              {board.tags.slice(0, 3).map((tag) => (
                <span
                  key={tag}
                  className="px-1.5 py-0.5 text-2xs rounded-full bg-surface-overlay text-text-muted"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Actions */}
        <AnimatePresence>
          {showActions && (
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="flex items-center gap-0.5 shrink-0"
            >
              <button
                title="Export"
                onClick={(e) => {
                  e.stopPropagation()
                  onExport()
                }}
                className="p-1 rounded hover:bg-surface-base text-text-muted hover:text-text-primary transition-colors"
              >
                <Download size={11} />
              </button>
              <button
                title="Duplicate"
                onClick={(e) => {
                  e.stopPropagation()
                  onDuplicate()
                }}
                className="p-1 rounded hover:bg-surface-base text-text-muted hover:text-text-primary transition-colors"
              >
                <Copy size={11} />
              </button>
              {!board.isBuiltin && (
                <button
                  title="Delete"
                  onClick={(e) => {
                    e.stopPropagation()
                    onDelete()
                  }}
                  className="p-1 rounded hover:bg-accent-red/10 text-text-muted hover:text-accent-red transition-colors"
                >
                  <Trash2 size={11} />
                </button>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  )
}
