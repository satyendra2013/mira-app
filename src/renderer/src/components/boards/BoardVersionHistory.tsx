import { useEffect } from 'react'
import { X, RotateCcw, Clock } from 'lucide-react'
import { useBoardStore } from '../../store/boardStore'

interface BoardVersionHistoryProps {
  boardId: string
  onClose: () => void
}

export function BoardVersionHistory({ boardId, onClose }: BoardVersionHistoryProps): JSX.Element {
  const { versions, loadVersions, restoreVersion } = useBoardStore()
  const boardVersions = versions[boardId] ?? []

  useEffect(() => {
    loadVersions(boardId)
  }, [boardId, loadVersions])

  return (
    <div className="flex flex-col h-full border-l border-border-subtle bg-surface-raised">
      {/* Header */}
      <div className="px-3 py-2.5 border-b border-border-subtle flex items-center justify-between">
        <div className="flex items-center gap-1.5">
          <Clock size={12} className="text-text-muted" />
          <h3 className="text-xs font-semibold text-text-primary">Versions</h3>
        </div>
        <button
          onClick={onClose}
          className="p-0.5 rounded text-text-muted hover:text-text-primary transition-colors"
        >
          <X size={14} />
        </button>
      </div>

      {/* Version list */}
      <div className="flex-1 overflow-y-auto">
        {boardVersions.length === 0 ? (
          <div className="flex items-center justify-center h-32 text-xs text-text-muted">
            No versions yet
          </div>
        ) : (
          <div className="py-1">
            {boardVersions.map((v) => (
              <div
                key={v.id}
                className="mx-1 px-2.5 py-2 rounded-md hover:bg-surface-overlay transition-colors group"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-xs font-medium text-text-primary">
                      v{v.version}
                      {v.label && <span className="ml-1 text-text-muted">— {v.label}</span>}
                    </div>
                    <div className="text-2xs text-text-muted mt-0.5">
                      {new Date(v.snapshotAt).toLocaleString()}
                    </div>
                    <div className="text-2xs text-text-muted">
                      {v.spec.panels.length} panel{v.spec.panels.length !== 1 ? 's' : ''}
                    </div>
                  </div>
                  <button
                    title="Restore this version"
                    onClick={() => restoreVersion(boardId, v.version)}
                    className="p-1 rounded opacity-0 group-hover:opacity-100 text-text-muted hover:text-accent-blue hover:bg-accent-blue/10 transition-all"
                  >
                    <RotateCcw size={12} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
