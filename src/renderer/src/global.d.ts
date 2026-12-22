/**
 * Global type augmentation for the renderer.
 * Declares window.api exposed by the preload script via contextBridge.
 */

import type { WindowApi } from '@shared/ipc-types'

declare global {
  interface Window {
    api: WindowApi
  }
}

export {}
