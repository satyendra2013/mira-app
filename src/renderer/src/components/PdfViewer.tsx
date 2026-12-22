/**
 * PdfViewer
 * ──────────
 * View-only PDF preview using Electron's native PDFium renderer.
 * Navigates an <iframe> to mira-file://<fileId> — the main process serves the
 * file content via the registered custom protocol. Zero base64, zero IPC calls.
 */
import { useState } from 'react'
import { Loader2, AlertCircle, Maximize2, X } from 'lucide-react'

interface PdfViewerProps {
  fileId: string
}

export function PdfViewer({ fileId }: PdfViewerProps) {
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)

  // mira-file:// is a registered privileged scheme served by the main process.
  // The main process resolves fileId → absPath and returns file bytes with the
  // correct MIME type, triggering Electron/Chromium's built-in PDF viewer.
  const src = `mira-file://${fileId}`

  if (error) {
    return (
      <div className="flex items-center gap-2 text-accent-red  text-sm p-3">
        <AlertCircle size={16} />
        {error}
      </div>
    )
  }

  return (
    <>
      <div className="rounded-lg border border-black/10 dark:border-white/10 bg-black/[0.03] dark:bg-white/[0.03] overflow-hidden w-full">
        {/* Toolbar */}
        <div className="flex items-center justify-between px-3 py-1.5 border-b border-black/10 dark:border-white/10 bg-black/[0.03] dark:bg-white/[0.03]">
          <span className="text-2xs font-mono text-black/50 dark:text-white/40 uppercase tracking-widest">
            PDF
          </span>
          <button
            onClick={() => setExpanded(true)}
            className="flex items-center gap-1 text-2xs text-black/50 dark:text-white/40 hover:text-black/80 dark:hover:text-white/70 transition-colors"
            title="Expand"
          >
            <Maximize2 size={10} />
            <span>Expand</span>
          </button>
        </div>

        {/* Loading spinner shown until iframe fires onLoad */}
        {loading && (
          <div className="flex items-center justify-center text-text-muted" style={{ height: 420 }}>
            <Loader2 size={18} className="animate-spin mr-2" />
            <span className="text-sm">Loading PDF…</span>
          </div>
        )}

        <iframe
          src={src}
          title="PDF preview"
          onLoad={() => setLoading(false)}
          onError={() => {
            setLoading(false)
            setError('Failed to load PDF')
          }}
          style={{
            display: loading ? 'none' : 'block',
            width: '100%',
            height: 420,
            border: 'none',
          }}
        />
      </div>

      {/* Expand modal — same pattern as PlotDisplay */}
      {expanded && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-8 bg-black/75 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          tabIndex={-1}
          onClick={(e) => {
            if (e.target === e.currentTarget) setExpanded(false)
          }}
          onKeyDown={(e) => e.key === 'Escape' && setExpanded(false)}
        >
          <div
            className="flex flex-col rounded-xl overflow-hidden border border-black/15 dark:border-white/15 bg-white dark:bg-surface-sunken shadow-2xl"
            style={{ width: '94vw', maxWidth: '1400px', height: '92vh' }}
          >
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-black/10 dark:border-white/10 bg-surface-overlay dark:bg-white/[0.04] shrink-0">
              <span className="text-2xs font-mono text-black/50 dark:text-white/50 uppercase tracking-widest">
                PDF Document
              </span>
              <button
                onClick={() => setExpanded(false)}
                className="flex items-center gap-1.5 text-xs text-black/50 dark:text-white/50 hover:text-black/90 dark:hover:text-white/90 transition-colors"
              >
                <X size={13} /> Close
              </button>
            </div>
            <div className="flex-1 overflow-hidden">
              <iframe
                src={src}
                title="PDF preview expanded"
                style={{ display: 'block', width: '100%', height: '100%', border: 'none' }}
              />
            </div>
          </div>
        </div>
      )}
    </>
  )
}
