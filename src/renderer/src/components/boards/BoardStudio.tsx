import { useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { BarChart3 } from 'lucide-react'

import { BoardList } from './BoardList'
import { BoardViewer } from './BoardViewer'
import { BoardEditor } from './BoardEditor'
import { BoardVersionHistory } from './BoardVersionHistory'
import { BoardSetupWizard } from './BoardSetupWizard'
import { useBoardStore } from '../../store/boardStore'

// mode: 'setup' = new-board wizard, 'view' = viewer, 'edit' = editor
type StudioMode = 'view' | 'edit' | 'setup'

function EmptyState({ onCreateNew }: Readonly<{ onCreateNew: () => void }>): JSX.Element {
  return (
    <div className="flex-1 flex items-center justify-center">
      <div className="text-center space-y-3 max-w-xs px-6">
        <div className="w-16 h-16 rounded-2xl bg-accent-blue/10 flex items-center justify-center mx-auto">
          <BarChart3 size={32} className="text-accent-blue" />
        </div>
        <h3 className="text-sm font-semibold text-text-primary">No board selected</h3>
        <p className="text-xs text-text-muted leading-relaxed">
          Boards are AI-powered live dashboards. Create one and MIRA will build interactive
          visualisations that stay fresh with your data.
        </p>
        <button
          onClick={onCreateNew}
          className="mt-2 px-3 py-1.5 rounded bg-accent-blue text-white text-xs font-medium hover:bg-accent-hover transition-colors"
        >
          + New Board
        </button>
      </div>
    </div>
  )
}

export function BoardStudio(): JSX.Element {
  const { selectedBoardId, selectBoard, createBoard } = useBoardStore()
  const [showVersions, setShowVersions] = useState(false)
  const [mode, setMode] = useState<StudioMode>('view')

  // Called when user clicks an existing board in the list
  const handleBoardSelected = (boardId: string): void => {
    selectBoard(boardId)
    setMode('view')
  }

  // Called by BoardList when the user creates a new board
  const handleBoardCreated = (boardId: string): void => {
    selectBoard(boardId)
    setMode('setup')
  }

  // Called when the wizard finishes (Save Board clicked)
  const handleSetupComplete = (_boardId: string): void => {
    setMode('view')
  }

  // Called from empty state "+ New Board" button
  const handleCreateFromEmpty = async (): Promise<void> => {
    const board = await createBoard({
      name: 'New Board',
      spec: { panels: [] },
      layout: [],
    })
    if (board) {
      selectBoard(board.id)
      setMode('setup')
    }
  }

  const showModeBar = selectedBoardId && mode !== 'setup'

  return (
    <div className="flex h-full overflow-hidden">
      {/* Left: board list */}
      <div className="w-64 shrink-0 border-r border-border-subtle flex flex-col overflow-hidden">
        <BoardList onBoardCreated={handleBoardCreated} onBoardSelected={handleBoardSelected} />
      </div>

      {/* Center: content area */}
      <div className="flex-1 flex flex-col overflow-hidden min-w-0">
        <AnimatePresence mode="wait">
          <motion.div
            key={(selectedBoardId ?? 'empty') + mode}
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15 }}
            className="flex-1 overflow-hidden flex flex-col"
          >
            {/* View / Edit tab bar — hidden during setup wizard */}
            {showModeBar && (
              <div className="px-4 py-1.5 border-b border-border-subtle bg-surface-base flex items-center gap-1 shrink-0">
                <button
                  onClick={() => setMode('view')}
                  className={`px-2.5 py-1 rounded text-2xs font-medium transition-colors ${
                    mode === 'view'
                      ? 'bg-accent-blue/15 text-accent-blue'
                      : 'text-text-muted hover:text-text-primary'
                  }`}
                >
                  View
                </button>
                <button
                  onClick={() => setMode('edit')}
                  className={`px-2.5 py-1 rounded text-2xs font-medium transition-colors ${
                    mode === 'edit'
                      ? 'bg-accent-blue/15 text-accent-blue'
                      : 'text-text-muted hover:text-text-primary'
                  }`}
                >
                  Edit
                </button>
              </div>
            )}

            {/* Content */}
            {!selectedBoardId && <EmptyState onCreateNew={() => void handleCreateFromEmpty()} />}

            {selectedBoardId && mode === 'setup' && (
              <BoardSetupWizard
                key={selectedBoardId}
                boardId={selectedBoardId}
                onComplete={handleSetupComplete}
              />
            )}

            {selectedBoardId && mode === 'view' && (
              <BoardViewer
                key={selectedBoardId}
                boardId={selectedBoardId}
                onShowVersions={() => setShowVersions((v) => !v)}
              />
            )}

            {selectedBoardId && mode === 'edit' && (
              <BoardEditor key={selectedBoardId} boardId={selectedBoardId} />
            )}
          </motion.div>
        </AnimatePresence>
      </div>

      {/* Right: version history (slide-in panel) */}
      <AnimatePresence>
        {showVersions && selectedBoardId && (
          <motion.div
            initial={{ width: 0, opacity: 0 }}
            animate={{ width: 220, opacity: 1 }}
            exit={{ width: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="shrink-0 overflow-hidden"
          >
            <BoardVersionHistory boardId={selectedBoardId} onClose={() => setShowVersions(false)} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
