import { create } from 'zustand'
import type { AppSettings } from '@shared/types'

interface SettingsState {
  settings: AppSettings | null
  isSettingsOpen: boolean
  settingsTab:
    | 'engine'
    | 'aws'
    | 'tokens'
    | 'mcp'
    | 'preferences'
    | 'evals'
    | 'boards'
    | 'observability'
    | 'reset'

  setSettings: (s: AppSettings) => void
  updateSettings: (updates: Partial<AppSettings>) => void
  setSettingsOpen: (open: boolean) => void
  setSettingsTab: (tab: SettingsState['settingsTab']) => void
}

export const useSettingsStore = create<SettingsState>((set) => ({
  settings: null,
  isSettingsOpen: false,
  settingsTab: 'engine',

  setSettings: (settings) => set({ settings }),
  updateSettings: (updates) =>
    set((state) => ({
      settings: state.settings ? { ...state.settings, ...updates } : null,
    })),
  setSettingsOpen: (isSettingsOpen) => set({ isSettingsOpen }),
  setSettingsTab: (settingsTab) => set({ settingsTab }),
}))
