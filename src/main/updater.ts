/**
 * Auto-updater setup using electron-updater.
 * Checks for updates on app launch and notifies the user.
 */

import { autoUpdater } from 'electron-updater'
import { type BrowserWindow, dialog } from 'electron'
import log from 'electron-log'

export function setupUpdater(mainWindow: BrowserWindow): void {
  autoUpdater.logger = log
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = true

  autoUpdater.on('checking-for-update', () => {
    log.info('Checking for updates...')
  })

  autoUpdater.on('update-available', (info) => {
    log.info('Update available:', info.version)
    mainWindow.webContents.send('app:update-available', { version: info.version })
  })

  autoUpdater.on('update-not-available', () => {
    log.info('App is up to date')
  })

  autoUpdater.on('error', (err) => {
    log.error('Auto-updater error:', err)
  })

  autoUpdater.on('download-progress', (progress) => {
    log.info(`Download progress: ${Math.round(progress.percent)}%`)
  })

  autoUpdater.on('update-downloaded', (info) => {
    log.info('Update downloaded:', info.version)
    dialog
      .showMessageBox(mainWindow, {
        type: 'info',
        title: 'Update Ready',
        message: `MIRA ${info.version} has been downloaded.`,
        detail: 'Restart now to apply the update?',
        buttons: ['Restart Now', 'Later'],
        defaultId: 0,
      })
      .then(({ response }) => {
        if (response === 0) autoUpdater.quitAndInstall()
      })
  })

  // Check for updates in the background after startup
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch((err) => {
      log.debug('Update check failed (expected in dev):', err.message)
    })
  }, 8000)
}
