/**
 * Unit tests for renderer/store/settingsStore.ts
 *
 * Validates the Zustand settings store: initial state, full update,
 * partial update, and tab/modal toggling.
 */

import { act } from 'react'
import { useSettingsStore } from '../../../renderer/src/store/settingsStore'
import type { AppSettings } from '@shared/types'

function makeSettings(rlmOverrides: Partial<AppSettings['rlm']> = {}): AppSettings {
  return {
    rlm: {
      pythonPath: '',
      rlmPath: '',
      provider: 'bedrock',
      modelId: 'eu.anthropic.claude-sonnet-4-20250514-v1:0',
      awsRegion: 'eu-west-1',
      maxIterations: 30,
      temperature: 0.7,
      maxTokens: 4096,
      verboseMode: false,
      ...rlmOverrides,
    },
    preferences: {
      theme: 'system' as const,
      fontSize: 'medium' as const,
      sendOnEnter: true,
      showIterations: true,
      logLevel: 'info' as const,
      autoScroll: true,
      compactMode: false,
    },
  } as AppSettings
}

beforeEach(() => {
  act(() => {
    useSettingsStore.setState({
      settings: null,
      isSettingsOpen: false,
      settingsTab: 'engine',
    })
  })
})

describe('useSettingsStore', () => {
  describe('initial state', () => {
    it('starts with null settings', () => {
      expect(useSettingsStore.getState().settings).toBeNull()
    })

    it('starts with settings panel closed', () => {
      expect(useSettingsStore.getState().isSettingsOpen).toBe(false)
    })

    it('starts on the "engine" settings tab', () => {
      expect(useSettingsStore.getState().settingsTab).toBe('engine')
    })
  })

  describe('setSettings', () => {
    it('stores a complete settings object', () => {
      const settings = makeSettings()

      act(() => {
        useSettingsStore.getState().setSettings(settings)
      })

      expect(useSettingsStore.getState().settings).toEqual(settings)
    })
  })

  describe('updateSettings', () => {
    it('merges a partial update into existing settings (nested rlm field)', () => {
      const base = makeSettings({ temperature: 0.7 })

      act(() => {
        useSettingsStore.getState().setSettings(base)
        useSettingsStore.getState().updateSettings({ rlm: { ...base.rlm, temperature: 0.3 } })
      })

      expect(useSettingsStore.getState().settings?.rlm.temperature).toBe(0.3)
      // Other fields should be unchanged
      expect(useSettingsStore.getState().settings?.rlm.provider).toBe('bedrock')
    })

    it('is a no-op when settings is null', () => {
      act(() => {
        useSettingsStore.getState().updateSettings({ rlm: makeSettings().rlm })
      })

      // Should remain null — no crash
      expect(useSettingsStore.getState().settings).toBeNull()
    })
  })

  describe('setSettingsOpen', () => {
    it('opens the settings panel', () => {
      act(() => {
        useSettingsStore.getState().setSettingsOpen(true)
      })
      expect(useSettingsStore.getState().isSettingsOpen).toBe(true)
    })

    it('closes the settings panel', () => {
      act(() => {
        useSettingsStore.getState().setSettingsOpen(true)
        useSettingsStore.getState().setSettingsOpen(false)
      })
      expect(useSettingsStore.getState().isSettingsOpen).toBe(false)
    })
  })

  describe('setSettingsTab', () => {
    const tabs: Array<ReturnType<typeof useSettingsStore.getState>['settingsTab']> = [
      'engine',
      'aws',
      'tokens',
      'mcp',
      'preferences',
      'reset',
      'evals',
    ]

    it.each(tabs)('correctly sets the active tab to "%s"', (tab) => {
      act(() => {
        useSettingsStore.getState().setSettingsTab(tab)
      })
      expect(useSettingsStore.getState().settingsTab).toBe(tab)
    })
  })
})
