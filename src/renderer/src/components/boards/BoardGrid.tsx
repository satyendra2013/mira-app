/**
 * BoardGrid — Drag-and-resize panel layout using react-grid-layout.
 *
 * Wraps react-grid-layout with the WidthProvider HOC so it responds
 * to container resizes. Converts between MIRA's LayoutItem[] and
 * react-grid-layout's Layout[] format.
 */

import { useMemo, useCallback } from 'react'
import {
  Responsive,
  useContainerWidth,
  verticalCompactor,
  type LayoutItem as RGLLayoutItem,
  type ResponsiveLayouts,
} from 'react-grid-layout'
import type { LayoutItem, PanelSpec, BoardSource } from '../../../../shared/board-types'
import { BoardPanel } from './BoardPanel'

import 'react-grid-layout/css/styles.css'
import 'react-resizable/css/styles.css'

/** Breakpoint column counts matching plan §6.10 */
const BREAKPOINTS = { lg: 1200, md: 900, sm: 600, xs: 0 } as const
const COLS = { lg: 12, md: 8, sm: 6, xs: 4 } as const

const ROW_HEIGHT = 80
const MARGIN: [number, number] = [16, 16]

function panelDefaultWidth(type: string): number {
  if (type === 'kpi') return 3
  if (type === 'table') return 12
  return 6
}

/** Layout preset definitions */
export type LayoutPreset =
  | 'kpi-strip'
  | 'executive'
  | 'analytical'
  | 'detailed'
  | 'monitoring'
  | 'custom'

export interface LayoutPresetDef {
  id: LayoutPreset
  label: string
  description: string
}

export const LAYOUT_PRESETS: LayoutPresetDef[] = [
  { id: 'kpi-strip', label: 'KPI Strip', description: 'Top-row KPIs only' },
  { id: 'executive', label: 'Executive', description: 'KPIs + one hero chart' },
  { id: 'analytical', label: 'Analytical', description: 'KPIs + 2×2 chart grid' },
  { id: 'detailed', label: 'Detailed', description: 'KPIs + charts + data table' },
  { id: 'monitoring', label: 'Monitoring', description: 'Grid of compact panels' },
  { id: 'custom', label: 'Custom', description: 'Your own arrangement' },
]

/** Generate a layout for the given panels based on a preset. */
export function generatePresetLayout(panels: PanelSpec[], preset: LayoutPreset): LayoutItem[] {
  switch (preset) {
    case 'kpi-strip':
      return layoutKpiStrip(panels)
    case 'executive':
      return layoutExecutive(panels)
    case 'analytical':
      return layoutAnalytical(panels)
    case 'detailed':
      return layoutDetailed(panels)
    case 'monitoring':
      return layoutMonitoring(panels)
    default:
      return layoutDetailed(panels)
  }
}

interface BoardGridProps {
  readonly panels: PanelSpec[]
  readonly layout: LayoutItem[]
  readonly panelData: Record<string, { columns: string[]; rows: unknown[][] }>
  readonly boardId: string
  readonly sources: BoardSource[]
  readonly activeFilters?: Record<string, unknown>
  readonly isEditing?: boolean
  readonly onLayoutChange?: (layout: LayoutItem[]) => void
  readonly onPanelUpdate?: (panelId: string, query: string, manuallyEdited: boolean) => void
}

