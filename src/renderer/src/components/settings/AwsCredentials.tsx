import { useState } from 'react'
import {
  Eye,
  EyeOff,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Shield,
  Save,
  TestTube,
  KeyRound,
  XCircle,
} from 'lucide-react'
import { useCredentialStore } from '../../store/credentialStore'
import { PlaintextCredentialWarning } from './PlaintextCredentialWarning'
import { AWS_REGIONS } from '@shared/constants'
import type { AwsCredentials } from '@shared/types'

function SecretInput({
  label,
  placeholder,
  value,
  onChange,
  required,
  hint,
}: {
  label: string
  placeholder?: string
  value: string
  onChange: (v: string) => void
  required?: boolean
  hint?: string
}) {
  const [show, setShow] = useState(false)
  return (
    <div className="space-y-1.5">
      <label className="block text-xs font-semibold text-text-secondary uppercase tracking-wide">
        {label}
        {required && <span className="text-accent-red ml-1 normal-case">*</span>}
      </label>
      {hint && <p className="text-2xs text-text-muted">{hint}</p>}
      <div className="relative">
        <input
          type={show ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className="input-base pr-9 font-mono text-xs"
          autoComplete="off"
          spellCheck={false}
        />
        <button
          type="button"
          onClick={() => setShow((p) => !p)}
          tabIndex={-1}
          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-secondary transition-colors"
        >
          {show ? <EyeOff size={13} /> : <Eye size={13} />}
        </button>
      </div>
    </div>
  )
}

export function AwsCredentials() {
  const { awsStatus, isTestingAws, awsTestResult, setAwsStatus, setTestingAws, setTestResult } =
    useCredentialStore()

  const [form, setForm] = useState<AwsCredentials>({
    accessKeyId: '',
    secretAccessKey: '',
    sessionToken: '',
    region: 'eu-west-1',
  })
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)

  const setField = <K extends keyof AwsCredentials>(k: K, v: AwsCredentials[K]) =>
    setForm((p) => ({ ...p, [k]: v }))

  const handleSave = async () => {
    if (!form.accessKeyId || !form.secretAccessKey) return
    setSaving(true)
    try {
      const result = await window.api.invoke('credentials:save-aws', form)
      if (result.ok) {
        setAwsStatus('configured')
        setSaved(true)
        setTimeout(() => setSaved(false), 2500)
        setForm({ accessKeyId: '', secretAccessKey: '', sessionToken: '', region: form.region })
      }
    } finally {
      setSaving(false)
    }
  }

  const handleTest = async () => {
    setTestingAws(true)
    setTestResult(null)
    try {
      const result = await window.api.invoke('credentials:test-aws')
      if (result.ok) {
        setTestResult({ success: true, account: result.data.account, arn: result.data.arn })
      } else {
        setTestResult({ success: false, error: result.error ?? 'Unknown error' })
      }
    } catch (err: unknown) {
      setTestResult({ success: false, error: err instanceof Error ? err.message : 'Unknown error' })
    } finally {
      setTestingAws(false)
    }
  }

  const handleClear = async () => {
    try {
      await window.api.invoke('credentials:clear-aws')
      setAwsStatus('not-configured')
      setTestResult(null)
    } catch (_) {}
  }

  const isConfigured = awsStatus === 'configured'
  const canSave = !!form.accessKeyId && !!form.secretAccessKey

  return (
    <div className="space-y-5">
      <PlaintextCredentialWarning />
      {/* Header */}
      <div className="flex items-start gap-3">
        <div className="w-9 h-9 rounded-xl bg-accent-blue/10 flex items-center justify-center shrink-0">
          <KeyRound size={16} className="text-accent-blue" />
        </div>
        <div className="flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <h3 className="text-lg font-semibold text-text-primary">Bedrock / AWS Credentials</h3>
            <span className="flex items-center gap-1 px-2 py-0.5 rounded-full text-2xs font-medium bg-accent-blue/15 text-accent-blue border border-accent-blue/20">
              RLM Engine
            </span>
            <span className="flex items-center gap-1 px-2 py-0.5 rounded-full text-2xs font-medium bg-accent-blue/15 text-accent-blue border border-accent-blue/20">
              NAE · Bedrock
            </span>
          </div>
          <p className="text-2xs text-text-muted mt-0.5">
            Both engines use AWS Bedrock credentials when Bedrock is the selected provider.
          </p>
          <p className="text-xs text-text-muted mt-0.5">
            Stored securely in your OS keychain — never written to disk in plaintext.
          </p>
        </div>
      </div>

      {/* Status banner */}
      <div
        className={`flex items-center gap-3 px-4 py-3 rounded-xl border ${
          isConfigured
            ? 'bg-accent-green/8 border-accent-green/25'
            : 'bg-surface-sunken border-border-subtle'
        }`}
      >
        <div
          className={`w-7 h-7 rounded-lg flex items-center justify-center shrink-0 ${
            isConfigured ? 'bg-accent-green/15' : 'bg-surface-overlay'
          }`}
        >
          <Shield size={13} className={isConfigured ? 'text-accent-green' : 'text-text-muted'} />
        </div>
        <div className="flex-1">
          <p className="text-xs font-semibold text-text-primary">
            {isConfigured ? 'Credentials stored' : 'No credentials configured'}
          </p>
          <p className="text-2xs text-text-muted mt-0.5">
            {isConfigured
              ? 'AWS credentials are saved in your system keychain.'
              : 'Enter your credentials below to enable Bedrock access.'}
          </p>
        </div>
        {isConfigured && (
          <button
            onClick={handleClear}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-2xs font-medium text-accent-red bg-accent-red/8 hover:bg-accent-red/15 border border-accent-red/20 transition-colors"
          >
            <XCircle size={11} />
            Clear
          </button>
        )}
      </div>

      {/* Test result */}
      {awsTestResult && (
        <div
          className={`flex items-start gap-3 px-4 py-3 rounded-xl border text-xs ${
            awsTestResult.success
              ? 'bg-accent-green/8 border-accent-green/25'
              : 'bg-accent-red/8 border-accent-red/25'
          }`}
        >
          {awsTestResult.success ? (
            <CheckCircle2 size={14} className="text-accent-green shrink-0 mt-0.5" />
          ) : (
            <AlertCircle size={14} className="text-accent-red shrink-0 mt-0.5" />
          )}
          <div>
            <p
              className={`font-semibold ${awsTestResult.success ? 'text-accent-green' : 'text-accent-red'}`}
            >
              {awsTestResult.success ? 'Connection successful' : 'Connection failed'}
            </p>
            <p className="text-text-muted mt-0.5">
              {awsTestResult.success
                ? `Account: ${awsTestResult.account ?? '—'}${awsTestResult.arn ? ` · ${awsTestResult.arn}` : ''}`
                : awsTestResult.error}
            </p>
          </div>
        </div>
      )}

      {/* Credentials form */}
      <div className="rounded-xl border border-border-subtle bg-surface-base overflow-hidden">
        <div className="px-4 py-3 border-b border-border-subtle bg-surface-overlay/40">
          <p className="text-xs font-semibold text-text-primary">Enter credentials</p>
          <p className="text-2xs text-text-muted">Fields are cleared from memory after saving.</p>
        </div>
        <div className="p-4 space-y-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-text-secondary uppercase tracking-wide">
              Access Key ID <span className="text-accent-red normal-case">*</span>
            </label>
            <input
              type="text"
              value={form.accessKeyId}
              onChange={(e) => setField('accessKeyId', e.target.value)}
              placeholder="AKIA…"
              className="input-base font-mono text-xs"
              autoComplete="off"
              spellCheck={false}
            />
          </div>

          <SecretInput
            label="Secret Access Key"
            placeholder="Your secret access key"
            value={form.secretAccessKey}
            onChange={(v) => setField('secretAccessKey', v)}
            required
          />

          <SecretInput
            label="Session Token"
            placeholder="Optional — for temporary / SSO credentials"
            value={form.sessionToken ?? ''}
            onChange={(v) => setField('sessionToken', v)}
            hint="Leave blank for long-term IAM credentials."
          />

          <div className="space-y-1.5">
            <label className="block text-xs font-semibold text-text-secondary uppercase tracking-wide">
              Default Region
            </label>
            <select
              value={form.region ?? 'eu-west-1'}
              onChange={(e) => setField('region', e.target.value)}
              className="input-base"
            >
              {AWS_REGIONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Action row */}
      <div className="flex items-center gap-3 flex-wrap">
        <button
          onClick={handleSave}
          disabled={saving || !canSave}
          className={`flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-medium transition-all shadow-sm ${
            saved
              ? 'bg-accent-green text-white'
              : 'bg-accent-blue hover:bg-accent-blue disabled:opacity-50 text-white shadow-accent-blue/30'
          }`}
        >
          {saving ? (
            <Loader2 size={14} className="animate-spin" />
          ) : saved ? (
            <CheckCircle2 size={14} />
          ) : (
            <Save size={14} />
          )}
          {saving ? 'Saving…' : saved ? 'Saved to keychain!' : 'Save to keychain'}
        </button>

        <button
          onClick={handleTest}
          disabled={isTestingAws || !isConfigured}
          title={isConfigured ? 'Test your AWS connection' : 'Save credentials first, then test'}
          className="flex items-center gap-2 px-4 py-2.5 rounded-xl border border-border-default hover:bg-surface-overlay text-text-secondary text-sm font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {isTestingAws ? <Loader2 size={14} className="animate-spin" /> : <TestTube size={14} />}
          {isTestingAws ? 'Testing…' : 'Test connection'}
        </button>
      </div>

      {saved && (
        <p className="text-2xs text-text-muted">
          ✓ Credentials saved. Used by RLM Engine and Native Agent (when Bedrock provider is
          selected) on the next query.
        </p>
      )}

      {/* Security note */}
      <div className="flex items-start gap-2.5 p-3.5 rounded-xl bg-surface-sunken border border-border-subtle text-2xs text-text-muted">
        <Shield size={12} className="text-text-muted shrink-0 mt-0.5" />
        <p>
          Credentials are stored using your system&apos;s secure keychain (macOS Keychain / Windows
          Credential Manager / libsecret on Linux). They are{' '}
          <span className="text-text-secondary font-medium">never written to disk</span> in
          plaintext and are not included in any logs or crash reports.
        </p>
      </div>
    </div>
  )
}
