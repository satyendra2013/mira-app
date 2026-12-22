/**
 * Unit tests for main/tray.ts
 *
 * Verifies that setupTray wires up the tray icon, tooltip, context menu,
 * and click handler correctly, without touching real Electron APIs.
 */

jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
jest.mock('@electron-toolkit/utils', () => ({ is: { dev: true } }))

// ─── Electron mock — all factories use inline jest.fn() to avoid TDZ ─────────
jest.mock('electron', () => ({
  Tray: jest.fn().mockImplementation(() => ({
    setToolTip: jest.fn(),
    setContextMenu: jest.fn(),
    on: jest.fn(),
    destroy: jest.fn(),
  })),
  Menu: {
    buildFromTemplate: jest.fn().mockReturnValue('built-menu'),
    setApplicationMenu: jest.fn(),
  },
  nativeImage: {
    createFromPath: jest
      .fn()
      .mockReturnValue({ resize: jest.fn().mockReturnValue('resized-icon') }),
    createEmpty: jest.fn().mockReturnValue('empty-icon'),
  },
  app: {
    getPath: jest.fn().mockReturnValue('/tmp'),
    getAppPath: jest.fn().mockReturnValue('/app'),
    on: jest.fn(),
    quit: jest.fn(),
  },
  ipcMain: { handle: jest.fn(), on: jest.fn() },
  safeStorage: { isEncryptionAvailable: jest.fn().mockReturnValue(false) },
  dialog: { showMessageBox: jest.fn(), showErrorBox: jest.fn() },
  shell: { openExternal: jest.fn() },
  BrowserWindow: jest.fn(),
  screen: { getPrimaryDisplay: jest.fn() },
}))

import { setupTray, destroyTray } from '../../../main/tray'

// Helpers to get the mock Tray class and last tray instance
function getTrayMock() {
  return require('electron').Tray as jest.MockedFunction<any>
}
function getTrayInstance() {
  const ctor = getTrayMock()
  return ctor.mock.results.length ? ctor.mock.results[ctor.mock.results.length - 1].value : null
}
function getNativeImageMock() {
  return require('electron').nativeImage
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeWindow() {
  return {
    isVisible: jest.fn().mockReturnValue(false),
    show: jest.fn(),
    focus: jest.fn(),
    webContents: { send: jest.fn() },
  } as any
}

function makeApp() {
  const { app } = require('electron')
  return app
}

beforeEach(() => {
  jest.clearAllMocks()
})

// ─── Tests ────────────────────────────────────────────────────────────────────

describe('setupTray', () => {
  it('creates a Tray instance', () => {
    setupTray(makeWindow(), makeApp())
    expect(getTrayMock()).toHaveBeenCalledTimes(1)
  })

  it('sets a tooltip on the tray', () => {
    setupTray(makeWindow(), makeApp())
    expect(getTrayInstance().setToolTip).toHaveBeenCalledWith(expect.stringContaining('MIRA'))
  })

  it('attaches a context menu', () => {
    setupTray(makeWindow(), makeApp())
    expect(getTrayInstance().setContextMenu).toHaveBeenCalledWith('built-menu')
  })

  it('registers a click event handler', () => {
    setupTray(makeWindow(), makeApp())
    expect(getTrayInstance().on).toHaveBeenCalledWith('click', expect.any(Function))
  })

  it('click shows the window when it is not visible', () => {
    const win = makeWindow()
    win.isVisible.mockReturnValue(false)
    setupTray(win, makeApp())

    const [, clickHandler] = getTrayInstance().on.mock.calls[0]
    clickHandler()

    expect(win.show).toHaveBeenCalled()
  })

  it('click focuses the window when it is already visible', () => {
    const win = makeWindow()
    win.isVisible.mockReturnValue(true)
    setupTray(win, makeApp())

    const [, clickHandler] = getTrayInstance().on.mock.calls[0]
    clickHandler()

    expect(win.focus).toHaveBeenCalled()
    expect(win.show).not.toHaveBeenCalled()
  })

  it('falls back to empty icon when createFromPath fails', () => {
    const nim = getNativeImageMock()
    nim.createFromPath.mockImplementationOnce(() => {
      throw new Error('icon file not found')
    })

    expect(() => setupTray(makeWindow(), makeApp())).not.toThrow()
    expect(nim.createEmpty).toHaveBeenCalled()
  })
})

describe('destroyTray', () => {
  it('does not throw when called before setupTray', () => {
    expect(() => destroyTray()).not.toThrow()
  })

  it('destroys the tray after setup', () => {
    setupTray(makeWindow(), makeApp())
    const instance = getTrayInstance()
    destroyTray()

    expect(instance.destroy).toHaveBeenCalledTimes(1)
  })
})

describe('setupTray — context menu item click handlers', () => {
  function getMenuItems() {
    const { Menu } = require('electron')
    const call = (Menu.buildFromTemplate as jest.Mock).mock.calls.at(-1)?.[0] as Array<any>
    return call ?? []
  }

  it('"Open MIRA" click shows and focuses the window', () => {
    const win = makeWindow()
    setupTray(win, makeApp())
    const openItem = getMenuItems().find((item: any) => item.label === 'Open MIRA')
    openItem?.click()
    expect(win.show).toHaveBeenCalled()
    expect(win.focus).toHaveBeenCalled()
  })

  it('"New Chat" click sends deep-link event', () => {
    const win = makeWindow()
    setupTray(win, makeApp())
    const newChatItem = getMenuItems().find((item: any) => item.label === 'New Chat')
    newChatItem?.click()
    expect(win.show).toHaveBeenCalled()
    expect(win.webContents.send).toHaveBeenCalledWith('app:deep-link', { action: 'new-chat' })
  })

  it('"Quit MIRA" click sets isQuitting and calls quit', () => {
    const win = makeWindow()
    const application = makeApp() as any
    setupTray(win, application)
    const quitItem = getMenuItems().find((item: any) => item.label === 'Quit MIRA')
    quitItem?.click()
    expect(application.isQuitting).toBe(true)
    expect(application.quit).toHaveBeenCalled()
  })
})
