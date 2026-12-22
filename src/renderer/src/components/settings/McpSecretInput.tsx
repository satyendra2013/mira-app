import { useState } from 'react'
import { Eye, EyeOff, Trash2 } from 'lucide-react'
import type { McpSecretEntryWithValue } from '@shared/types'

interface Props {
  secret: McpSecretEntryWithValue
  onChange: (updated: McpSecretEntryWithValue) => void
  onRemove: () => void
}

export function McpSecretInput({ secret, onChange, onRemove }: Props) {
  const [showValue, setShowValue] = useState(false)

  return (
    <div className="flex items-center gap-2">
      {/* Type selector */}
      <select
        value={secret.type}
        onChange={(e) => onChange({ ...secret, type: e.target.value as 'env' | 'header' })}
        className="px-2 py-1.5 rounded-lg bg-surface-sunken border border-border-default text-xs text-text-primary focus:outline-none focus:border-accent-blue shrink-0"
        title="Secret type: 'env' injects as env var to stdio server; 'header' sends as HTTP header to SSE server"
      >
        <option value="env">ENV</option>
        <option value="header">HEADER</option>
      </select>

      {/* Key name */}
      <input
        type="text"
        value={secret.key}
        onChange={(e) => onChange({ ...secret, key: e.target.value })}
        placeholder="KEY_NAME"
        className="flex-1 min-w-0 px-2 py-1.5 rounded-lg bg-surface-sunken border border-border-default text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue font-mono"
      />

      {/* Value (masked) */}
      <div className="flex items-center gap-1 flex-1 min-w-0">
        <input
          type={showValue ? 'text' : 'password'}
          value={secret.value}
          onChange={(e) => onChange({ ...secret, value: e.target.value })}
          placeholder={secret.value === '' ? 'value' : '••••••••'}
          className="flex-1 min-w-0 px-2 py-1.5 rounded-lg bg-surface-sunken border border-border-default text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-accent-blue font-mono"
        />
        <button
          type="button"
          onClick={() => setShowValue(!showValue)}
          className="p-1.5 rounded text-text-muted hover:text-text-secondary transition-colors shrink-0"
          title={showValue ? 'Hide value' : 'Show value'}
        >
          {showValue ? <EyeOff size={13} /> : <Eye size={13} />}
        </button>
      </div>

      {/* Remove */}
      <button
        type="button"
        onClick={onRemove}
        className="p-1.5 rounded text-text-muted hover:text-accent-red transition-colors shrink-0"
        title="Remove secret"
      >
        <Trash2 size={13} />
      </button>
    </div>
  )
}
