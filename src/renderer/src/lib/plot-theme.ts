/**
 * Plotly needs concrete colour strings, so read the current design tokens
 * (RGB channel vars `--c-*` in globals.css) at render time.
 */
export function tokenColor(name: string, alpha = 1, fallback = 'rgba(128,128,128,1)'): string {
  if (typeof document === 'undefined') return fallback
  const raw = getComputedStyle(document.documentElement).getPropertyValue(`--c-${name}`).trim()
  if (!raw) return fallback
  return `rgba(${raw.split(/\s+/).join(',')},${alpha})`
}

export interface PlotTheme {
  font: string
  muted: string
  grid: string
  axis: string
  surface: string
  sunken: string
  accent: string
  accentFill: string
  colorway: string[]
}

/** Categorical palette: brand accents first, then distinct extras. */
const EXTRA_SERIES = ['#06b6d4', '#ec4899', '#84cc16', '#f97316', '#6366f1', '#14b8a6', '#eab308']

export function getPlotTheme(): PlotTheme {
  return {
    font: tokenColor('text-secondary'),
    muted: tokenColor('text-muted'),
    grid: tokenColor('tint', 0.07),
    axis: tokenColor('tint', 0.16),
    surface: tokenColor('surface-raised'),
    sunken: tokenColor('surface-sunken'),
    accent: tokenColor('accent-blue'),
    accentFill: tokenColor('accent-blue', 0.15),
    colorway: [
      tokenColor('accent-blue'),
      tokenColor('accent-green'),
      tokenColor('accent-orange'),
      tokenColor('accent-red'),
      tokenColor('accent-purple'),
      ...EXTRA_SERIES,
    ],
  }
}
