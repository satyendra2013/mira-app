/**
 * PptxViewer
 * ───────────
 * View-only PPTX preview rendered as SVG slides via python-pptx.
 * Each slide is an SVG string returned by nae:pptx-slides (spawnSync Python).
 * Rendered as <img src="data:image/svg+xml;base64,..."> in a 16:9 carousel.
 *
 * Colors, backgrounds, shapes, text positioning, and embedded images all
 * render correctly (see doc_generator.pptx_to_svgs for fidelity notes).
 */
import { useState, useEffect } from 'react'
import { ChevronLeft, ChevronRight, Loader2, AlertCircle, Maximize2, X } from 'lucide-react'

interface PptxSlide {
  index: number
  svg: string // base64-encoded SVG
}

interface PptxViewerProps {
  fileId: string
}

export function PptxViewer({ fileId }: PptxViewerProps) {
  const [slides, setSlides] = useState<PptxSlide[]>([])
  const [current, setCurrent] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [fullscreen, setFullscreen] = useState(false)

  useEffect(() => {
    let cancelled = false

    // nae:pptx-slides reads the pre-rendered .slides.json from userData/generated-files/ —
    // no Python spawning needed in the common case.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true)
    window.api
      .invoke('nae:pptx-slides', { fileId })
      .then((result) => {
        if (cancelled) return
        if (!result.ok) {
          setError(result.error ?? 'Failed to render slides')
          setLoading(false)
          return
        }
        setError(null)
        setSlides(result.data.slides)
        setCurrent(0)
        setLoading(false)
      })
      .catch((e) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Failed to render slides')
          setLoading(false)
        }
      })

    return () => {
      cancelled = true
    }
  }, [fileId])

  if (loading) {
    return (
      <div className="flex items-center justify-center h-40 text-text-muted">
        <Loader2 size={18} className="animate-spin mr-2" />
        <span className="text-sm">Rendering slides…</span>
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

  if (slides.length === 0) {
    return <div className="text-sm text-text-muted p-3">No slides found in this presentation.</div>
  }

  const slide = slides[current]
  const imgSrc = `data:image/svg+xml;base64,${slide.svg}`
  const total = slides.length

  const prev = () => setCurrent((c) => Math.max(0, c - 1))
  const next = () => setCurrent((c) => Math.min(total - 1, c + 1))

  const containerCls =
    'rounded-lg border border-black/10 dark:border-white/10 bg-black/[0.03] dark:bg-white/[0.03] overflow-hidden w-full'

  return (
    <>
      <div className={containerCls}>
        {/* Toolbar */}
        <div className="flex items-center justify-between px-3 py-1.5 border-b border-black/10 dark:border-white/10 bg-black/[0.03] dark:bg-white/[0.03] w-full">
          <div className="flex items-center gap-2">
            <button
              onClick={prev}
              disabled={current === 0}
              className="p-1 rounded hover:bg-surface-overlay disabled:opacity-30 transition-colors"
            >
              <ChevronLeft size={13} />
            </button>
            <span className="text-2xs font-mono text-black/50 dark:text-white/40 uppercase tracking-widest">
              Slide {current + 1} / {total}
            </span>
            <button
              onClick={next}
              disabled={current === total - 1}
              className="p-1 rounded hover:bg-surface-overlay disabled:opacity-30 transition-colors"
            >
              <ChevronRight size={13} />
            </button>
          </div>
          <button
            onClick={() => setFullscreen(true)}
            className="flex items-center gap-1 text-2xs text-black/50 dark:text-white/40 hover:text-black/80 dark:hover:text-white/70 transition-colors"
            title="Expand"
          >
            <Maximize2 size={10} />
            <span>Expand</span>
          </button>
        </div>

        {/* Slide image — 16:9 aspect ratio, view-only */}
        <div
          className="w-full flex items-center justify-center p-4"
          style={{ pointerEvents: 'none', userSelect: 'none' }}
        >
          <img
            src={imgSrc}
            alt={`Slide ${current + 1}`}
            className="w-full rounded-md shadow-md"
            style={{ aspectRatio: '16/9', objectFit: 'contain', maxHeight: 420 }}
            draggable={false}
          />
        </div>

        {/* Dot indicators */}
        {total <= 20 && (
          <div className="flex justify-center gap-1 pb-3 flex-wrap px-4">
            {slides.map((_, i) => (
              <button
                key={i}
                onClick={() => setCurrent(i)}
                className={`w-2 h-2 rounded-full transition-colors ${
                  i === current ? 'bg-accent-blue' : 'bg-surface-overlay hover:bg-border-default'
                }`}
                title={`Slide ${i + 1}`}
              />
            ))}
          </div>
        )}
      </div>

      {/* Expand modal — same pattern as PlotDisplay */}
      {fullscreen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-8 bg-black/75 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          tabIndex={-1}
          onClick={(e) => {
            if (e.target === e.currentTarget) setFullscreen(false)
          }}
          onKeyDown={(e) => e.key === 'Escape' && setFullscreen(false)}
        >
          <div
            className="flex flex-col rounded-xl overflow-hidden border border-black/15 dark:border-white/15 bg-white dark:bg-surface-sunken shadow-2xl"
            style={{ width: '94vw', maxWidth: '1400px', height: '92vh' }}
          >
            {/* Modal header */}
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-black/10 dark:border-white/10 bg-surface-overlay dark:bg-white/[0.04] shrink-0">
              <div className="flex items-center gap-3">
                <button
                  onClick={() => setCurrent((c) => Math.max(0, c - 1))}
                  disabled={current === 0}
                  className="p-1.5 rounded hover:bg-surface-overlay disabled:opacity-30 transition-colors"
                >
                  <ChevronLeft size={15} />
                </button>
                <span className="text-2xs font-mono text-black/50 dark:text-white/50 uppercase tracking-widest">
                  Slide {current + 1} of {total}
                </span>
                <button
                  onClick={() => setCurrent((c) => Math.min(total - 1, c + 1))}
                  disabled={current === total - 1}
                  className="p-1.5 rounded hover:bg-surface-overlay disabled:opacity-30 transition-colors"
                >
                  <ChevronRight size={15} />
                </button>
              </div>
              <button
                onClick={() => setFullscreen(false)}
                className="flex items-center gap-1.5 text-xs text-black/50 dark:text-white/50 hover:text-black/90 dark:hover:text-white/90 transition-colors"
              >
                <X size={13} /> Close
              </button>
            </div>
            {/* Modal body */}
            <div
              className="flex-1 overflow-hidden flex items-center justify-center p-6"
              style={{ pointerEvents: 'none', userSelect: 'none' }}
            >
              <img
                src={imgSrc}
                alt={`Slide ${current + 1} expanded`}
                className="max-w-full max-h-full object-contain rounded-lg"
                draggable={false}
              />
            </div>
          </div>
        </div>
      )}
    </>
  )
}
