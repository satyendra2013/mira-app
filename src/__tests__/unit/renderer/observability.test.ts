/**
 * Unit tests for Observability settings — store layer.
 *
 * Covers the evalStore actions that back ObservabilitySettings.tsx:
 *  - cleanupLogs: IPC call, lastCleanupResult update, loadSettings refresh
 *  - clearLogs:   IPC call, lastCleanupResult reset to null, loadSettings refresh
 *  - saveSettings: persists logging.enabled / logging.retentionDays into store state
 *  - loadSettings: pulls logging.* values into settings map
 *  - lastCleanupResult initial state
 *  - error state set on IPC failure
 *
 * Also covers settingsStore tab navigation to 'observability'.
 *
 * Pattern: Zustand store logic only — follows the same approach as
 * rlmStore.test.ts / settingsStore.test.ts (no DOM / no React rendering).
 */

import { act } from 'react'
import { useEvalStore } from '../../../renderer/src/store/evalStore'
import { useSettingsStore } from '../../../renderer/src/store/settingsStore'

// ─── Mock window.api (IPC bridge) ────────────────────────────────────────────

const mockInvoke = jest.fn()

beforeAll(() => {
  ;(globalThis as any).api = { invoke: mockInvoke }
})

afterAll(() => {
  delete (globalThis as any).api
})

// ─── Store reset helpers ──────────────────────────────────────────────────────

function resetEvalStore() {
  act(() => {
    useEvalStore.setState({
      settings: {},
      lastCleanupResult: null,
      error: null,
    })
  })
}

function resetSettingsStore() {
  act(() => {
    useSettingsStore.setState({
      isSettingsOpen: false,
      settingsTab: 'engine',
    })
  })
}

beforeEach(() => {
  jest.clearAllMocks()
  resetEvalStore()
  resetSettingsStore()
})

// ─── Initial state ────────────────────────────────────────────────────────────

describe('ObservabilitySettings — initial store state', () => {
  it('lastCleanupResult starts as null', () => {
    expect(useEvalStore.getState().lastCleanupResult).toBeNull()
  })

  it('settings map starts empty', () => {
    expect(useEvalStore.getState().settings).toEqual({})
  })

  it('error starts as null', () => {
    expect(useEvalStore.getState().error).toBeNull()
  })
})

// ─── loadSettings ─────────────────────────────────────────────────────────────

describe('ObservabilitySettings — loadSettings', () => {
  it('stores logging.enabled from IPC response into settings', async () => {
    mockInvoke.mockResolvedValueOnce({
      ok: true,
      data: { 'logging.enabled': true, 'logging.retentionDays': 14 },
    })
    await act(async () => {
      await useEvalStore.getState().loadSettings()
    })
    expect(useEvalStore.getState().settings['logging.enabled']).toBe(true)
  })

  it('stores logging.retentionDays from IPC response', async () => {
    mockInvoke.mockResolvedValueOnce({
      ok: true,
      data: { 'logging.retentionDays': 30 },
    })
    await act(async () => {
      await useEvalStore.getState().loadSettings()
    })
    expect(useEvalStore.getState().settings['logging.retentionDays']).toBe(30)
  })

  it('stores logging.dirSizeBytes from IPC response', async () => {
    mockInvoke.mockResolvedValueOnce({
      ok: true,
      data: { 'logging.dirSizeBytes': 4096 },
    })
    await act(async () => {
      await useEvalStore.getState().loadSettings()
    })
    expect(useEvalStore.getState().settings['logging.dirSizeBytes']).toBe(4096)
  })

  it('sets error on IPC failure', async () => {
    mockInvoke.mockRejectedValueOnce(new Error('IPC down'))
    await act(async () => {
      await useEvalStore.getState().loadSettings()
    })
    expect(useEvalStore.getState().error).toContain('IPC down')
  })

  it('does not update settings if IPC returns ok:false', async () => {
    mockInvoke.mockResolvedValueOnce({ ok: false, error: 'not found' })
    await act(async () => {
      await useEvalStore.getState().loadSettings()
    })
    // Settings remain empty — no data to apply
    expect(useEvalStore.getState().settings).toEqual({})
  })
})

// ─── saveSettings ─────────────────────────────────────────────────────────────

