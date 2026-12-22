import type { HTMLAttributes, ReactNode } from 'react'
import { cn } from '../../lib/cn'

export type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'purple'

const tones: Record<Tone, string> = {
  neutral: 'bg-surface-overlay text-text-secondary border-border-subtle',
  accent: 'bg-accent/10 text-accent border-accent/20',
  success: 'bg-accent-green/10 text-accent-green border-accent-green/20',
  warning: 'bg-accent-orange/10 text-accent-orange border-accent-orange/20',
  danger: 'bg-accent-red/10 text-accent-red border-accent-red/20',
  purple: 'bg-accent-purple/10 text-accent-purple border-accent-purple/20',
}

const dots: Record<Tone, string> = {
  neutral: 'bg-text-muted',
  accent: 'bg-accent',
  success: 'bg-accent-green',
  warning: 'bg-accent-orange',
  danger: 'bg-accent-red',
  purple: 'bg-accent-purple',
}

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  tone?: Tone
  dot?: boolean
  icon?: ReactNode
}

export function Badge({ tone = 'neutral', dot, icon, className, children, ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 h-5 px-1.5 rounded-md border text-2xs font-medium whitespace-nowrap',
        tones[tone],
        className
      )}
      {...props}
    >
      {dot && <span className={cn('w-1.5 h-1.5 rounded-full', dots[tone])} />}
      {icon}
      {children}
    </span>
  )
}

/** Small status dot, optionally pulsing. */
export function StatusDot({
  tone = 'neutral',
  pulse,
  className,
}: {
  tone?: Tone
  pulse?: boolean
  className?: string
}) {
  return (
    <span className={cn('relative inline-flex w-2 h-2 shrink-0', className)}>
      {pulse && (
        <span className={cn('absolute inset-0 rounded-full opacity-60 animate-ping', dots[tone])} />
      )}
      <span className={cn('relative w-2 h-2 rounded-full', dots[tone])} />
    </span>
  )
}

export type LogLevel = 'debug' | 'info' | 'warn' | 'warning' | 'error' | 'success'

const levelTone: Record<LogLevel, Tone> = {
  debug: 'neutral',
  info: 'accent',
  warn: 'warning',
  warning: 'warning',
  error: 'danger',
  success: 'success',
}

/** Uppercase log-level pill for log and activity views. */
export function LevelBadge({ level, className }: { level: string; className?: string }) {
  const key = level.toLowerCase() as LogLevel
  return (
    <Badge tone={levelTone[key] ?? 'neutral'} className={cn('font-mono uppercase', className)}>
      {key === 'warning' ? 'warn' : key}
    </Badge>
  )
}