export function BoardGrid({
  panels,
  layout,
  panelData,
  boardId,
  sources,
  activeFilters,
  isEditing = false,
  onLayoutChange,
  onPanelUpdate,
}: BoardGridProps): JSX.Element {
  // ── View mode: respect saved layout positions ─────────────────────────────
  if (!isEditing) {
    // Build a lookup from panelId → layout item
    const layoutMap = new Map(layout.map((li) => [li.panelId, li]))

    // Sort panels by their saved position (y first, then x); fall back to type-based order
    // if no layout has been saved yet
    const hasLayout = layout.length > 0
    const sorted = hasLayout
      ? [...panels].sort((a, b) => {
          const la = layoutMap.get(a.id)
          const lb = layoutMap.get(b.id)
          const ay = la?.y ?? 999
          const by_ = lb?.y ?? 999
          if (ay !== by_) return ay - by_
          return (la?.x ?? 0) - (lb?.x ?? 0)
        })
      : [
          ...panels.filter((p) => p.type === 'kpi'),
          ...panels.filter((p) => p.type !== 'kpi' && p.type !== 'table' && p.type !== 'markdown'),
          ...panels.filter((p) => p.type === 'table' || p.type === 'markdown'),
        ]

    // Group sorted panels into rows by their y coordinate (or default groups)
    // Each row is rendered as a 12-column CSS grid so column widths from layout are respected
    interface ViewRow {
      y: number
      panels: PanelSpec[]
    }

    const rows: ViewRow[] = []
    if (hasLayout) {
      // Group by y-coordinate bands
      const yGroups = new Map<number, PanelSpec[]>()
      for (const p of sorted) {
        const y = layoutMap.get(p.id)?.y ?? 0
        const existing = yGroups.get(y) ?? []
        existing.push(p)
        yGroups.set(y, existing)
      }
      for (const [y, ps] of [...yGroups.entries()].sort((a, b) => a[0] - b[0])) {
        rows.push({ y, panels: ps })
      }
    } else {
      // No saved layout — one-row-per-panel (default ordering, type-based)
      for (const p of sorted) rows.push({ y: 0, panels: [p] })
    }

    // Height by panel type
    const panelHeight = (p: PanelSpec): number => {
      if (p.type === 'kpi') return 120
      if (p.type === 'table') return 360
      if (p.type === 'markdown') return 320
      return 340
    }

    // Column span: use saved w (out of 12) or sensible defaults
    const colSpan = (p: PanelSpec): number => {
      const w = layoutMap.get(p.id)?.w
      if (w) return w
      if (p.type === 'kpi') return 3
      if (p.type === 'table' || p.type === 'markdown') return 12
      return 6
    }

    return (
      <div className="flex flex-col gap-4 p-4 overflow-auto h-full">
        {rows.map((row) => (
          <div
            key={row.y}
            className="grid gap-4"
            style={{ gridTemplateColumns: 'repeat(12, 1fr)' }}
          >
            {row.panels.map((panel) => (
              <div
                key={panel.id}
                style={{
                  gridColumn: `span ${colSpan(panel)}`,
                  height: panelHeight(panel),
                  minHeight: panel.type === 'markdown' ? 280 : undefined,
                }}
              >
                <BoardPanel
                  panel={panel}
                  data={panelData[panel.id]}
                  boardId={boardId}
                  sources={sources}
                  activeFilters={activeFilters}
                  onPanelUpdate={onPanelUpdate}
                />
              </div>
            ))}
          </div>
        ))}
      </div>
    )
  }

  // ── Edit mode: react-grid-layout for drag/resize ───────────────────────────
  return (
    <BoardGridEditable
      panels={panels}
      layout={layout}
      panelData={panelData}
      boardId={boardId}
      sources={sources}
      activeFilters={activeFilters}
      onLayoutChange={onLayoutChange}
      onPanelUpdate={onPanelUpdate}
    />
  )
}

function BoardGridEditable({
  panels,
  layout,
  panelData,
  boardId,
  sources,
  activeFilters,
  onLayoutChange,
  onPanelUpdate,
}: Omit<BoardGridProps, 'isEditing'>): JSX.Element {
  const { width, containerRef } = useContainerWidth()

  // Convert MIRA LayoutItem[] → react-grid-layout Layout[]
  const rglLayouts = useMemo((): ResponsiveLayouts => {
    const items: RGLLayoutItem[] = layout.map((li) => ({
      i: li.panelId,
      x: li.x,
      y: li.y,
      w: li.w,
      h: Math.max(li.h, li.h), // keep as-is; edit mode shows AI heights
      minW: 2,
      minH: 1,
      static: false,
    }))

    // For panels without a layout entry, auto-place them
    for (const panel of panels) {
      if (!items.some((l) => l.i === panel.id)) {
        const lastY = items.length > 0 ? Math.max(...items.map((l) => l.y + l.h)) : 0
        const w = panelDefaultWidth(panel.type)
        items.push({
          i: panel.id,
          x: 0,
          y: lastY,
          w,
          h: panel.type === 'kpi' ? 1 : 2,
          minW: 2,
          minH: 1,
          static: false,
        })
      }
    }

    // Same layout for all breakpoints — RGL handles column shrinking
    return { lg: items, md: items, sm: items, xs: items }
  }, [layout, panels])

  const handleLayoutChange = useCallback(
    (currentLayout: readonly RGLLayoutItem[]) => {
      if (!onLayoutChange) return
      const updated: LayoutItem[] = currentLayout.map((l) => ({
        panelId: l.i,
        x: l.x,
        y: l.y,
        w: l.w,
        h: l.h,
      }))
      onLayoutChange(updated)
    },
    [onLayoutChange]
  )

  return (
    <div
      ref={containerRef as React.Ref<HTMLDivElement>}
      className="board-grid-container overflow-auto h-full w-full"
    >
      {width > 0 && (
        <Responsive
          className="board-grid"
          width={width}
          layouts={rglLayouts}
          breakpoints={BREAKPOINTS}
          cols={COLS}
          rowHeight={ROW_HEIGHT}
          margin={MARGIN}
          dragConfig={{ enabled: true, handle: '.board-panel-drag-handle' }}
          resizeConfig={{ enabled: true }}
          compactor={verticalCompactor}
          onLayoutChange={handleLayoutChange}
        >
          {panels.map((panel) => (
            <div key={panel.id} className="h-full overflow-hidden">
              <BoardPanel
                panel={panel}
                data={panelData[panel.id]}
                boardId={boardId}
                sources={sources}
                activeFilters={activeFilters}
                onPanelUpdate={onPanelUpdate}
              />
            </div>
          ))}
        </Responsive>
      )}
    </div>
  )
}

