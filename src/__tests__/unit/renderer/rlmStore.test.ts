/**
 * Unit tests for renderer/store/rlmStore.ts
 *
 * Tests the Zustand RLM store: status updates, console log ring-buffer,
 * and console panel visibility toggles.
 *
 * No Electron, no IPC — pure store logic.
 */

// Zustand and react must be available in the renderer bundle.
// They are in devDependencies so we can import them directly in tests.

import { act } from 'react'
import { useRLMStore } from '../../../renderer/src/store/rlmStore'
import type { RLMStatusInfo, ConsoleLogEntry } from '@shared/types'

// Reset the Zustand store to its initial state before each test
beforeEach(() => {
  act(() => {
    useRLMStore.setState({
      statusInfo: { status: 'not-started' },
      consoleLogs: [],
      isConsoleOpen: false,
      autoScrollConsole: true,
    })
  })
})

function makeLogEntry(id: string): ConsoleLogEntry {
  return {
    id,
    timestamp: new Date().toISOString(),
    stream: 'stdout',
    text: `log entry ${id}`,
  }
}

describe('useRLMStore', () => {
  describe('setStatusInfo', () => {
    it('updates the status info in the store', () => {
      const info: RLMStatusInfo = { status: 'ready', pid: 1234, restartCount: 0 }

      act(() => {
        useRLMStore.getState().setStatusInfo(info)
      })

      expect(useRLMStore.getState().statusInfo).toEqual(info)
    })

    it('replaces the previous status info entirely', () => {
      act(() => {
        useRLMStore.getState().setStatusInfo({ status: 'busy' })
        useRLMStore.getState().setStatusInfo({ status: 'error', error: 'crashed' })
      })

      expect(useRLMStore.getState().statusInfo.status).toBe('error')
      expect(useRLMStore.getState().statusInfo.error).toBe('crashed')
    })
  })

  describe('addConsoleLog', () => {
    it('appends a log entry to the consoleLogs array', () => {
      act(() => {
        useRLMStore.getState().addConsoleLog(makeLogEntry('e1'))
      })

      expect(useRLMStore.getState().consoleLogs).toHaveLength(1)
      expect(useRLMStore.getState().consoleLogs[0].id).toBe('e1')
    })

    it('maintains insertion order across multiple entries', () => {
      act(() => {
        useRLMStore.getState().addConsoleLog(makeLogEntry('first'))
        useRLMStore.getState().addConsoleLog(makeLogEntry('second'))
        useRLMStore.getState().addConsoleLog(makeLogEntry('third'))
      })

      const ids = useRLMStore.getState().consoleLogs.map((e) => e.id)
      expect(ids).toEqual(['first', 'second', 'third'])
    })

    it('respects the 500-entry ring-buffer limit', () => {
      act(() => {
        for (let i = 0; i < 505; i++) {
          useRLMStore.getState().addConsoleLog(makeLogEntry(`e${i}`))
        }
      })

      // Should never exceed MAX_CONSOLE_ENTRIES (500)
      expect(useRLMStore.getState().consoleLogs.length).toBeLessThanOrEqual(500)
    })

    it('drops the oldest entry when the ring-buffer overflows', () => {
      act(() => {
        // Fill to exactly 500
        for (let i = 0; i < 500; i++) {
          useRLMStore.getState().addConsoleLog(makeLogEntry(`old-${i}`))
        }
        // Add one more — should evict old-0
        useRLMStore.getState().addConsoleLog(makeLogEntry('new-entry'))
      })

      const ids = useRLMStore.getState().consoleLogs.map((e) => e.id)
      expect(ids).not.toContain('old-0')
      expect(ids).toContain('new-entry')
    })
  })

  describe('clearConsole', () => {
    it('resets the consoleLogs array to empty', () => {
      act(() => {
        useRLMStore.getState().addConsoleLog(makeLogEntry('e1'))
        useRLMStore.getState().addConsoleLog(makeLogEntry('e2'))
        useRLMStore.getState().clearConsole()
      })

      expect(useRLMStore.getState().consoleLogs).toHaveLength(0)
    })
  })

  describe('setConsoleOpen', () => {
    it('sets isConsoleOpen to true', () => {
      act(() => {
        useRLMStore.getState().setConsoleOpen(true)
      })
      expect(useRLMStore.getState().isConsoleOpen).toBe(true)
    })

    it('sets isConsoleOpen to false', () => {
      act(() => {
        useRLMStore.getState().setConsoleOpen(true)
        useRLMStore.getState().setConsoleOpen(false)
      })
      expect(useRLMStore.getState().isConsoleOpen).toBe(false)
    })
  })

  describe('setAutoScroll', () => {
    it('updates the autoScrollConsole flag', () => {
      act(() => {
        useRLMStore.getState().setAutoScroll(false)
      })
      expect(useRLMStore.getState().autoScrollConsole).toBe(false)
    })
  })
})
