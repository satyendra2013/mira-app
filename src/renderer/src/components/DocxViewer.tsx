/**
 * DocxViewer
 * ───────────
 * View-only DOCX preview using mammoth.js (already in dependencies).
 * Converts DOCX to HTML via the main-process IPC, then renders it inside
 * a sandboxed <iframe srcdoc> to prevent XSS from arbitrary document content.
 */
import { useState, useEffect } from 'react'
import { Loader2, AlertCircle, Maximize2, X } from 'lucide-react'

interface DocxViewerProps {
  fileId: string
}

export function DocxViewer({ fileId }: DocxViewerProps) {
  const [htmlContent, setHtmlContent] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)

    const load = async () => {
      try {
        const result = await window.api.invoke('nae:read-file', { fileId })
        if (!result.ok) throw new Error(result.error ?? 'Failed to load DOCX')
        const b64 = result.data.data

        // Decode base64 → ArrayBuffer
        const binaryString = atob(b64)
        const bytes = new Uint8Array(binaryString.length)
        for (let i = 0; i < binaryString.length; i++) {
          bytes[i] = binaryString.charCodeAt(i)
        }

        // Run mammoth (already in main dependencies) via dynamic import
        const mammoth = await import('mammoth/mammoth.browser')
        const convResult = await mammoth.convertToHtml(
          { arrayBuffer: bytes.buffer },
          {
            // Keep images as base64 data URIs — no external file references
            convertImage: mammoth.images.dataUri,
          }
        )

        if (!cancelled) {
          setHtmlContent(convResult.value)
          setLoading(false)
        }
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Failed to render DOCX')
          setLoading(false)
        }
      }
    }

    load()
    return () => {
      cancelled = true
    }
  }, [fileId])

  if (loading) {
    return (
      <div className="flex items-center justify-center h-32 text-text-muted">
        <Loader2 size={18} className="animate-spin mr-2" />
        <span className="text-sm">Loading document…</span>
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

  // Wrap in a full HTML document with scoped, readable styles
  // sandbox="allow-same-origin" — no scripts, no forms, no popups
  const srcdoc = `
<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: Calibri, 'Segoe UI', Arial, sans-serif;
    font-size: 13px;
    line-height: 1.7;
    color: #1a1a1a;
    background: #ffffff;
    padding: 24px 32px;
    max-width: 820px;
    margin: 0 auto;
  }
  h1, h2, h3, h4, h5, h6 { margin: 1.2em 0 0.4em; color: #1a1a2e; }
  h1 { font-size: 22px; } h2 { font-size: 18px; } h3 { font-size: 15px; }
  p { margin-bottom: 0.8em; }
  table { border-collapse: collapse; width: 100%; margin: 1em 0; }
  td, th { border: 1px solid #cccccc; padding: 6px 10px; text-align: left; }
  th { background: #1a1a2e; color: #ffffff; font-weight: bold; }
  tr:nth-child(even) { background: #f5f5f5; }
  strong { font-weight: 600; }
  em { font-style: italic; }
  ul, ol { margin: 0.5em 0 0.5em 1.5em; }
  li { margin-bottom: 0.3em; }
  img { max-width: 100%; height: auto; }
  a { color: #1a1a2e; pointer-events: none; text-decoration: underline; }
</style>
</head>
<body>${htmlContent}</body>
</html>`

  return (
    <>
      <div className="rounded-lg border border-black/10 dark:border-white/10 bg-black/[0.03] dark:bg-white/[0.03] overflow-hidden w-full">
        {/* Toolbar */}
        <div className="flex items-center justify-between px-3 py-1.5 border-b border-black/10 dark:border-white/10 bg-black/[0.03] dark:bg-white/[0.03]">
          <span className="text-2xs font-mono text-black/50 dark:text-white/40 uppercase tracking-widest">
            Document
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
        <iframe
          srcDoc={srcdoc}
          sandbox="allow-same-origin"
          title="Document preview"
          style={{
            width: '100%',
            height: 420,
            border: 'none',
            display: 'block',
            pointerEvents: 'none',
            userSelect: 'none',
          }}
        />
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
              <span className="text-2xs font-mono text-black/50 dark:text-white/50 uppercase tracking-widest">
                Document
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
                srcDoc={srcdoc}
                sandbox="allow-same-origin"
                title="Document preview expanded"
                style={{ width: '100%', height: '100%', border: 'none', display: 'block' }}
              />
            </div>
          </div>
        </div>
      )}
    </>
  )
}
