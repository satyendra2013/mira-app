/**
 * EvalExport — modal/panel for exporting eval results.
 * Supports scope (all / by eval / by run), format (CSV / JSON), and date range.
 */

import { useState, useId } from 'react'
import { clsx } from 'clsx'
import { Download, X, Loader2, FileText, FileJson } from 'lucide-react'
import { useEvalStore } from '../../store/evalStore'

interface EvalExportProps {
  onClose: () => void
}

type Scope = 'all' | 'eval' | 'run'
type Format = 'csv' | 'json'

export function EvalExport({ onClose }: Readonly<EvalExportProps>) {
  const uid = useId()
  const scopeId = `${uid}-scope`
  const formatId = `${uid}-format`
  const evalId2 = `${uid}-evalId`
  const runId2 = `${uid}-runId`
  const fromId = `${uid}-from`
  const toId = `${uid}-to`

  const { defs, exportResults } = useEvalStore()

  const [scope, setScope] = useState<Scope>('all')
  const [format, setFormat] = useState<Format>('csv')
  const [evalId, setEvalId] = useState('')
  const [runId, setRunId] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)

  const handleExport = async () => {
    setExporting(true)
    setError(null)
    setSuccess(false)

    const data = await exportResults({
      format,
      runId: scope === 'run' ? runId.trim() || undefined : undefined,
      evalId: scope === 'eval' ? evalId.trim() || undefined : undefined,
      dateFrom: dateFrom || undefined,
      dateTo: dateTo || undefined,
    })

    setExporting(false)

    if (!data) {
      setError('Export failed or returned no data.')
      return
    }

    // Trigger browser download
    const mime = format === 'csv' ? 'text/csv' : 'application/json'
    const blob = new Blob([data], { type: mime })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `eval-export-${new Date().toISOString().slice(0, 10)}.${format}`
    a.click()
    URL.revokeObjectURL(url)
    setSuccess(true)
    setTimeout(() => setSuccess(false), 3000)
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-xl border border-border-default bg-surface-raised shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center gap-3 px-5 py-4 border-b border-border-subtle">
          <Download size={16} className="text-accent-blue" />
          <h2 className="text-sm font-semibold text-text-primary">Export Results</h2>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto p-1 rounded text-text-muted hover:text-text-primary hover:bg-surface-overlay transition-colors"
          >
            <X size={15} />
          </button>
        </div>

        {/* Form */}
        <div className="px-5 py-4 space-y-4">
          {/* Format */}
          <div>
            <label
              htmlFor={formatId}
              className="block text-xs font-medium text-text-secondary mb-2"
            >
              Format
            </label>
            <div className="flex gap-2" id={formatId}>
              <FormatButton
                active={format === 'csv'}
                icon={<FileText size={14} />}
                label="CSV"
                onClick={() => setFormat('csv')}
              />
              <FormatButton
                active={format === 'json'}
                icon={<FileJson size={14} />}
                label="JSON"
                onClick={() => setFormat('json')}
              />
            </div>
          </div>

          {/* Scope */}
          <div>
            <label htmlFor={scopeId} className="block text-xs font-medium text-text-secondary mb-2">
              Scope
            </label>
            <select
              id={scopeId}
              value={scope}
              onChange={(e) => setScope(e.target.value as Scope)}
              className="w-full px-2.5 py-2 rounded border border-border-default bg-surface-base text-xs text-text-primary focus:outline-none focus:border-accent-blue"
            >
              <option value="all">All results</option>
              <option value="eval">Single evaluator</option>
              <option value="run">Single run</option>
            </select>
          </div>

          {/* Conditional fields */}
          {scope === 'eval' && (
            <div>
              <label
                htmlFor={evalId2}
                className="block text-xs font-medium text-text-secondary mb-1.5"
              >
                Evaluator
              </label>
              <select
                id={evalId2}
                value={evalId}
                onChange={(e) => setEvalId(e.target.value)}
                className="w-full px-2.5 py-2 rounded border border-border-default bg-surface-base text-xs text-text-primary focus:outline-none focus:border-accent-blue"
              >
                <option value="">— Select evaluator —</option>
                {defs.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {scope === 'run' && (
            <div>
              <label
                htmlFor={runId2}
                className="block text-xs font-medium text-text-secondary mb-1.5"
              >
                Run ID
              </label>
              <input
                id={runId2}
                type="text"
                value={runId}
                onChange={(e) => setRunId(e.target.value)}
                placeholder="Paste run ID…"
                className="w-full px-2.5 py-2 rounded border border-border-default bg-surface-base text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue font-mono"
              />
            </div>
          )}

          {/* Date range */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor={fromId} className="block text-xs text-text-muted mb-1">
                From date
              </label>
              <input
                id={fromId}
                type="date"
                value={dateFrom}
                onChange={(e) => setDateFrom(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded border border-border-default bg-surface-base text-xs text-text-primary focus:outline-none focus:border-accent-blue"
              />
            </div>
            <div>
              <label htmlFor={toId} className="block text-xs text-text-muted mb-1">
                To date
              </label>
              <input
                id={toId}
                type="date"
                value={dateTo}
                onChange={(e) => setDateTo(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded border border-border-default bg-surface-base text-xs text-text-primary focus:outline-none focus:border-accent-blue"
              />
            </div>
          </div>

          {/* Error / success */}
          {error && (
            <div className="px-3 py-2 rounded bg-accent-red/10 border border-accent-red/30 text-xs text-accent-red">
              {error}
            </div>
          )}
          {success && (
            <div className="px-3 py-2 rounded bg-accent-green/10 border border-accent-green/30 text-xs text-accent-green">
              ✓ Download started
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center gap-2 px-5 py-3 border-t border-border-subtle bg-surface-base">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded border border-border-default hover:bg-surface-overlay text-xs text-text-secondary transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={
              exporting || (scope === 'eval' && !evalId) || (scope === 'run' && !runId.trim())
            }
            onClick={() => {
              void handleExport()
            }}
            className={clsx(
              'ml-auto flex items-center gap-1.5 px-4 py-1.5 rounded text-xs font-medium transition-colors',
              'bg-accent-blue hover:bg-accent-hover disabled:opacity-50 text-white'
            )}
          >
            {exporting ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
            {exporting ? 'Exporting…' : 'Export'}
          </button>
        </div>
      </div>
    </div>
  )
}

interface FormatButtonProps {
  active: boolean
  icon: React.ReactNode
  label: string
  onClick: () => void
}

function FormatButton({ active, icon, label, onClick }: Readonly<FormatButtonProps>) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={clsx(
        'flex items-center gap-1.5 px-3 py-2 rounded border text-xs font-medium transition-colors flex-1 justify-center',
        active
          ? 'border-accent-blue/50 bg-accent-blue/10 text-accent-blue'
          : 'border-border-default text-text-muted hover:text-text-secondary hover:bg-surface-overlay'
      )}
    >
      {icon}
      {label}
    </button>
  )
}
