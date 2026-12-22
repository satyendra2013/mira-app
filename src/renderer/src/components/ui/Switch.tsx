import { cn } from '../../lib/cn'

export interface SwitchProps {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  size?: 'sm' | 'md'
  label?: string
  className?: string
}

/** Accessible on/off switch (role="switch"). */
export function Switch({
  checked,
  onChange,
  disabled,
  size = 'md',
  label,
  className,
}: SwitchProps) {
  const track = size === 'sm' ? 'w-7 h-4' : 'w-9 h-5'
  const thumb = size === 'sm' ? 'w-3 h-3' : 'w-4 h-4'
  const shift = size === 'sm' ? 'translate-x-3' : 'translate-x-4'
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex shrink-0 items-center rounded-full p-0.5 transition-colors duration-base',
        'disabled:opacity-40 disabled:cursor-not-allowed',
        checked ? 'bg-accent' : 'bg-border-muted',
        track,
        className
      )}
    >
      <span
        className={cn(
          'rounded-full bg-white shadow-sm transition-transform duration-base',
          thumb,
          checked ? shift : 'translate-x-0'
        )}
      />
    </button>
  )
}
