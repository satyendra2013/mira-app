import { nativeTheme } from 'electron'
import type { Theme } from '../shared/types'

/** Window background colours — must match `--c-surface-base` in globals.css. */
const WINDOW_BG = { dark: '#0a101c', light: '#f7f8fa' } as const

/**
 * Sync Electron's native theme with the user's preference so native chrome,
 * `prefers-color-scheme` and the pre-paint window background all agree.
 */
export function applyNativeTheme(theme: Theme | undefined): void {
  nativeTheme.themeSource = theme === 'dark' || theme === 'light' ? theme : 'system'
}

export function windowBackgroundColor(): string {
  return nativeTheme.shouldUseDarkColors ? WINDOW_BG.dark : WINDOW_BG.light
}
