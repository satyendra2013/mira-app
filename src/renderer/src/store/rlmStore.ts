import { create } from 'zustand'
import type { RLMStatusInfo, ConsoleLogEntry } from '@shared/types'

interface RLMStoreState {
  statusInfo: RLMStatusInfo
  consoleLogs: ConsoleLogEntry[]
  isConsoleOpen: boolean
  autoScrollConsole: boolean

  setStatusInfo: (info: RLMStatusInfo) => void
  addConsoleLog: (entry: ConsoleLogEntry) => void
  clearConsole: () => void
  setConsoleOpen: (open: boolean) => void
  setAutoScroll: (v: boolean) => void
}

const MAX_CONSOLE_ENTRIES = 500

export const useRLMStore = create<RLMStoreState>((set) => ({
  statusInfo: { status: 'not-started' },
  consoleLogs: [],
  isConsoleOpen: false,
  autoScrollConsole: true,

  setStatusInfo: (statusInfo) => set({ statusInfo }),

  addConsoleLog: (entry) =>
    set((state) => ({
      consoleLogs:
        state.consoleLogs.length >= MAX_CONSOLE_ENTRIES
          ? [...state.consoleLogs.slice(-MAX_CONSOLE_ENTRIES + 1), entry]
          : [...state.consoleLogs, entry],
    })),

  clearConsole: () => set({ consoleLogs: [] }),
  setConsoleOpen: (isConsoleOpen) => set({ isConsoleOpen }),
  setAutoScroll: (autoScrollConsole) => set({ autoScrollConsole }),
}))
