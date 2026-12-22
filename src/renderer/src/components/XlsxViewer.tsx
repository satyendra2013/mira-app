/**
 * XlsxViewer
 * ───────────
 * View-only Excel preview. Sends the fileId to the main process via
 * nae:xlsx-html, which runs openpyxl (already installed) to convert each
 * sheet to an HTML table. Zero npm dependencies.
 */
import { useState, useEffect, useMemo } from 'react'
import { Loader2, AlertCircle, Maximize2, X } from 'lucide-react'

interface XlsxViewerProps {
  fileId: string
}

interface SheetTab {
  name: string
  html: string
}

export function XlsxViewer({ fileId }: XlsxViewerProps) {
  const [sheets, setSheets] = useState<SheetTab[]>([])
  const [activeSheet, setActiveSheet] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)

  // ── Track the app's class-based theme (dark / light) ───────────────────────
  const [isDark, setIsDark] = useState(() => document.documentElement.classList.contains('dark'))
  useEffect(() => {
    const obs = new MutationObserver(() =>
      setIsDark(document.documentElement.classList.contains('dark'))
    )
    obs.observe(document.documentElement, { attributeFilter: ['class'] })
    return () => obs.disconnect()
  }, [])

  useEffect(() => {
    let cancelled = false

    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true)
    window.api
      .invoke('nae:xlsx-html', { fileId })
      .then((result) => {
        if (cancelled) return
        if (!result.ok) {
          setError(result.error ?? 'Failed to render spreadsheet')
          setLoading(false)
          return
        }
        setError(null)
        setSheets(result.data.sheets)
        setActiveSheet(0)
        setLoading(false)
      })
      .catch((e) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Failed to render spreadsheet')
          setLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [fileId])

  const currentHtml = sheets[activeSheet]?.html ?? ''
  const isFullDocument = currentHtml.trimStart().startsWith('<!DOCTYPE')

  // Inject the current app theme as a class on <html> so the adaptive CSS
  // inside the iframe can show the correct light/dark styles and chart images.
  // Must be called unconditionally (no early returns before this point).
  const themedHtml = useMemo(() => {
    if (!isFullDocument) return currentHtml
    const cls = isDark ? 'dark' : 'light'
    return currentHtml.replace(/(<html\b)([^>]*>)/i, `$1 class="${cls}"$2`)
  }, [currentHtml, isDark, isFullDocument])

  if (loading) {
    return (
      <div className="flex items-center justify-center h-32 text-text-muted">
        <Loader2 size={18} className="animate-spin mr-2" />
        <span className="text-sm">Loading spreadsheet…</span>
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex items-center gap-2 text-accent-red  text-sm p-3">
        <AlertCircle size={16} />
        {error}
      </div>
    )
  }

  if (sheets.length === 0) {
    return (
      <div className="flex items-center justify-center h-24 text-text-muted text-sm">
        No data found in spreadsheet.
      </div>
    )
  }

  // currentHtml / isFullDocument / themedHtml are computed above the early returns

  return (
    <>
      <div className="rounded-lg border border-black/10 dark:border-white/10 bg-black/[0.03] dark:bg-white/[0.03] overflow-hidden w-full">
        {/* Toolbar */}
        <div className="flex items-center justify-between px-3 py-1.5 border-b border-black/10 dark:border-white/10 bg-black/[0.03] dark:bg-white/[0.03]">
          {/* Sheet tabs (fallback multi-sheet view) */}
          {!isFullDocument && sheets.length > 1 ? (
            <div className="flex gap-1 overflow-x-auto">
              {sheets.map((s, i) => (
                <button
                  key={s.name}
                  onClick={() => setActiveSheet(i)}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    i === activeSheet
                      ? 'bg-accent-blue/15 text-accent-blue border-b-2 border-accent-blue'
                      : 'text-text-muted hover:text-text-primary hover:bg-surface-overlay'
                  }`}
                >
                  {s.name}
                </button>
              ))}
            </div>
          ) : (
            <span className="text-2xs font-mono text-black/50 dark:text-white/40 uppercase tracking-widest">
              Spreadsheet
            </span>
          )}
          <button
            onClick={() => setExpanded(true)}
            className="flex items-center gap-1 text-2xs text-black/50 dark:text-white/40 hover:text-black/80 dark:hover:text-white/70 transition-colors ml-2 shrink-0"
            title="Expand"
          >
            <Maximize2 size={10} />
            <span>Expand</span>
          </button>
        </div>

        {isFullDocument ? (
          <iframe
            srcDoc={themedHtml}
            sandbox="allow-same-origin"
            className="w-full border-none"
            style={{ height: 420, display: 'block', pointerEvents: 'none' }}
            title="Spreadsheet preview"
          />
        ) : (
          <div
            className="overflow-auto"
            style={{ maxHeight: 420, pointerEvents: 'none', userSelect: 'none' }}
          >
            <style>{`
            .xlsx-sheet-view table {
              border-collapse: collapse;
              font-family: 'Inter Variable', system-ui, sans-serif; font-variant-numeric: tabular-nums;
              font-size: 12px;
              width: 100%;
            }
            .xlsx-sheet-view td,
            .xlsx-sheet-view th {
              border: 1px solid var(--border-default);
              padding: 4px 8px;
              white-space: nowrap;
              color: var(--text-primary);
            }
            .xlsx-sheet-view tr:first-child td,
            .xlsx-sheet-view tr:first-child th {
              background: var(--surface-overlay);
              color: var(--text-primary);
              font-weight: bold;
              border-bottom: 2px solid var(--border-muted);
            }
            .xlsx-sheet-view tr:nth-child(even) td {
              background: var(--surface-raised);
            }
            .xlsx-sheet-view tr:nth-child(odd) td {
              background: var(--surface-base);
            }
            .xlsx-sheet-view tr:hover td {
              background: var(--surface-overlay);
            }
          `}</style>
            <div
              className="xlsx-sheet-view p-2"
              dangerouslySetInnerHTML={{ __html: currentHtml }}
            />
          </div>
        )}
      </div>

      {/* Expand modal */}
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
              {!isFullDocument && sheets.length > 1 ? (
                <div className="flex gap-1 overflow-x-auto">
                  {sheets.map((s, i) => (
                    <button
                      key={s.name}
                      onClick={() => setActiveSheet(i)}
                      className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        i === activeSheet
                          ? 'bg-accent-blue/15 text-accent-blue border-b-2 border-accent-blue'
                          : 'text-text-muted hover:text-text-primary hover:bg-surface-overlay'
                      }`}
                    >
                      {s.name}
                    </button>
                  ))}
                </div>
              ) : (
                <span className="text-2xs font-mono text-black/50 dark:text-white/50 uppercase tracking-widest">
                  Spreadsheet
                </span>
              )}
              <button
                onClick={() => setExpanded(false)}
                className="flex items-center gap-1.5 text-xs text-black/50 dark:text-white/50 hover:text-black/90 dark:hover:text-white/90 transition-colors ml-4"
              >
                <X size={13} /> Close
              </button>
            </div>
            <div className="flex-1 overflow-hidden">
              {isFullDocument ? (
                <iframe
                  srcDoc={themedHtml}
                  sandbox="allow-same-origin"
                  title="Spreadsheet preview expanded"
                  style={{ width: '100%', height: '100%', border: 'none', display: 'block' }}
                />
              ) : (
                <div
                  className="overflow-auto h-full"
                  style={{ pointerEvents: 'none', userSelect: 'none' }}
                >
                  <style>{`
                  .xlsx-modal-view table { border-collapse: collapse; font-family: 'Inter Variable', system-ui, sans-serif; font-variant-numeric: tabular-nums; font-size: 13px; width: 100%; }
                  .xlsx-modal-view td, .xlsx-modal-view th {
                    border: 1px solid var(--border-default);
                    padding: 5px 10px; white-space: nowrap;
                    color: var(--text-primary);
                  }
                  .xlsx-modal-view tr:first-child td, .xlsx-modal-view tr:first-child th {
                    background: var(--surface-overlay);
                    color: var(--text-primary);
                    font-weight: bold;
                    border-bottom: 2px solid var(--border-muted);
                  }
                  .xlsx-modal-view tr:nth-child(even) td { background: var(--surface-raised); }
                  .xlsx-modal-view tr:nth-child(odd) td { background: var(--surface-base); }
                  .xlsx-modal-view tr:hover td { background: var(--surface-overlay); }
                `}</style>
                  <div
                    className="xlsx-modal-view p-4"
                    dangerouslySetInnerHTML={{ __html: currentHtml }}
                  />
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  )
}
