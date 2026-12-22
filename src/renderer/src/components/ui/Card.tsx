import type { HTMLAttributes, ReactNode } from 'react'
import { cn } from '../../lib/cn'

export function Card({
  className,
  interactive,
  ...props
}: HTMLAttributes<HTMLDivElement> & { interactive?: boolean }) {
  return (
    <div
      className={cn(
        'rounded-xl border border-border-subtle bg-surface-raised',
        interactive &&
          'transition-colors duration-fast hover:border-border-default hover:bg-surface-hover cursor-pointer',
        className
      )}
      {...props}
    />
  )
}

export function Kbd({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <kbd
      className={cn(
        'inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1 rounded border border-border-default',
        'bg-surface-overlay text-2xs font-sans font-medium text-text-muted',
        className
      )}
    >
      {children}
    </kbd>
  )
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('shimmer rounded-md bg-surface-overlay', className)} />
}

export function Divider({ className }: { className?: string }) {
  return <div className={cn('h-px bg-border-subtle', className)} />
}

export interface EmptyStateProps {
  icon?: ReactNode
  title: string
  description?: ReactNode
  action?: ReactNode
  className?: string
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center text-center gap-3 px-6 py-12',
        className
      )}
    >
      {icon && (
        <div className="flex items-center justify-center w-12 h-12 rounded-xl border border-border-subtle bg-surface-raised text-text-muted">
          {icon}
        </div>
      )}
      <div className="space-y-1 max-w-sm">
        <p className="text-sm font-medium text-text-primary">{title}</p>
        {description && <p className="text-xs text-text-muted leading-relaxed">{description}</p>}
      </div>
      {action}
    </div>
  )
}

export interface SectionHeaderProps {
  title: ReactNode
  description?: ReactNode
  icon?: ReactNode
  actions?: ReactNode
  className?: string
}

/** Page/section heading with optional description and trailing actions. */
export function SectionHeader({
  title,
  description,
  icon,
  actions,
  className,
}: SectionHeaderProps) {
  return (
    <div className={cn('flex items-start justify-between gap-4', className)}>
      <div className="flex items-start gap-3 min-w-0">
        {icon && (
          <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-accent/10 text-accent shrink-0">
            {icon}
          </div>
        )}
        <div className="min-w-0">
          <h2 className="text-md font-semibold text-text-primary tracking-tight">{title}</h2>
          {description && (
            <p className="text-xs text-text-muted mt-0.5 leading-relaxed">{description}</p>
          )}
        </div>
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  )
}

export interface SettingRowProps {
  label: ReactNode
  description?: ReactNode
  children?: ReactNode
  className?: string
  /** Stack control under the label (for wide inputs). */
  stacked?: boolean
}

/** Label + description on the left, control on the right. */
export function SettingRow({ label, description, children, className, stacked }: SettingRowProps) {
  return (
    <div
      className={cn(
        'py-3.5 border-b border-border-subtle last:border-0',
        stacked ? 'space-y-2' : 'flex items-center justify-between gap-6',
        className
      )}
    >
      <div className="min-w-0 flex-1">
        <div className="text-sm font-medium text-text-primary">{label}</div>
        {description && (
          <div className="text-xs text-text-muted mt-0.5 leading-relaxed">{description}</div>
        )}
      </div>
      {children && <div className={cn(!stacked && 'shrink-0')}>{children}</div>}
    </div>
  )
}
