/**
 * ObservabilitySettings — Settings > Observability tab.
 * Controls structured run logging (JSONL per-query) for all providers.
 */

import { useState, useEffect } from 'react'
import { useEvalStore } from '../../store/evalStore'
import { Loader2, Trash2, HardDrive, Save, CheckCircle2, FolderOpen } from 'lucide-react'
import { Button, Card, Divider, Select, SettingRow, Switch } from '../ui'

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function ObservabilitySettings() {
  const { settings, loadSettings, saveSettings, cleanupLogs, clearLogs, lastCleanupResult } =
    useEvalStore()

  const [loggingEnabled, setLoggingEnabled] = useState(false)
  const [loggingRetentionDays, setLoggingRetentionDays] = useState(7)
  const [loggingCleaning, setLoggingCleaning] = useState(false)
  const [loggingClearing, setLoggingClearing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    setLoggingEnabled((settings['logging.enabled'] as boolean | undefined) ?? false)
    setLoggingRetentionDays((settings['logging.retentionDays'] as number | undefined) ?? 7)
  }, [settings])

  useEffect(() => {
    void loadSettings()
    // Clear any stale cleanup result from a previous session
    useEvalStore.setState({ lastCleanupResult: null })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleSave = async () => {
    setSaving(true)
    try {
      await saveSettings({
        'logging.enabled': loggingEnabled,
        'logging.retentionDays': loggingRetentionDays,
      })
      setSaved(true)
      setTimeout(() => setSaved(false), 2000)
    } finally {
      setSaving(false)
    }
  }

  const handleLogCleanup = async () => {
    setLoggingCleaning(true)
    try {
      await cleanupLogs()
    } finally {
      setLoggingCleaning(false)
    }
  }

  const handleLogClear = async () => {
    const confirmed = await (
      globalThis.window.api as unknown as {
        invoke(channel: string, opts: Record<string, unknown>): Promise<{ data: unknown } | null>
      }
    ).invoke('dialog:confirm', {
      message: 'Clear All Structured Run Logs?',
      detail:
        'This will permanently delete ALL structured run logs including recent ones. This cannot be undone.',
    })
    if (!confirmed?.data) return
    setLoggingClearing(true)
    try {
      await clearLogs()
    } finally {
      setLoggingClearing(false)
    }
  }

  const logDirBytes = settings['logging.dirSizeBytes'] as number | undefined
  const logSizeAfterClear = lastCleanupResult === null ? logDirBytes : 0
  const logDirSizeDisplay = logSizeAfterClear == null ? '—' : formatBytes(logSizeAfterClear)

  const saveIcon = saving ? (
    <Loader2 size={14} className="animate-spin" />
  ) : saved ? (
    <CheckCircle2 size={14} />
  ) : (
    <Save size={14} />
  )
  const saveLabel = saving ? 'Saving…' : saved ? 'Saved' : 'Save settings'

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-lg font-semibold text-text-primary mb-1">Observability</h3>
        <p className="text-sm text-text-muted">
          Structured run logs capture detailed per-query traces to disk. Works across all providers
          — Bedrock, Anthropic, OpenAI, and Ollama.
        </p>
      </div>

      <Card className="px-4">
        <SettingRow
          label="Structured run logs"
          description="Save detailed JSONL logs to disk for each RLM / NAE query. Used for debugging and future analysis. No restart required."
        >
          <Switch
            checked={loggingEnabled}
            onChange={setLoggingEnabled}
            label="Enable structured run logs"
          />
        </SettingRow>
        <SettingRow
          label="Retention"
          description="Log files older than this are deleted on cleanup."
        >
          <Select
            value={loggingRetentionDays}
            onChange={(e) => {
              setLoggingRetentionDays(Number(e.target.value))
            }}
            wrapperClassName="w-36"
          >
            <option value={7}>7 days</option>
            <option value={14}>14 days</option>
            <option value={30}>30 days</option>
            <option value={60}>60 days</option>
            <option value={90}>90 days</option>
            <option value={0}>Keep forever</option>
          </Select>
        </SettingRow>
        <SettingRow label="Current log size">
          <span className="text-sm text-text-secondary font-mono tabular-nums">
            {logDirSizeDisplay}
          </span>
        </SettingRow>
      </Card>

      {/* Log location */}
      <div className="space-y-2">
        <div className="flex items-center gap-2 text-sm font-medium text-text-primary">
          <FolderOpen size={14} className="text-text-muted" />
          Log location
        </div>
        <div className="rounded-lg border border-border-subtle bg-surface-sunken px-3 py-2.5 space-y-1.5">
          {[
            ['RLM', '<userData>/logs/rlm/<session>/<query>.jsonl'],
            ['NAE', '<userData>/logs/nae/<session>/<query>.jsonl'],
          ].map(([engine, path]) => (
            <div key={engine} className="flex items-center gap-3">
              <span className="text-2xs font-medium text-text-muted w-14 shrink-0">{engine}</span>
              <code className="text-xs text-text-secondary font-mono break-all">{path}</code>
            </div>
          ))}
          <Divider className="!my-2" />
          {[
            ['macOS', '~/Library/Application Support/MIRA'],
            ['Windows', '%APPDATA%\\MIRA'],
            ['Linux', '~/.config/MIRA'],
          ].map(([os, path]) => (
            <div key={os} className="flex items-center gap-3">
              <span className="text-2xs font-medium text-text-muted w-14 shrink-0">{os}</span>
              <code className="text-xs text-text-muted font-mono break-all">{path}</code>
            </div>
          ))}
        </div>
      </div>

      {/* Storage actions */}
      <div className="space-y-2">
        <div className="flex items-center gap-2 text-sm font-medium text-text-primary">
          <HardDrive size={14} className="text-text-muted" />
          Storage
        </div>
        <Card className="px-4">
          <SettingRow
            label="Run cleanup now"
            description="Deletes log files older than the retention period."
          >
            <Button
              variant="outline"
              size="sm"
              loading={loggingCleaning}
              icon={<Trash2 size={14} />}
              onClick={() => void handleLogCleanup()}
            >
              {loggingCleaning ? 'Cleaning…' : 'Clean up'}
            </Button>
          </SettingRow>
          <SettingRow
            label="Clear all logs"
            description="Permanently deletes every log file regardless of retention setting."
          >
            <Button
              variant="danger-ghost"
              size="sm"
              loading={loggingClearing}
              icon={<Trash2 size={14} />}
              onClick={() => void handleLogClear()}
            >
              {loggingClearing ? 'Clearing…' : 'Clear all'}
            </Button>
          </SettingRow>
        </Card>

        {lastCleanupResult && (
          <p className="text-xs text-accent-green">
            Cleaned {lastCleanupResult.deleted} {lastCleanupResult.deleted === 1 ? 'file' : 'files'}
            , freed {formatBytes(lastCleanupResult.freedBytes)}
          </p>
        )}
      </div>

      <Button
        variant="primary"
        size="lg"
        icon={saveIcon}
        onClick={() => {
          void handleSave()
        }}
        disabled={saving}
        className={saved ? 'bg-accent-green hover:bg-accent-green' : undefined}
      >
        {saveLabel}
      </Button>
    </div>
  )
}
