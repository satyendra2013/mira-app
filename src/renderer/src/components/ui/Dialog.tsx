import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { X } from 'lucide-react'
import { cn } from '../../lib/cn'
import { IconButton } from './Button'

export interface DialogProps {
  open: boolean
  onClose: () => void
  title?: ReactNode
  description?: ReactNode
  icon?: ReactNode
  footer?: ReactNode
  children?: ReactNode
  size?: 'sm' | 'md' | 'lg' | 'xl'
  className?: string
  /** Close when clicking the backdrop (default true). */
  dismissible?: boolean
}

const widths = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-2xl', xl: 'max-w-4xl' }

/** Centered modal with backdrop, Escape-to-close and focus restore. */
export function Dialog({
  open,
  onClose,
  title,
  description,
  icon,
  footer,
  children,
  size = 'md',
  className,
  dismissible = true,
}: DialogProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  useLayoutEffect(() => {
    onCloseRef.current = onClose
  })

  // Depends on `open` only so inline `onClose` callbacks don't steal focus on re-render
  useEffect(() => {
    if (!open) return
    const previouslyFocused = document.activeElement as HTMLElement | null
    panelRef.current?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        onCloseRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      previouslyFocused?.focus?.()
    }
  }, [open])

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 flex items-center justify-center p-6"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
        >
          <div
            className="absolute inset-0 bg-surface-base/70 backdrop-blur-sm"
            onClick={dismissible ? onClose : undefined}
          />
          <motion.div
            ref={panelRef}
            role="dialog"
            aria-modal="true"
            tabIndex={-1}
            initial={{ opacity: 0, scale: 0.98, y: 6 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.98, y: 6 }}
            transition={{ duration: 0.18, ease: [0.2, 0, 0, 1] }}
            className={cn(
              'relative w-full flex flex-col max-h-[85vh] rounded-2xl bg-surface-elevated shadow-dialog outline-none',
              widths[size],
              className
            )}
          >
            {(title || description) && (
              <div className="flex items-start gap-3 px-5 pt-5 pb-3">
                {icon && (
                  <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-accent/10 text-accent shrink-0">
                    {icon}
                  </div>
                )}
                <div className="flex-1 min-w-0">
                  {title && <h2 className="text-md font-semibold text-text-primary">{title}</h2>}
                  {description && (
                    <p className="text-xs text-text-muted mt-0.5 leading-relaxed">{description}</p>
                  )}
                </div>
                <IconButton label="Close" onClick={onClose} className="-mr-1.5 -mt-1">
                  <X size={16} />
                </IconButton>
              </div>
            )}
            <div className="flex-1 min-h-0 overflow-y-auto px-5 pb-5">{children}</div>
            {footer && (
              <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-border-subtle">
                {footer}
              </div>
            )}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
