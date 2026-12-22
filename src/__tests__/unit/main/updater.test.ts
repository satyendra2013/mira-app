/**
 * Unit tests for main/updater.ts
 *
 * Verifies that setupUpdater correctly wires up all autoUpdater events,
 * forwards update-available to the renderer via webContents, and shows
 * the restart dialog on update-downloaded.
 */

jest.mock('electron-log', () => ({
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
  debug: jest.fn(),
}))
jest.mock('electron', () => ({
  app: { getPath: jest.fn().mockReturnValue('/tmp'), on: jest.fn() },
  BrowserWindow: jest.fn(),
  ipcMain: { handle: jest.fn(), on: jest.fn() },
  safeStorage: { isEncryptionAvailable: jest.fn().mockReturnValue(false) },
  dialog: { showMessageBox: jest.fn().mockResolvedValue({ response: 1 }), showErrorBox: jest.fn() },
  shell: { openExternal: jest.fn() },
  screen: { getPrimaryDisplay: jest.fn() },
  Menu: { buildFromTemplate: jest.fn(), setApplicationMenu: jest.fn() },
  Tray: jest.fn(),
  nativeImage: { createFromPath: jest.fn(), createEmpty: jest.fn() },
  Notification: Object.assign(
    jest.fn().mockImplementation(() => ({ show: jest.fn(), on: jest.fn() })),
    { isSupported: jest.fn().mockReturnValue(false) }
  ),
}))

// ─── Mock electron-updater — use jest.fn() inline to avoid TDZ ───────────────
jest.mock('electron-updater', () => ({
  autoUpdater: {
    on: jest.fn(),
    checkForUpdates: jest.fn().mockResolvedValue(undefined),
    quitAndInstall: jest.fn(),
    logger: null,
    autoDownload: true,
    autoInstallOnAppQuit: false,
  },
}))

import { setupUpdater } from '../../../main/updater'

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeWindow() {
  return {
    webContents: { send: jest.fn() },
    isDestroyed: jest.fn().mockReturnValue(false),
  } as any
}

/** Get the handler registered for a given autoUpdater event name */
function getHandler(eventName: string): (...args: any[]) => void {
  const { autoUpdater } = require('electron-updater')
  const mockOn = autoUpdater.on as jest.MockedFunction<any>
  const call = mockOn.mock.calls.find(([e]: [string]) => e === eventName)
  if (!call) throw new Error(`No handler registered for event: ${eventName}`)
  return call[1]
}

beforeEach(() => {
  jest.clearAllMocks()
  jest.useFakeTimers()
})

afterEach(() => {
  jest.useRealTimers()
})

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('setupUpdater', () => {
  it('registers all expected autoUpdater event handlers', () => {
    setupUpdater(makeWindow())

    const { autoUpdater } = require('electron-updater')
    const registeredEvents = (autoUpdater.on as jest.MockedFunction<any>).mock.calls.map(
      ([event]: [string]) => event
    )
    expect(registeredEvents).toContain('checking-for-update')
    expect(registeredEvents).toContain('update-available')
    expect(registeredEvents).toContain('update-not-available')
    expect(registeredEvents).toContain('error')
    expect(registeredEvents).toContain('download-progress')
    expect(registeredEvents).toContain('update-downloaded')
  })

  it('sets autoDownload to false after setup', () => {
    const { autoUpdater } = require('electron-updater')
    setupUpdater(makeWindow())
    expect(autoUpdater.autoDownload).toBe(false)
  })

  it('sets autoInstallOnAppQuit to true after setup', () => {
    const { autoUpdater } = require('electron-updater')
    setupUpdater(makeWindow())
    expect(autoUpdater.autoInstallOnAppQuit).toBe(true)
  })

  it('sends app:update-available to the renderer when update-available fires', () => {
    const win = makeWindow()
    setupUpdater(win)

    const handler = getHandler('update-available')
    handler({ version: '2.0.0' })

    expect(win.webContents.send).toHaveBeenCalledWith('app:update-available', { version: '2.0.0' })
  })

  it('checks for updates after the 8-second delay', async () => {
    setupUpdater(makeWindow())

    const { autoUpdater } = require('electron-updater')
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled()

    jest.advanceTimersByTime(8000)
    await Promise.resolve() // flush microtasks

    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1)
  })

  it('does not check for updates before the 8-second delay', () => {
    const { autoUpdater } = require('electron-updater')
    setupUpdater(makeWindow())
    jest.advanceTimersByTime(7999)
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled()
  })

  it('shows a dialog when update-downloaded fires', async () => {
    const { dialog } = require('electron')
    dialog.showMessageBox.mockResolvedValue({ response: 1 }) // "Later"

    setupUpdater(makeWindow())

    const handler = getHandler('update-downloaded')
    await handler({ version: '2.0.0' })

    expect(dialog.showMessageBox).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        title: 'Update Ready',
        buttons: expect.arrayContaining(['Restart Now', 'Later']),
      })
    )
  })

  it('calls quitAndInstall when user picks "Restart Now" (response 0)', async () => {
    const { dialog } = require('electron')
    const { autoUpdater } = require('electron-updater')
    dialog.showMessageBox.mockResolvedValue({ response: 0 })

    setupUpdater(makeWindow())

    const handler = getHandler('update-downloaded')
    await handler({ version: '2.0.0' })

    expect(autoUpdater.quitAndInstall).toHaveBeenCalledTimes(1)
  })

  it('does NOT call quitAndInstall when user picks "Later" (response 1)', async () => {
    const { dialog } = require('electron')
    const { autoUpdater } = require('electron-updater')
    dialog.showMessageBox.mockResolvedValue({ response: 1 })

    setupUpdater(makeWindow())

    const handler = getHandler('update-downloaded')
    await handler({ version: '2.0.0' })

    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled()
  })

  it('checking-for-update handler logs info', () => {
    setupUpdater(makeWindow())
    const log = require('electron-log')
    getHandler('checking-for-update')()
    expect(log.info).toHaveBeenCalledWith('Checking for updates...')
  })

  it('update-not-available handler logs info', () => {
    setupUpdater(makeWindow())
    const log = require('electron-log')
    getHandler('update-not-available')()
    expect(log.info).toHaveBeenCalledWith('App is up to date')
  })

  it('error handler logs error', () => {
    setupUpdater(makeWindow())
    const log = require('electron-log')
    const err = new Error('network fail')
    getHandler('error')(err)
    expect(log.error).toHaveBeenCalledWith('Auto-updater error:', err)
  })

  it('download-progress handler logs percent', () => {
    setupUpdater(makeWindow())
    const log = require('electron-log')
    getHandler('download-progress')({ percent: 42.7 })
    expect(log.info).toHaveBeenCalledWith('Download progress: 43%')
  })

  it('logs debug message when checkForUpdates rejects', async () => {
    const { autoUpdater } = require('electron-updater')
    const log = require('electron-log')
    autoUpdater.checkForUpdates.mockRejectedValueOnce(new Error('offline'))

    setupUpdater(makeWindow())
    jest.advanceTimersByTime(8000)
    await Promise.resolve()
    await Promise.resolve()

    expect(log.debug).toHaveBeenCalledWith('Update check failed (expected in dev):', 'offline')
  })
})