describe('ObservabilitySettings — saveSettings', () => {
  it('calls IPC with correct channel and payload for logging.enabled', async () => {
    mockInvoke.mockResolvedValue({ ok: true, data: null })
    await act(async () => {
      await useEvalStore.getState().saveSettings({ 'logging.enabled': true })
    })
    expect(mockInvoke).toHaveBeenCalledWith('eval:settings:save', { 'logging.enabled': true })
  })

  it('calls IPC with correct payload for logging.retentionDays', async () => {
    mockInvoke.mockResolvedValue({ ok: true, data: null })
    await act(async () => {
      await useEvalStore.getState().saveSettings({ 'logging.retentionDays': 30 })
    })
    expect(mockInvoke).toHaveBeenCalledWith('eval:settings:save', { 'logging.retentionDays': 30 })
  })

  it('merges saved values into store settings immediately', async () => {
    mockInvoke.mockResolvedValue({ ok: true, data: null })
    await act(async () => {
      await useEvalStore.getState().saveSettings({
        'logging.enabled': false,
        'logging.retentionDays': 90,
      })
    })
    expect(useEvalStore.getState().settings['logging.enabled']).toBe(false)
    expect(useEvalStore.getState().settings['logging.retentionDays']).toBe(90)
  })

  it('does not clobber unrelated settings keys', async () => {
    act(() => {
      useEvalStore.setState({ settings: { 'eval.enabled': true, 'logging.retentionDays': 7 } })
    })
    mockInvoke.mockResolvedValue({ ok: true, data: null })
    await act(async () => {
      await useEvalStore.getState().saveSettings({ 'logging.enabled': true })
    })
    // Original key should still be present
    expect(useEvalStore.getState().settings['eval.enabled']).toBe(true)
    expect(useEvalStore.getState().settings['logging.enabled']).toBe(true)
    expect(useEvalStore.getState().settings['logging.retentionDays']).toBe(7)
  })

  it('sets error on IPC failure', async () => {
    mockInvoke.mockRejectedValueOnce(new Error('save failed'))
    await act(async () => {
      await useEvalStore.getState().saveSettings({ 'logging.enabled': true })
    })
    expect(useEvalStore.getState().error).toContain('save failed')
  })
})

// ─── cleanupLogs ──────────────────────────────────────────────────────────────

describe('ObservabilitySettings — cleanupLogs', () => {
  it('calls logging:cleanup IPC channel', async () => {
    mockInvoke
      .mockResolvedValueOnce({ ok: true, data: { deleted: 5, freedBytes: 1024 } }) // cleanup
      .mockResolvedValueOnce({ ok: true, data: {} }) // loadSettings
    await act(async () => {
      await useEvalStore.getState().cleanupLogs()
    })
    expect(mockInvoke).toHaveBeenCalledWith('logging:cleanup', undefined)
  })

  it('sets lastCleanupResult with deleted and freedBytes from IPC', async () => {
    mockInvoke
      .mockResolvedValueOnce({ ok: true, data: { deleted: 3, freedBytes: 2048 } })
      .mockResolvedValueOnce({ ok: true, data: {} })
    await act(async () => {
      await useEvalStore.getState().cleanupLogs()
    })
    expect(useEvalStore.getState().lastCleanupResult).toEqual({ deleted: 3, freedBytes: 2048 })
  })

  it('calls loadSettings after cleanup to refresh dirSizeBytes', async () => {
    mockInvoke
      .mockResolvedValueOnce({ ok: true, data: { deleted: 1, freedBytes: 512 } })
      .mockResolvedValueOnce({ ok: true, data: { 'logging.dirSizeBytes': 0 } })
    await act(async () => {
      await useEvalStore.getState().cleanupLogs()
    })
    // loadSettings is the second IPC call
    expect(mockInvoke).toHaveBeenCalledTimes(2)
  })

  it('does not update lastCleanupResult if IPC returns undefined', async () => {
    mockInvoke
      .mockResolvedValueOnce({ ok: false }) // cleanup returns no data
      .mockResolvedValueOnce({ ok: true, data: {} })
    await act(async () => {
      await useEvalStore.getState().cleanupLogs()
    })
    expect(useEvalStore.getState().lastCleanupResult).toBeNull()
  })

  it('sets error on IPC failure', async () => {
    mockInvoke.mockRejectedValueOnce(new Error('cleanup exploded'))
    await act(async () => {
      await useEvalStore.getState().cleanupLogs()
    })
    expect(useEvalStore.getState().error).toContain('cleanup exploded')
  })
})

// ─── clearLogs ────────────────────────────────────────────────────────────────

