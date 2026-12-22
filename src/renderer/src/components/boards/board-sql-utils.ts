/**
 * Shared SQL filter injection utilities — used by both BoardViewer (panel queries)
 * and BoardSQLEditor (preview execution).
 */

/** Sanitize a filter value for safe SQL embedding. Allows only safe characters. */
export function sanitizeFilterValue(raw: string): string {
  return raw.replaceAll(/[\\;'"*/-]/g, '').trim()
}

/** Handle date_range array filter — injects or appends a BETWEEN clause. */
function applyDateRangeFilter(sql: string, col: string, start: string, end: string): string {
  const safeCol = col.replace(/\W/g, '_')
  const s = sanitizeFilterValue(start)
  const e = sanitizeFilterValue(end)
  const placeholder = `{{filter:${col}}}`
  if (sql.includes(placeholder)) return sql.replaceAll(placeholder, `'${s}' AND '${e}'`)
  const clause = `"${safeCol}" BETWEEN '${s}' AND '${e}'`
  if (/\bWHERE\b/i.test(sql)) return sql.replace(/(\bWHERE\b)/i, `$1 ${clause} AND`)
  return sql.replace(/(\bGROUP BY\b|\bORDER BY\b|\bLIMIT\b|$)/i, ` WHERE ${clause} $1`)
}

/** Inject a scalar equality filter clause into SQL, handling WHERE presence. */
function injectScalarClause(sql: string, col: string, safeVal: string): string {
  const safeCol = col.replace(/\W/g, '_')
  const clause = `"${safeCol}" = '${safeVal}'`
  if (/\bWHERE\b/i.test(sql)) {
    return sql.replace(/(\bWHERE\b\s+)/i, `$1${clause} AND `)
  }
  const kwRegex = /\b(GROUP BY|ORDER BY|LIMIT)\b/i
  const kwMatch = kwRegex.exec(sql)
  if (kwMatch?.index !== undefined) {
    return sql.slice(0, kwMatch.index) + ` WHERE ${clause} ` + sql.slice(kwMatch.index)
  }
  return sql + ` WHERE ${clause}`
}

/**
 * Inject active filter values into SQL template placeholders and clean up residuals.
 * Remaining unset {{filter:xxx}} placeholders become NULL so optional-filter patterns
 * like `({{filter:col}} IS NULL OR col = {{filter:col}})` evaluate to TRUE (all rows).
 */
export function applyFiltersToSql(sql: string, filters: Record<string, unknown>): string {
  let result = sql
  for (const [col, val] of Object.entries(filters)) {
    if (val == null || val === '') continue
    if (Array.isArray(val)) {
      const [start, end] = val as [string | null, string | null]
      if (start && end) result = applyDateRangeFilter(result, col, start, end)
      continue
    }
    const safeVal = sanitizeFilterValue(`${val as string | number | boolean}`)
    const placeholder = `{{filter:${col}}}`
    if (result.includes(placeholder)) {
      result = result.replaceAll(placeholder, `'${safeVal}'`)
    } else {
      result = injectScalarClause(result, col, safeVal)
    }
  }
  // Unset placeholders → NULL (optional-filter idiom stays valid)
  result = result.replaceAll(/\{\{filter:[^}]+\}\}/g, 'NULL')
  result = result.replaceAll(/WHERE\s+(ORDER|GROUP|LIMIT|$)/gi, '$1')
  return result
}
