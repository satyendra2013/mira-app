/**
 * BoardFilters — interactive global filter bar for boards.
 * Renders filter dropdowns/inputs based on the board's globalFilters spec.
 */

import { useState, useEffect, useCallback, useRef } from 'react'
import { clsx } from 'clsx'
import { Filter, X } from 'lucide-react'
import type { FilterSpec, BoardSource } from '../../../../shared/board-types'
import { useBoardStore } from '../../store/boardStore'

function strVal(v: unknown): string {
  if (v == null || typeof v === 'object') return ''
  return `${v as string | number | boolean}`
}

interface BoardFiltersProps {
  boardId: string
  filters: FilterSpec[]
  sources: BoardSource[]
  activeFilters: Record<string, unknown>
  onFilterChange: (filters: Record<string, unknown>) => void
}

export function BoardFilters({
  boardId,
  filters,
  sources,
  activeFilters,
  onFilterChange,
}: Readonly<BoardFiltersProps>): JSX.Element | null {
  const [filterValues, setFilterValues] = useState<Record<string, unknown>>(activeFilters)
  const [distinctValues, setDistinctValues] = useState<Record<string, string[]>>({})
  const { queryCache } = useBoardStore()
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Debounced filter change — waits 300ms before applying
  const debouncedFilterChange = useCallback(
    (updated: Record<string, unknown>) => {
      if (debounceTimer.current) clearTimeout(debounceTimer.current)
      debounceTimer.current = setTimeout(() => {
        onFilterChange(updated)
      }, 300)
    },
    [onFilterChange]
  )

  // Load distinct values for select-type filters
  const loadDistinctValues = useCallback(async () => {
    if (sources.length === 0) return
    const newDistinct: Record<string, string[]> = {}
    for (const filter of filters) {
      if (filter.type === 'select') {
        // Use the actual source alias from the board's sources list; fall back to filter.sourceAlias
        const source =
          sources.find((s) => s.alias === filter.sourceAlias || sources.length === 1) ?? sources[0]
        if (!source) continue
        const tbl = `src_${boardId.replaceAll(/\W/g, '_')}_${source.alias.replaceAll(/\W/g, '_')}`
        const safeCol = filter.column.replaceAll('"', '').replaceAll(/\W/g, '_')
        try {
          const result = await queryCache(
            boardId,
            `SELECT DISTINCT "${safeCol}" FROM "${tbl}" WHERE "${safeCol}" IS NOT NULL ORDER BY "${safeCol}" LIMIT 200`
          )
          if (result) {
            newDistinct[filter.column] = result.rows
              .map((r) => {
                const v = r[0]
                return v == null || typeof v === 'object' ? '' : `${v as string | number | boolean}`
              })
              .filter(Boolean)
          }
        } catch {
          /* skip */
        }
      }
    }
    setDistinctValues(newDistinct)
  }, [boardId, filters, sources, queryCache])

  useEffect(() => {
    loadDistinctValues()
  }, [loadDistinctValues])

  if (filters.length === 0) return null

  const handleChange = (column: string, value: unknown): void => {
    const updated = { ...filterValues, [column]: value }
    setFilterValues(updated)
    debouncedFilterChange(updated)
  }

  const clearFilters = (): void => {
    const cleared: Record<string, unknown> = {}
    for (const filter of filters) {
      cleared[filter.column] = filter.defaultValue ?? null
    }
    setFilterValues(cleared)
    onFilterChange(cleared)
  }

  const hasActiveFilters = Object.values(filterValues).some(
    (v) => v !== null && v !== undefined && v !== ''
  )

  function renderFilterControl(filter: FilterSpec): JSX.Element | null {
    if (filter.type === 'select') {
      return (
        <select
          className="rounded border border-border-subtle bg-surface-base px-2 py-1 text-xs text-text-primary focus:border-accent-blue focus:outline-none"
          value={strVal(filterValues[filter.column])}
          onChange={(e) => handleChange(filter.column, e.target.value || null)}
        >
          <option value="">All</option>
          {(distinctValues[filter.column] ?? []).map((val) => (
            <option key={val} value={val}>
              {val}
            </option>
          ))}
        </select>
      )
    }
    if (filter.type === 'search') {
      return (
        <input
          type="text"
          className="w-32 rounded border border-border-subtle bg-surface-base px-2 py-1 text-xs text-text-primary placeholder:text-text-muted focus:border-accent-blue focus:outline-none"
          placeholder="Search..."
          value={strVal(filterValues[filter.column])}
          onChange={(e) => handleChange(filter.column, e.target.value || null)}
        />
      )
    }
    if (filter.type === 'range') {
      const rangeVal = filterValues[filter.column] as [number | null, number | null] | undefined
      return (
        <div className="flex items-center gap-1">
          <input
            type="number"
            className="w-20 rounded border border-border-subtle bg-surface-base px-2 py-1 text-xs text-text-primary focus:border-accent-blue focus:outline-none"
            placeholder="Min"
            value={rangeVal?.[0] ?? ''}
            onChange={(e) =>
              handleChange(filter.column, [
                e.target.value ? Number(e.target.value) : null,
                rangeVal?.[1] ?? null,
              ])
            }
          />
          <span className="text-xs text-text-muted">–</span>
          <input
            type="number"
            className="w-20 rounded border border-border-subtle bg-surface-base px-2 py-1 text-xs text-text-primary focus:border-accent-blue focus:outline-none"
            placeholder="Max"
            value={rangeVal?.[1] ?? ''}
            onChange={(e) =>
              handleChange(filter.column, [
                rangeVal?.[0] ?? null,
                e.target.value ? Number(e.target.value) : null,
              ])
            }
          />
        </div>
      )
    }
    if (filter.type === 'date_range') {
      const dateVal = filterValues[filter.column] as [string, string] | undefined
      return (
        <div className="flex items-center gap-1">
          <input
            type="date"
            className="rounded border border-border-subtle bg-surface-base px-2 py-1 text-xs text-text-primary focus:border-accent-blue focus:outline-none"
            value={dateVal?.[0] ?? ''}
            onChange={(e) => handleChange(filter.column, [e.target.value, dateVal?.[1] ?? ''])}
          />
          <span className="text-xs text-text-muted">to</span>
          <input
            type="date"
            className="rounded border border-border-subtle bg-surface-base px-2 py-1 text-xs text-text-primary focus:border-accent-blue focus:outline-none"
            value={dateVal?.[1] ?? ''}
            onChange={(e) => handleChange(filter.column, [dateVal?.[0] ?? '', e.target.value])}
          />
        </div>
      )
    }
    return null
  }

  return (
    <div className="flex items-center flex-wrap gap-3 border-b border-border-subtle bg-surface-raised px-4 py-2.5">
      <div className="flex items-center gap-1.5 text-xs font-medium text-text-secondary shrink-0">
        <Filter className="h-3 w-3 text-accent-blue" />
        <span>Filters</span>
      </div>

      <div className="w-px h-4 bg-border-subtle shrink-0" />

      {filters.map((filter) => {
        const isActive =
          filterValues[filter.column] != null &&
          filterValues[filter.column] !== '' &&
          !(
            Array.isArray(filterValues[filter.column]) &&
            (filterValues[filter.column] as unknown[]).every((v) => !v)
          )
        return (
          <div key={filter.column} className="flex items-center gap-1.5">
            <label
              className={clsx(
                'text-xs font-medium capitalize',
                isActive ? 'text-accent-blue' : 'text-text-secondary'
              )}
            >
              {filter.column.replaceAll('_', ' ')}:
            </label>
            <div className={clsx(isActive && 'ring-1 ring-accent-blue/50 rounded')}>
              {renderFilterControl(filter)}
            </div>
          </div>
        )
      })}

      {hasActiveFilters && (
        <button
          className="ml-auto flex items-center gap-1 rounded px-2 py-1 text-xs text-text-muted transition-colors hover:bg-surface-base hover:text-text-secondary"
          onClick={clearFilters}
        >
          <X className="h-3 w-3" />
          Clear all
        </button>
      )}
    </div>
  )
}
