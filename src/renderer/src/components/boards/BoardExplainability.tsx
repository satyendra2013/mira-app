/**
 * BoardExplainability — panel showing reasoning traces, SQL queries,
 * data slices, and confidence for board panels and Q&A answers.
 */

import { useState } from 'react'
import { ChevronDown, ChevronRight, Code, Database, Brain, Target, Copy, Check } from 'lucide-react'

interface ExplainabilityData {
  /** Why this chart type / answer was chosen */
  reasoning?: string
  /** SQL queries executed */
  queries?: string[]
  /** Number of rows analyzed */
  rowsAnalyzed?: number
  /** Data sources used */
  sourcesUsed?: string[]
  /** Confidence level */
  confidence?: 'high' | 'medium' | 'low'
  /** Key insights auto-detected */
  insights?: string[]
  /** Step-by-step reasoning chain */
  steps?: string[]
}

interface BoardExplainabilityProps {
  data: ExplainabilityData
  title?: string
  compact?: boolean
}

export function BoardExplainability({
  data,
  title = 'Explainability',
  compact = false,
}: BoardExplainabilityProps): JSX.Element {
  const [expanded, setExpanded] = useState(!compact)
  const [expandedSections, setExpandedSections] = useState<Set<string>>(new Set())
  const [copiedIdx, setCopiedIdx] = useState<number | null>(null)

  const toggleSection = (key: string): void => {
    setExpandedSections((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const copySQL = (sql: string, idx: number): void => {
    navigator.clipboard.writeText(sql)
    setCopiedIdx(idx)
    setTimeout(() => setCopiedIdx(null), 2000)
  }

  const confidenceColor =
    data.confidence === 'high'
      ? 'text-accent-green'
      : data.confidence === 'medium'
        ? 'text-accent-orange'
        : 'text-accent-red'

  if (compact && !expanded) {
    return (
      <button
        onClick={() => setExpanded(true)}
        className="flex items-center gap-1 text-2xs text-text-muted hover:text-accent-blue transition-colors"
      >
        <Brain size={12} /> {title}
        <ChevronRight size={12} />
      </button>
    )
  }

  return (
    <div className="border border-border-subtle rounded-lg bg-surface-raised overflow-hidden">
      {/* Header */}
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full px-3 py-2 flex items-center justify-between text-xs font-medium text-text-primary hover:bg-surface-hover transition-colors duration-fast"
      >
        <span className="flex items-center gap-1.5">
          <Brain size={14} className="text-text-muted" />
          {title}
        </span>
        {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      </button>

      {expanded && (
        <div className="px-3 pb-3 space-y-3 text-xs">
          {/* Summary stats */}
          <div className="flex items-center gap-3 text-xs text-text-muted tabular-nums">
            {data.steps && (
              <span className="flex items-center gap-1">
                <Brain size={12} /> {data.steps.length} steps
              </span>
            )}
            {data.queries && (
              <span className="flex items-center gap-1">
                <Code size={12} /> {data.queries.length} queries
              </span>
            )}
            {data.rowsAnalyzed != null && (
              <span className="flex items-center gap-1">
                <Database size={12} /> {data.rowsAnalyzed.toLocaleString()} rows
              </span>
            )}
            {data.confidence && (
              <span className={`flex items-center gap-1 ${confidenceColor}`}>
                <Target size={12} /> {data.confidence}
              </span>
            )}
          </div>

          {/* Reasoning */}
          {data.reasoning && (
            <div>
              <p className="text-text-secondary leading-relaxed">{data.reasoning}</p>
            </div>
          )}

          {/* Steps */}
          {data.steps && data.steps.length > 0 && (
            <div>
              <button
                onClick={() => toggleSection('steps')}
                className="flex items-center gap-1 text-xs font-medium text-text-muted hover:text-text-primary mb-1.5"
              >
                {expandedSections.has('steps') ? (
                  <ChevronDown size={12} />
                ) : (
                  <ChevronRight size={12} />
                )}
                Reasoning steps
              </button>
              {expandedSections.has('steps') && (
                <ol className="space-y-1.5 text-text-secondary pl-1">
                  {data.steps.map((step, i) => (
                    <li key={i} className="flex items-start gap-2 leading-relaxed">
                      <span className="flex items-center justify-center w-4 h-4 mt-px rounded-full bg-surface-overlay text-2xs font-medium text-text-muted tabular-nums shrink-0">
                        {i + 1}
                      </span>
                      <span>{step}</span>
                    </li>
                  ))}
                </ol>
              )}
            </div>
          )}

          {/* SQL Queries */}
          {data.queries && data.queries.length > 0 && (
            <div>
              <button
                onClick={() => toggleSection('sql')}
                className="flex items-center gap-1 text-xs font-medium text-text-muted hover:text-text-primary mb-1.5"
              >
                {expandedSections.has('sql') ? (
                  <ChevronDown size={12} />
                ) : (
                  <ChevronRight size={12} />
                )}
                SQL queries ({data.queries.length})
              </button>
              {expandedSections.has('sql') && (
                <div className="space-y-2">
                  {data.queries.map((sql, i) => (
                    <div key={i} className="relative group">
                      <pre className="bg-surface-sunken border border-border-subtle rounded-md px-3 py-2 text-xs font-mono text-text-secondary overflow-x-auto whitespace-pre-wrap">
                        {sql}
                      </pre>
                      <button
                        onClick={() => copySQL(sql, i)}
                        className="absolute top-1.5 right-1.5 p-1 rounded-md bg-surface-overlay opacity-0 group-hover:opacity-100 transition-opacity text-text-muted hover:text-text-primary"
                        title="Copy SQL"
                      >
                        {copiedIdx === i ? <Check size={12} /> : <Copy size={12} />}
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Insights */}
          {data.insights && data.insights.length > 0 && (
            <div>
              <button
                onClick={() => toggleSection('insights')}
                className="flex items-center gap-1 text-xs font-medium text-text-muted hover:text-text-primary mb-1.5"
              >
                {expandedSections.has('insights') ? (
                  <ChevronDown size={12} />
                ) : (
                  <ChevronRight size={12} />
                )}
                Key insights ({data.insights.length})
              </button>
              {expandedSections.has('insights') && (
                <ul className="space-y-1 text-text-secondary pl-1">
                  {data.insights.map((insight, i) => (
                    <li key={i} className="flex items-start gap-1.5 leading-relaxed">
                      <span className="text-text-muted">•</span>
                      {insight}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Sources Used */}
          {data.sourcesUsed && data.sourcesUsed.length > 0 && (
            <div className="flex items-center gap-1 text-xs text-text-muted">
              <Database size={12} />
              Sources: {data.sourcesUsed.join(', ')}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
