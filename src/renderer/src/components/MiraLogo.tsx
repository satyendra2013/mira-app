/**
 * MiraLogo – canonical brand mark used across the app.
 *
 * Sizes:
 *   xs  – 24 × 24  (sidebar full-width header)
 *   sm  – 28 × 28  (sidebar collapsed rail)
 *   md  – 40 × 40  (general medium use)
 *   lg  – 80 × 80  (splash screen)
 */

interface MiraLogoProps {
  size?: 'xs' | 'sm' | 'md' | 'lg'
  className?: string
}

const sizeMap = {
  xs: {
    container: 'w-6 h-6 rounded-md',
    text: 'text-2xs',
    shadow: '',
  },
  sm: {
    container: 'w-7 h-7 rounded-lg',
    text: 'text-sm',
    shadow: '',
  },
  md: {
    container: 'w-10 h-10 rounded-xl',
    text: 'text-xl',
    shadow: 'shadow-md shadow-accent/20',
  },
  lg: {
    container: 'w-20 h-20 rounded-2xl',
    text: 'text-3xl',
    shadow: 'shadow-xl shadow-accent/25',
  },
}

export function MiraLogo({ size = 'lg', className = '' }: Readonly<MiraLogoProps>) {
  const s = sizeMap[size]

  return (
    <div
      className={[
        'relative flex items-center justify-center shrink-0',
        'bg-accent',
        s.container,
        s.shadow,
        className,
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <span className={`font-bold text-white tracking-tight select-none leading-none ${s.text}`}>
        M
      </span>
    </div>
  )
}
