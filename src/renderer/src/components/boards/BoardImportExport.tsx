/**
 * BoardImportExport — UI for importing and exporting board JSON files.
 * Export strips credentials; import creates board + sources + schedule.
 */

import { useState, useCallback, useRef } from 'react'
import { Download, Upload } from 'lucide-react'

import { useBoardStore } from '../../store/boardStore'

interface BoardImportExportProps {
  boardId?: string
  onImported?: (boardId: string) => void
}

export function BoardImportExport({
  boardId,
  onImported,
}: Readonly<BoardImportExportProps>): JSX.Element {
  const { exportBoard, importBoard, selectBoard } = useBoardStore()
  const [isExporting, setIsExporting] = useState(false)
  const [isImporting, setIsImporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const handleExport = useCallback(async () => {
    if (!boardId) return
    setIsExporting(true)
    setError(null)
    try {
      const json = await exportBoard(boardId)
      if (json) {
        // Trigger download
        const blob = new Blob([json], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = `board-export-${boardId.slice(0, 8)}.json`
        document.body.appendChild(a)
        a.click()
        a.remove()
        URL.revokeObjectURL(url)
        setSuccess('Board exported successfully')
        setTimeout(() => setSuccess(null), 3000)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Export failed')
    } finally {
      setIsExporting(false)
    }
  }, [boardId, exportBoard])

  const handleImportClick = useCallback(() => {
    fileInputRef.current?.click()
  }, [])

  const handleFileSelected = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0]
      if (!file) return

      setIsImporting(true)
      setError(null)
      try {
        const text = await file.text()
        const board = await importBoard(text)
        if (board) {
          selectBoard(board.id)
          setSuccess(`Imported "${board.name}" successfully`)
          onImported?.(board.id)
          setTimeout(() => setSuccess(null), 3000)
        } else {
          setError('Import failed — invalid board file')
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Import failed')
      } finally {
        setIsImporting(false)
        // Reset file input
        if (fileInputRef.current) fileInputRef.current.value = ''
      }
    },
    [importBoard, selectBoard, onImported]
  )

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        {boardId && (
          <button
            onClick={handleExport}
            disabled={isExporting}
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium text-text-primary bg-surface-overlay border border-border-subtle hover:border-accent-blue transition-colors disabled:opacity-50"
          >
            <Download size={12} />
            {isExporting ? 'Exporting...' : 'Export'}
          </button>
        )}

        <button
          onClick={handleImportClick}
          disabled={isImporting}
          className="flex items-center gap-1.5 px-2.5 py-1.5 rounded text-xs font-medium text-text-primary bg-surface-overlay border border-border-subtle hover:border-accent-blue transition-colors disabled:opacity-50"
        >
          <Upload size={12} />
          {isImporting ? 'Importing...' : 'Import'}
        </button>

        <input
          ref={fileInputRef}
          type="file"
          accept=".json"
          onChange={handleFileSelected}
          className="hidden"
        />
      </div>

      {error && <p className="text-2xs text-accent-red">{error}</p>}
      {success && <p className="text-2xs text-accent-green">{success}</p>}
    </div>
  )
}
