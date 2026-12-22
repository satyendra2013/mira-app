/**
 * Manual Jest mock for the `electron` module.
 * Provides minimal stubs so main-process modules can be unit-tested
 * in a pure Node environment without a running Electron host.
 */

const safeStorage = {
  isEncryptionAvailable: jest.fn().mockReturnValue(false),
  encryptString: jest.fn((s: string) => Buffer.from(s)),
  decryptString: jest.fn((b: Buffer) => b.toString()),
}

const app = {
  getPath: jest.fn().mockReturnValue('/tmp/mira-test'),
  getVersion: jest.fn().mockReturnValue('0.1.0'),
  getName: jest.fn().mockReturnValue('MIRA'),
  name: 'MIRA',
  setName: jest.fn(),
  quit: jest.fn(),
  on: jest.fn(),
  whenReady: jest.fn().mockResolvedValue(undefined),
}

const ipcMain = {
  handle: jest.fn(),
  on: jest.fn(),
  removeAllListeners: jest.fn(),
}

const BrowserWindow = jest.fn().mockImplementation(() => ({
  loadURL: jest.fn(),
  loadFile: jest.fn(),
  webContents: {
    send: jest.fn(),
    openDevTools: jest.fn(),
  },
  on: jest.fn(),
  once: jest.fn(),
  show: jest.fn(),
  hide: jest.fn(),
  close: jest.fn(),
  isDestroyed: jest.fn().mockReturnValue(false),
  setIcon: jest.fn(),
}))

const Tray = jest.fn().mockImplementation(() => ({
  setToolTip: jest.fn(),
  setContextMenu: jest.fn(),
  on: jest.fn(),
}))

const Menu = {
  buildFromTemplate: jest.fn().mockReturnValue({}),
  setApplicationMenu: jest.fn(),
}

const nativeImage = {
  createFromPath: jest.fn().mockReturnValue({}),
  createFromBuffer: jest.fn().mockReturnValue({}),
}

const shell = {
  openExternal: jest.fn(),
  showItemInFolder: jest.fn(),
}

const dialog = {
  showOpenDialog: jest.fn().mockResolvedValue({ canceled: true, filePaths: [] }),
  showSaveDialog: jest.fn().mockResolvedValue({ canceled: true }),
  showMessageBox: jest.fn().mockResolvedValue({ response: 0 }),
}

export { app, ipcMain, BrowserWindow, Tray, Menu, nativeImage, shell, dialog, safeStorage }
