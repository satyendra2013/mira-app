import type { ReactNode } from 'react'
import { cn } from '../../lib/cn'

export interface TabItem<T extends string> {
  id: T
  label: ReactNode
  icon?: ReactNode
  count?: number
}

export interface TabsProps<T extends string> {
  items: TabItem<T>[]
  value: T
  onChange: (id: T) => void
  variant?: 'segmented' | 'underline'
  size?: 'sm' | 'md'
  className?: string
}

/** Segmented control or underline tab bar. */
export function Tabs<T extends string>({
  items,
  value,
  onChange,
  variant = 'segmented',
  size = 'md',
  className,
}: TabsProps<T>) {
  const segmented = variant === 'segmented'
  return (
    <div
      role="tablist"
      className={cn(
        'flex items-center',
        segmented
          ? 'gap-0.5 p-0.5 rounded-lg bg-surface-overlay border border-border-subtle'
          : 'gap-4 border-b border-border-subtle',
        className
      )}
    >
      {items.map((item) => {
        const active = item.id === value
        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            onClick={() => onChange(item.id)}
            className={cn(
              'inline-flex items-center gap-1.5 font-medium whitespace-nowrap transition-colors duration-fast',
              size === 'sm' ? 'text-xs' : 'text-sm',
              segmented
                ? cn(
                    'rounded-md',
                    size === 'sm' ? 'h-6 px-2' : 'h-7 px-3',
                    active
                      ? 'bg-surface-raised text-text-primary shadow-sm'
                      : 'text-text-muted hover:text-text-primary'
                  )
                : cn(
                    '-mb-px h-9 border-b-2',
                    active
                      ? 'border-accent text-text-primary'
                      : 'border-transparent text-text-muted hover:text-text-primary'
                  )
            )}
          >
            {item.icon}
            {item.label}
            {item.count !== undefined && (
              <span className="text-2xs tabular-nums text-text-muted">{item.count}</span>
            )}
          </button>
        )
      })}
    </div>
  )
}
