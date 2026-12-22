import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'

/** Shown when the OS has no keyring (common on Linux), so secrets are saved unencrypted. */
export function PlaintextCredentialWarning(): JSX.Element | null {
  const [available, setAvailable] = useState(true)

  useEffect(() => {
    window.api
      .invoke('credentials:encryption-available')
      .then((r) => {
        if (r.ok) setAvailable(r.data)
      })
      .catch(() => {})
  }, [])

  if (available) return null

  return (
    <div className="flex items-start gap-2 rounded-lg border border-accent-orange/30 bg-accent-orange/10 px-3 py-2 text-2xs text-accent-orange">
      <AlertTriangle size={14} className="mt-0.5 shrink-0" />
      <span>
        No OS keyring was found, so credentials are saved <strong>unencrypted</strong> in
        credentials.json (readable only by your user). Install and unlock a keyring such as GNOME
        Keyring or KWallet, then restart MIRA to enable encryption.
      </span>
    </div>
  )
}
