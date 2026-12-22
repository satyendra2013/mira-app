/**
 * Drop-in replacement for window.confirm() that routes through Electron's
 * native dialog API so the correct app icon (Mira, not Electron) is shown.
 * Falls back to browser confirm in non-Electron / dev-browser contexts.
 */
export async function confirmDialog(message: string, detail?: string): Promise<boolean> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const api = (window as any).api
  if (api?.invoke) {
    const result = await api.invoke('dialog:confirm', { message, detail })
    return (result?.data as boolean) ?? false
  }
  // Fallback for plain browser dev context (not Electron)
  return window.confirm(detail ? `${message}\n${detail}` : message)
}
