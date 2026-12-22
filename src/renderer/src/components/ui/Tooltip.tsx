import type { ReactNode } from 'react'
import * as RadixTooltip from '@radix-ui/react-tooltip'
import { cn } from '../../lib/cn'

export const TooltipProvider = RadixTooltip.Provider

export interface TooltipProps {
  content: ReactNode
  children: ReactNode
  side?: 'top' | 'right' | 'bottom' | 'left'
  shortcut?: string
  className?: string
}

/** Hover/focus tooltip. Requires a `TooltipProvider` higher in the tree. */
export function Tooltip({ content, children, side = 'top', shortcut, className }: TooltipProps) {
  return (
    <RadixTooltip.Root>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          side={side}
          sideOffset={6}
          className={cn(
            'z-[100] flex items-center gap-2 rounded-md bg-surface-elevated px-2 py-1 text-xs text-text-primary',
            'shadow-popover animate-fade-in select-none',
            className
          )}
        >
          {content}
          {shortcut && <span className="text-text-muted font-mono text-2xs">{shortcut}</span>}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  )
}
