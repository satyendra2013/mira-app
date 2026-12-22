/**
 * System tray setup.
 */

import { Tray, Menu, nativeImage, app, type BrowserWindow } from 'electron'
import { join } from 'path'
import { is } from '@electron-toolkit/utils'
import { APP_NAME } from '../shared/constants'

let tray: Tray | null = null

export function setupTray(mainWindow: BrowserWindow, application: typeof app): void {
  const iconPath = is.dev
    ? join(app.getAppPath(), 'resources/icons/icon-tray.png')
    : join(process.resourcesPath, 'icons/icon-tray.png')

  try {
    const icon = nativeImage.createFromPath(iconPath)
    tray = new Tray(icon.resize({ width: 16, height: 16 }))
  } catch {
    // Fallback: create a simple image if icon file is missing
    const icon = nativeImage.createEmpty()
    tray = new Tray(icon)
  }

  tray.setToolTip(`${APP_NAME} — My Intelligent Retrieval Assistant`)
  updateTrayMenu(mainWindow, application)

  tray.on('click', () => {
    if (mainWindow.isVisible()) {
      mainWindow.focus()
    } else {
      mainWindow.show()
    }
  })
}

function updateTrayMenu(mainWindow: BrowserWindow, application: typeof app): void {
  if (!tray) return
  const menu = Menu.buildFromTemplate([
    {
      label: APP_NAME,
      enabled: false,
    },
    { type: 'separator' },
    {
      label: 'Open MIRA',
      click: () => {
        mainWindow.show()
        mainWindow.focus()
      },
    },
    {
      label: 'New Chat',
      accelerator: process.platform === 'darwin' ? 'Cmd+N' : 'Ctrl+N',
      click: () => {
        mainWindow.show()
        mainWindow.webContents.send('app:deep-link', { action: 'new-chat' })
      },
    },
    { type: 'separator' },
    {
      label: 'Quit MIRA',
      accelerator: process.platform === 'darwin' ? 'Cmd+Q' : 'Ctrl+Q',
      click: () => {
        ;(application as any).isQuitting = true
        application.quit()
      },
    },
  ])
  tray.setContextMenu(menu)
}

export function destroyTray(): void {
  tray?.destroy()
  tray = null
}
