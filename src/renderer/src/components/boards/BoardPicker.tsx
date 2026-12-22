/**
 * BoardPicker — select and attach a board to a chat session.
 * Shown as a dropdown/modal when user wants to connect a board to their Q&A session.
 */

import { useState, useEffect } from 'react'
import { BarChart3, Check, Search, X } from 'lucide-react'
import type { Board } from '../../../../shared/board-types'
import { useBoardStore } from '../../store/boardStore'

interface BoardPickerProps {
  currentBoardId?: string | null
  onSelect: (board: Board) => void
  onDetach?: () => void
  onClose: () => void
}

export function BoardPicker({
  currentBoardId,
  onSelect,
  onDetach,
  onClose,
}: BoardPickerProps): JSX.Element {
  const [search, setSearch] = useState('')
  const { boards, loadBoards } = useBoardStore()

  useEffect(() => {
    loadBoards()
  }, [loadBoards])

  const filtered = boards.filter(
    (b) =>
      b.name.toLowerCase().includes(search.toLowerCase()) ||
      b.description.toLowerCase().includes(search.toLowerCase()) ||
      b.tags.some((t) => t.toLowerCase().includes(search.toLowerCase()))
  )

  return (
    <div className="w-80 rounded-xl border border-border-subtle bg-surface-base shadow-xl">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3">
        <div className="flex items-center gap-2">
          <BarChart3 className="h-4 w-4 text-accent-blue" />
          <span className="text-sm font-semibold text-text-primary">Attach Board</span>
        </div>
        <button
          className="rounded p-1 text-text-muted hover:bg-surface-raised"
          onClick={onClose}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Search */}
      <div className="border-b border-border-subtle px-3 py-2">
        <div className="flex items-center gap-2 rounded-lg border border-border-subtle bg-surface-raised px-3 py-1.5">
          <Search className="h-3.5 w-3.5 text-text-muted" />
          <input
            type="text"
            className="flex-1 bg-transparent text-xs text-text-primary placeholder:text-text-muted focus:outline-none"
            placeholder="Search boards..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            autoFocus
          />
        </div>
      </div>

      {/* Board list */}
      <div className="max-h-64 overflow-y-auto p-2">
        {filtered.length === 0 ? (
          <p className="py-4 text-center text-xs text-text-muted">
            {boards.length === 0 ? 'No boards created yet' : 'No boards match your search'}
          </p>
        ) : (
          filtered.map((board) => {
            const isSelected = board.id === currentBoardId
            return (
              <button
                key={board.id}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors ${
                  isSelected
                    ? 'bg-accent-blue/10 text-accent-blue'
                    : 'hover:bg-surface-raised text-text-primary'
                }`}
                onClick={() => onSelect(board)}
              >
                <BarChart3 className="h-4 w-4 shrink-0" />
                <div className="flex-1 overflow-hidden">
                  <div className="truncate text-xs font-medium">{board.name}</div>
                  <div className="truncate text-2xs text-text-muted">
                    {board.spec.panels.length} panels
                    {board.tags.length > 0 && ` · ${board.tags.slice(0, 2).join(', ')}`}
                  </div>
                </div>
                {isSelected && <Check className="h-4 w-4 shrink-0" />}
              </button>
            )
          })
        )}
      </div>

      {/* Detach action */}
      {currentBoardId && onDetach && (
        <div className="border-t border-border-subtle p-2">
          <button
            className="w-full rounded-lg px-3 py-2 text-center text-xs text-accent-red transition-colors hover:bg-accent-red/10"
            onClick={onDetach}
          >
            Detach current board
          </button>
        </div>
      )}
    </div>
  )
}
