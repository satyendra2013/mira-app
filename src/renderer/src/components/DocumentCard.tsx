import { useState } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  FileText,
  FileCode,
  FileJson,
  FileSpreadsheet,
  FileType2,
  FileTerminal,
  Globe,
  Settings2,
  Loader2,
  CheckCircle2,
  AlertCircle,
  X,
  ChevronDown,
  ChevronRight,
} from 'lucide-react'
import type { Document, DocumentParseStatus } from '@shared/types'

// ── Icon helper ────────────────────────────────────────────────────────────

function DocIcon({ mimeType, size = 16 }: { mimeType?: string; size?: number }) {
  const t = mimeType ?? ''
  if (t.includes('pdf')) return <FileType2 size={size} className="text-accent-red" />
  if (t.includes('csv') || t.includes('spreadsheet'))
    return <FileSpreadsheet size={size} className="text-accent-green" />
  if (t.includes('json')) return <FileJson size={size} className="text-accent-orange" />
  if (t.includes('python')) return <FileTerminal size={size} className="text-accent-blue" />
  if (t.includes('javascript') || t.includes('typescript'))
    return <FileCode size={size} className="text-accent-orange" />
  if (t.includes('html')) return <Globe size={size} className="text-accent-orange" />
  if (t.includes('yaml') || t.includes('toml') || t.includes('xml'))
    return <Settings2 size={size} className="text-text-muted" />
  if (t.includes('code') || t.includes('text/x-'))
    return <FileCode size={size} className="text-accent-blue" />
  return <FileText size={size} className="text-text-muted" />
}

const STATUS_CONFIG: Record<
  DocumentParseStatus,
  { icon: React.ReactNode; label: string; color: string }