// ─── Preset Layout Generators ────────────────────────────────────────────────

function layoutKpiStrip(panels: PanelSpec[]): LayoutItem[] {
  let x = 0
  return panels.map((p) => {
    const item: LayoutItem = { panelId: p.id, x, y: 0, w: 3, h: 1 }
    x = (x + 3) % 12
    return item
  })
}

function layoutExecutive(panels: PanelSpec[]): LayoutItem[] {
  const result: LayoutItem[] = []
  let x = 0
  let y = 0

  // KPIs in first row
  const kpis = panels.filter((p) => p.type === 'kpi')
  const charts = panels.filter((p) => p.type !== 'kpi' && p.type !== 'table')
  const rest = panels.filter((p) => p.type === 'table')

  for (const p of kpis) {
    result.push({ panelId: p.id, x, y: 0, w: 3, h: 1 })
    x += 3
  }
  y = kpis.length > 0 ? 1 : 0

  // First chart full-width hero
  if (charts.length > 0) {
    result.push({ panelId: charts[0].id, x: 0, y, w: 12, h: 3 })
    y += 3
  }

  // Remaining charts side-by-side
  x = 0
  for (const p of charts.slice(1)) {
    result.push({ panelId: p.id, x, y, w: 6, h: 2 })
    x += 6
    if (x >= 12) {
      x = 0
      y += 2
    }
  }

  // Tables full width
  for (const p of rest) {
    if (x > 0) {
      x = 0
      y += 2
    }
    result.push({ panelId: p.id, x: 0, y, w: 12, h: 2 })
    y += 2
  }

  return result
}

function layoutAnalytical(panels: PanelSpec[]): LayoutItem[] {
  const result: LayoutItem[] = []
  let x = 0
  let y = 0

  const kpis = panels.filter((p) => p.type === 'kpi')
  const others = panels.filter((p) => p.type !== 'kpi')

  for (const p of kpis) {
    result.push({ panelId: p.id, x, y: 0, w: 3, h: 1 })
    x += 3
  }
  y = kpis.length > 0 ? 1 : 0
  x = 0

  // 2×2 grid for charts (6 cols each)
  for (const p of others) {
    const w = p.type === 'table' ? 12 : 6
    const h = 2
    if (x + w > 12) {
      x = 0
      y += 2
    }
    result.push({ panelId: p.id, x, y, w, h })
    x += w
  }

  return result
}

function layoutDetailed(panels: PanelSpec[]): LayoutItem[] {
  const result: LayoutItem[] = []
  let x = 0
  let y = 0

  for (const p of panels) {
    const w = panelDefaultWidth(p.type)
    const h = p.type === 'kpi' ? 1 : 2
    if (x + w > 12) {
      x = 0
      y += h
    }
    result.push({ panelId: p.id, x, y, w, h })
    x += w
  }

  return result
}

function layoutMonitoring(panels: PanelSpec[]): LayoutItem[] {
  let x = 0
  let y = 0
  return panels.map((p) => {
    if (x + 4 > 12) {
      x = 0
      y += 2
    }
    const item: LayoutItem = { panelId: p.id, x, y, w: 4, h: 2 }
    x += 4
    return item
  })
}