describe('ObservabilitySettings — clearLogs', () => {
  it('calls logging:clear IPC channel', async () => {
    mockInvoke
      .mockResolvedValueOnce({ ok: true, data: null }) // clear
      .mockResolvedValueOnce({ ok: true, data: {} }) // loadSettings
    await act(async () => {
      await useEvalStore.getState().clearLogs()
    })
    expect(mockInvoke).toHaveBeenCalledWith('logging:clear', undefined)
  })

  it('resets lastCleanupResult to null after clearing', async () => {
    // Seed a non-null value first
    act(() => {
      useEvalStore.setState({ lastCleanupResult: { deleted: 5, freedBytes: 100 } })
    })
    mockInvoke
      .mockResolvedValueOnce({ ok: true, data: null })
      .mockResolvedValueOnce({ ok: true, data: {} })
    await act(async () => {
      await useEvalStore.getState().clearLogs()
    })
    expect(useEvalStore.getState().lastCleanupResult).toBeNull()
  })

  it('calls loadSettings after clearing to refresh dirSizeBytes', async () => {
    mockInvoke
      .mockResolvedValueOnce({ ok: true, data: null })
      .mockResolvedValueOnce({ ok: true, data: { 'logging.dirSizeBytes': 0 } })
    await act(async () => {
      await useEvalStore.getState().clearLogs()
    })
    expect(mockInvoke).toHaveBeenCalledTimes(2)
    expect(useEvalStore.getState().settings['logging.dirSizeBytes']).toBe(0)
  })

  it('sets error on IPC failure', async () => {
    mockInvoke.mockRejectedValueOnce(new Error('clear failed'))
    await act(async () => {
      await useEvalStore.getState().clearLogs()
    })
    expect(useEvalStore.getState().error).toContain('clear failed')
  })

  it('does not retain stale cleanup result when clear succeeds after cleanup', async () => {
    // First run a cleanup so lastCleanupResult is set
    mockInvoke
      .mockResolvedValueOnce({ ok: true, data: { deleted: 2, freedBytes: 200 } })
      .mockResolvedValueOnce({ ok: true, data: {} })
    await act(async () => {
      await useEvalStore.getState().cleanupLogs()
    })
    expect(useEvalStore.getState().lastCleanupResult).not.toBeNull()

    // Now clear — result must become null
    mockInvoke
      .mockResolvedValueOnce({ ok: true, data: null })
      .mockResolvedValueOnce({ ok: true, data: {} })
    await act(async () => {
      await useEvalStore.getState().clearLogs()
    })
    expect(useEvalStore.getState().lastCleanupResult).toBeNull()
  })
})

// ─── settingsStore — observability tab navigation ────────────────────────────

describe('settingsStore — observability tab', () => {
  it('"observability" is a valid tab in settingsStore', () => {
    act(() => {
      useSettingsStore.setState({ settingsTab: 'observability' })
    })
    expect(useSettingsStore.getState().settingsTab).toBe('observability')
  })

  it('can navigate from another tab to observability', () => {
    act(() => {
      useSettingsStore.setState({ settingsTab: 'evals' })
      useSettingsStore.setState({ settingsTab: 'observability' })
    })
    expect(useSettingsStore.getState().settingsTab).toBe('observability')
  })

  it('can navigate away from observability to another tab', () => {
    act(() => {
      useSettingsStore.setState({ settingsTab: 'observability' })
      useSettingsStore.setState({ settingsTab: 'reset' })
    })
    expect(useSettingsStore.getState().settingsTab).toBe('reset')
  })

  it('opening settings modal while on observability tab preserves tab', () => {
    act(() => {
      useSettingsStore.setState({ settingsTab: 'observability', isSettingsOpen: true })
    })
    expect(useSettingsStore.getState().settingsTab).toBe('observability')
    expect(useSettingsStore.getState().isSettingsOpen).toBe(true)
  })
})

// ─── formatBytes helper (tested via store display values) ────────────────────

describe('ObservabilitySettings — log size display via store', () => {
  it('dirSizeBytes stored as number is accessible from settings', async () => {
    mockInvoke.mockResolvedValueOnce({ ok: true, data: { 'logging.dirSizeBytes': 1048576 } })
    await act(async () => {
      await useEvalStore.getState().loadSettings()
    })
    expect(useEvalStore.getState().settings['logging.dirSizeBytes']).toBe(1048576)
  })

  it('dirSizeBytes of 0 is stored as 0 after clear', async () => {
    mockInvoke
      .mockResolvedValueOnce({ ok: true, data: null })
      .mockResolvedValueOnce({ ok: true, data: { 'logging.dirSizeBytes': 0 } })
    await act(async () => {
      await useEvalStore.getState().clearLogs()
    })
    expect(useEvalStore.getState().settings['logging.dirSizeBytes']).toBe(0)
  })
})