> = {
  pending: {
    icon: <Loader2 size={11} className="animate-spin" />,
    label: 'Pending',
    color: 'text-text-muted',
  },
  parsing: {
    icon: <Loader2 size={11} className="animate-spin" />,
    label: 'Parsing…',
    color: 'text-accent-orange',
  },
  done: {
    icon: <CheckCircle2 size={11} />,
    label: 'Ready',
    color: 'text-accent-green',
  },
  error: {
    icon: <AlertCircle size={11} />,
    label: 'Error',
    color: 'text-accent-red',
  },
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1_048_576) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1_048_576).toFixed(1)} MB`
}

// ── Per-type display config ────────────────────────────────────────────────
// To add a new "large doc" type in the future, add one entry here.
// `statsLabel`  — replaces "N chunks" in the card subtitle
// `expandLabel` — tooltip on the expand button
// `hasPreview`  — whether the expand panel should be shown
// `renderPreview` — content rendered inside the expand panel

interface DocTypeDisplay {
  statsLabel: (doc: Document) => string | null
  expandLabel: string
  hasPreview: (doc: Document) => boolean
  renderPreview: (doc: Document) => React.ReactNode
}

const DOC_TYPE_CONFIG: Partial<Record<string, DocTypeDisplay>> = {
  'text/csv': {
    statsLabel: (doc) => {
      const rows =
        typeof doc.metadata?.rows === 'number'
          ? `${(doc.metadata.rows as number).toLocaleString()}r`
          : null
      const cols = Array.isArray(doc.metadata?.headers)
        ? `${(doc.metadata?.headers as string[]).length}c`
        : null
      return [rows, cols].filter(Boolean).join(' · ') || null
    },
    expandLabel: 'Show columns',
    hasPreview: (doc) => Array.isArray(doc.metadata?.headers),
    renderPreview: (doc) => {
      const headers = doc.metadata?.headers as string[]
      return (
        <>
          <p className="text-2xs text-text-muted mb-1.5">
            {headers.length} column{headers.length !== 1 ? 's' : ''}
          </p>
          <div className="flex flex-wrap gap-1 max-h-28 overflow-y-auto pr-1">
            {headers.map((col) => (
              <span
                key={col}
                className="px-1.5 py-0.5 rounded text-2xs font-mono bg-surface-overlay text-text-muted border border-border-subtle shrink-0"
              >
                {col}
              </span>
            ))}
          </div>
        </>
      )
    },
  },
}

/** Fallback display for all non-configured types (PDF, DOCX, TXT, code…) */
const DEFAULT_DOC_DISPLAY: DocTypeDisplay = {
  statsLabel: (doc) => `${doc.chunkCount ?? 0} chunk${doc.chunkCount !== 1 ? 's' : ''}`,
  expandLabel: 'Show chunk preview',
  hasPreview: (doc) => Boolean(doc.preview),
  renderPreview: (doc) => (
    <p className="text-2xs font-mono text-text-muted whitespace-pre-wrap line-clamp-6">
      {doc.preview}
    </p>
  ),
}

function getDocDisplay(mimeType: string | undefined): DocTypeDisplay {
  return (mimeType ? DOC_TYPE_CONFIG[mimeType] : undefined) ?? DEFAULT_DOC_DISPLAY
}

// ── DocumentCard ───────────────────────────────────────────────────────────

interface DocumentCardProps {
  doc: Document
  isActive: boolean
  onToggle: () => void
  onRemove: () => void
}

export function DocumentCard({ doc, isActive, onToggle, onRemove }: DocumentCardProps) {
  const [expanded, setExpanded] = useState(false)
  const statusCfg = STATUS_CONFIG[doc.parseStatus] ?? STATUS_CONFIG.pending
  const docDisplay = getDocDisplay(doc.mimeType)

  return (
    <div
      className={`rounded-xl border transition-colors ${
        isActive
          ? 'border-accent-blue/50 bg-accent-blue/10'
          : 'border-border-subtle bg-surface-raised hover:border-border-default'
      }`}
    >
      {/* Header row */}
      <div className="flex items-start gap-2 p-3">
        <DocIcon mimeType={doc.mimeType} size={15} />
        <div className="flex-1 min-w-0">
          <p className="text-xs font-medium text-text-primary truncate">{doc.filename}</p>
          <div className="mt-0.5 min-w-0">
            <div className="flex items-center gap-1.5">
              <span className={`flex items-center gap-1 text-2xs shrink-0 ${statusCfg.color}`}>
                {statusCfg.icon}
                {statusCfg.label}
              </span>
              {doc.parseStatus === 'done' && docDisplay.statsLabel(doc) && (
                <>
                  <span className="text-2xs text-text-muted shrink-0">·</span>
                  <span className="text-2xs text-text-muted shrink-0">
                    {docDisplay.statsLabel(doc)}
                  </span>
                </>
              )}
              <span className="text-2xs text-text-muted shrink-0">·</span>
              <span className="text-2xs text-text-muted shrink-0">{formatBytes(doc.size)}</span>
            </div>
          </div>
          {doc.parseStatus === 'error' && doc.parseError && (
            <p className="text-2xs text-accent-red mt-0.5 line-clamp-2">{doc.parseError}</p>
          )}
        </div>

        {/* Actions */}
        <div className="flex items-center gap-1 shrink-0">
          {/* Expand/collapse */}
          {doc.parseStatus === 'done' && (
            <button
              onClick={() => setExpanded((p) => !p)}
              className="p-1 text-text-muted hover:text-text-secondary transition-colors"
              title={docDisplay.expandLabel}
            >
              {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
          )}
          {/* Session toggle */}
          <button
            onClick={onToggle}
            disabled={doc.parseStatus !== 'done'}
            className={`px-2 py-0.5 rounded-md text-2xs font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
              isActive
                ? 'bg-accent-blue/30 text-accent-blue hover:bg-accent-blue/20'
                : 'bg-surface-overlay text-text-muted hover:text-text-secondary'
            }`}
            title={isActive ? 'Remove from context' : 'Add to context'}
          >
            {isActive ? 'Active' : 'Add'}
          </button>
          {/* Remove */}
          <button
            onClick={onRemove}
            className="p-1 text-text-muted hover:text-accent-red transition-colors"
            title="Remove document"
          >
            <X size={13} />
          </button>
        </div>
      </div>

      {/* Type-specific preview panel */}
      <AnimatePresence initial={false}>
        {expanded && docDisplay.hasPreview(doc) && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <div className="mx-3 mb-3 px-3 py-2 rounded-lg bg-surface-sunken border border-border-subtle">
              {docDisplay.renderPreview(doc)}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
