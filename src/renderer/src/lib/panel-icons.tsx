import {
  ChartArea,
  ChartBarStacked,
  ChartCandlestick,
  ChartColumn,
  ChartColumnIncreasing,
  ChartLine,
  ChartPie,
  ChartScatter,
  Donut,
  FileText,
  Filter,
  Grid3x3,
  Table2,
  TrendingUp,
  type LucideIcon,
} from 'lucide-react'

/** Board panel type → lucide icon. Unknown types fall back to `ChartColumn`. */
const PANEL_TYPE_ICONS: Record<string, LucideIcon> = {
  kpi: TrendingUp,
  line: ChartLine,
  bar: ChartColumn,
  pie: ChartPie,
  donut: Donut,
  scatter: ChartScatter,
  table: Table2,
  area: ChartArea,
  heatmap: Grid3x3,
  markdown: FileText,
  funnel: Filter,
  histogram: ChartColumnIncreasing,
  box: ChartCandlestick,
  waterfall: ChartBarStacked,
}

export function PanelTypeIcon({
  type,
  size = 16,
  className,
}: {
  type: string
  size?: number
  className?: string
}): JSX.Element {
  const Icon = PANEL_TYPE_ICONS[type] ?? ChartColumn
  return <Icon size={size} className={className} aria-hidden="true" />
}
