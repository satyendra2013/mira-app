/**
 * FileDownloadCard
 * ─────────────────
 * Displays a compact, view-only card for a generated document.
 * Shows file type icon, filename, size, and an "Open in App" button.
 * View-only: no editing. The native OS application handles editing after download.
 */
import { useState } from 'react'
import {
  FileText,
  FileSpreadsheet,
  FileType,
  Presentation,
  Download,
  Loader2,
  FileCode,
  FileJson,
  Database,
  File,
} from 'lucide-react'

export type DocFileType = 'pdf' | 'xlsx' | 'docx' | 'pptx'

interface FileDownloadCardProps {
  fileType: string
  filename: string
  sizeBytes: number
  fileId: string
}

type FileMeta = { label: string; color: string; bg: string; Icon: typeof FileText }

const FILE_META: Record<string, FileMeta> = {
  pdf: { label: 'PDF', color: 'text-accent-red', bg: 'bg-accent-red/10', Icon: FileText },
  xlsx: {
    label: 'XLSX',
    color: 'text-accent-green',
    bg: 'bg-accent-green/10',
    Icon: FileSpreadsheet,
  },
  docx: { label: 'DOCX', color: 'text-accent-blue', bg: 'bg-accent-blue/10', Icon: FileType },
  pptx: {
    label: 'PPTX',
    color: 'text-accent-orange',
    bg: 'bg-accent-orange/10',
    Icon: Presentation,
  },
  // Data / ML artifacts
  pkl: { label: 'PKL', color: 'text-accent-purple', bg: 'bg-accent-purple/10', Icon: Database },
  joblib: {
    label: 'JOBLIB',
    color: 'text-accent-purple',
    bg: 'bg-accent-purple/10',
    Icon: Database,
  },
  csv: {
    label: 'CSV',
    color: 'text-accent-green',
    bg: 'bg-accent-green/10',
    Icon: FileSpreadsheet,
  },
  json: { label: 'JSON', color: 'text-accent-orange', bg: 'bg-accent-orange/10', Icon: FileJson },
  yaml: { label: 'YAML', color: 'text-accent-orange', bg: 'bg-accent-orange/10', Icon: FileCode },
  yml: { label: 'YML', color: 'text-accent-orange', bg: 'bg-accent-orange/10', Icon: FileCode },
  py: { label: 'PY', color: 'text-accent-blue', bg: 'bg-accent-blue/10', Icon: FileCode },
  txt: { label: 'TXT', color: 'text-text-muted', bg: 'bg-text-muted/10', Icon: FileText },
  parquet: {
    label: 'PARQUET',
    color: 'text-accent-green',
    bg: 'bg-accent-green/10',
    Icon: Database,
  },
}

/** Returns metadata for known types; falls back to a generic entry using the actual extension. */
function getFileMeta(fileType: string): FileMeta {
  const key = fileType.toLowerCase()
  return (
    FILE_META[key] ?? {
      label: key.toUpperCase(),
      color: 'text-text-muted',
      bg: 'bg-text-muted/10',
      Icon: File,
    }
  )
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

export function FileDownloadCard({ fileType, filename, sizeBytes, fileId }: FileDownloadCardProps) {
  const [opening, setOpening] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { Icon, color, bg, label } = getFileMeta(fileType)

  async function handleOpen() {
    setOpening(true)
    setError(null)
    try {
      const result = await window.api.invoke('nae:open-file', { fileId })
      if (!result.ok) setError(result.error ?? 'Could not open file')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Unknown error')
    } finally {
      setOpening(false)
    }
  }

  return (
    <div className="flex items-center gap-3 rounded-xl border border-border-default bg-surface-elevated px-4 py-3 select-none">
      {/* File type icon */}
      <div className={`shrink-0 w-10 h-10 rounded-lg flex items-center justify-center ${bg}`}>
        <Icon size={20} className={color} />
      </div>

      {/* File info */}
      <div className="flex-1 min-w-0">
        <p
          className="text-sm font-medium text-text-primary truncate cursor-pointer hover:underline"
          title={filename}
          onClick={handleOpen}
        >
          {filename}
        </p>
        <div className="flex items-center gap-2 mt-0.5">
          <span className={`text-xs font-semibold uppercase tracking-wide ${color}`}>{label}</span>
          <span className="text-xs text-text-muted">{formatSize(sizeBytes)}</span>
          <span className="text-xs text-text-muted/50">· View only</span>
        </div>
        {error && <p className="text-xs text-accent-red  mt-1">{error}</p>}
      </div>

      {/* Open in native app */}
      <button
        onClick={handleOpen}
        disabled={opening}
        title="Open in default app"
        className="shrink-0 flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium bg-accent-blue/10 text-accent-blue  hover:bg-accent-blue/20 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
      >
        {opening ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
        Open in App
      </button>
    </div>
  )
}
