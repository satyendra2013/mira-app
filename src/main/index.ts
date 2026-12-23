/**
 * Main process entry point.
 * Initializes the Electron application, creates the browser window,
 * sets up IPC handlers, spawns the RLM bridge, and configures the system tray.
 */

import {
  app,
  BrowserWindow,
  dialog,
  shell,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  protocol,
  net,
} from 'electron'
import { applyNativeTheme, windowBackgroundColor } from './window-theme'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import log from 'electron-log'

import { setupLogger } from './logger'
import { DatabaseManager } from './db'
import { RLMManager } from './rlm-manager'
import { NAEManager } from './nae-manager'
import { setupIpcHandlers } from './ipc-handlers'
import { setupNativeAgentIpcHandlers } from './native-agent-ipc-handlers'
import { setupTray } from './tray'
import { setupUpdater } from './updater'
import { EvalDatabaseManager } from './eval-db'
import { EvalCapture } from './eval-capture'
import { EvalWorkerManager } from './eval-worker-manager'
import { EvalRetention } from './eval-retention'
import { LogRetention, initLogDirs } from './log-retention'
import { APP_NAME } from '../shared/constants'
import { isSmokeTest, reportSmokeResult, runSmokeChecks } from './smoke-test'

// ─── Custom file-serving protocol ───────────────────────────────────────────
// Must be called before app.whenReady(). Allows the renderer to navigate an
// <iframe> to mira-file://<fileId> and have Electron serve the file content
// with the correct MIME type — required for native PDF rendering via PDFium.
protocol.registerSchemesAsPrivileged([
  { scheme: 'mira-file', privileges: { standard: true, secure: true, supportFetchAPI: true } },
])

// ─── Logger must be configured before anything else ──────────────────────────
setupLogger()

// Force the app name in all contexts — process.title covers the macOS menu bar
// in dev mode where the binary is still named "Electron".
app.name = 'MIRA'
app.setName('MIRA')
process.title = 'MIRA'

let mainWindow: BrowserWindow | null = null
let splashWindow: BrowserWindow | null = null

export let db: DatabaseManager
export let rlmManager: RLMManager
export let naeManager: NAEManager
export let evalDb: EvalDatabaseManager
export let evalWorkerManager: EvalWorkerManager

// ─── Create Splash Screen ────────────────────────────────────────────────────

function createSplashWindow(): BrowserWindow {
  const splash = new BrowserWindow({
    width: 400,
    height: 260,
    frame: false,
    transparent: true,
    resizable: false,
    center: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
    },
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    splash.loadURL(process.env['ELECTRON_RENDERER_URL'] + '/splash.html')
  } else {
    splash.loadFile(join(__dirname, '../renderer/splash.html'))
  }

  return splash
}

// ─── Create Main Window ───────────────────────────────────────────────────────

function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    frame: true,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    backgroundColor: windowBackgroundColor(),
    vibrancy: process.platform === 'darwin' ? 'under-window' : undefined,
    title: APP_NAME,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // Needed for preload to use Node APIs
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
    icon: is.dev
      ? join(__dirname, '../../resources/icons/icon.png')
      : join(process.resourcesPath, 'icons/icon.png'),
  })

  // Show window only after content is ready
  window.on('ready-to-show', () => {
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.close()
      splashWindow = null
    }
    window.show()
    if (is.dev) window.webContents.openDevTools({ mode: 'detach' })
  })

  // Handle external links — only hand safe protocols to the OS
  const openExternalSafe = (url: string): void => {
    try {
      if (['http:', 'https:', 'mailto:'].includes(new URL(url).protocol)) shell.openExternal(url)
    } catch {
      // ignore malformed URLs
    }
  }
  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternalSafe(url)
    return { action: 'deny' }
  })

  // Prevent navigation to external URLs
  window.webContents.on('will-navigate', (event, url) => {
    const allowedOrigins = ['http://localhost:', 'file://']
    if (!allowedOrigins.some((o) => url.startsWith(o))) {
      event.preventDefault()
      openExternalSafe(url)
    }
  })

  // macOS: Keep window in dock, don't actually close
  window.on('close', (event) => {
    if (process.platform === 'darwin' && !(app as any).isQuitting) {
      event.preventDefault()
      window.hide()
    }
  })

  // Load renderer
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    window.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    window.loadFile(join(__dirname, '../renderer/index.html'))
  }

  return window
}

// ─── macOS Dock ───────────────────────────────────────────────────────────────

function setupDockMenu(): void {
  if (process.platform !== 'darwin') return

  // Set the dock icon explicitly — required in dev mode because there is no
  // signed app bundle to supply the icon automatically.
  const iconPath = is.dev
    ? join(__dirname, '../../resources/icons/icon.png')
    : join(process.resourcesPath, 'icons/icon.png')
  app.dock?.setIcon(nativeImage.createFromPath(iconPath))

  const dockMenu = Menu.buildFromTemplate([
    {
      label: 'New Chat',
      click: () => mainWindow?.webContents.send('app:deep-link', { action: 'new-chat' }),
    },
  ])
  app.dock?.setMenu(dockMenu)
}

// ─── Application Menu (macOS menu bar) ───────────────────────────────────────
// Must be set explicitly — otherwise Electron uses "Electron" as the app name
// in the top-left menu regardless of app.name.

function setupAppMenu(): void {
  const isMac = process.platform === 'darwin'
  const template: Electron.MenuItemConstructorOptions[] = [
    // First item = the macOS "app menu" — its label is what appears top-left
    ...(isMac
      ? [
          {
            label: APP_NAME,
            submenu: [
              { label: `About ${APP_NAME}`, role: 'about' as const },
              { type: 'separator' as const },
              { label: 'Services', role: 'services' as const },
              { type: 'separator' as const },
              { label: `Hide ${APP_NAME}`, role: 'hide' as const, accelerator: 'Command+H' },
              { label: 'Hide Others', role: 'hideOthers' as const, accelerator: 'Command+Alt+H' },
              { label: 'Show All', role: 'unhide' as const },
              { type: 'separator' as const },
              { label: `Quit ${APP_NAME}`, role: 'quit' as const, accelerator: 'Command+Q' },
            ],
          },
        ]
      : []),
    {
      label: 'File',
      submenu: [isMac ? { role: 'close' as const } : { role: 'quit' as const }],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' as const },
        { role: 'redo' as const },
        { type: 'separator' as const },
        { role: 'cut' as const },
        { role: 'copy' as const },
        { role: 'paste' as const },
        { role: 'selectAll' as const },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' as const },
        { role: 'toggleDevTools' as const },
        { type: 'separator' as const },
        { role: 'resetZoom' as const },
        { role: 'zoomIn' as const },
        { role: 'zoomOut' as const },
        { type: 'separator' as const },
        { role: 'togglefullscreen' as const },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' as const },
        { role: 'zoom' as const },
        ...(isMac
          ? [{ type: 'separator' as const }, { role: 'front' as const }]
          : [{ role: 'close' as const }]),
      ],
    },
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

// ─── App lifecycle ────────────────────────────────────────────────────────────

// REQ-01b: Single-instance lock — prevents two instances writing to the same SQLite file
const gotTheLock = app.requestSingleInstanceLock()
if (!gotTheLock) {
  log.warn('Another MIRA instance is already running — quitting.')
  app.quit()
  process.exit(0)
}
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }
})

app
  .whenReady()
  .then(async () => {
    // Set application menu — must come first to override Electron's default
    setupAppMenu()

    // Set app user model ID for Windows notifications
    electronApp.setAppUserModelId(APP_NAME)

    // Optimize dev tools shortcut handling
    app.on('browser-window-created', (_, window) => {
      optimizer.watchWindowShortcuts(window)
    })

    // Initialize database
    db = new DatabaseManager()
    await db.initialize()
    log.info('Database initialized')

    // Match native chrome + window background to the saved theme before painting
    applyNativeTheme(db.getSettings().preferences?.theme)
    nativeTheme.on('updated', () => {
      const bg = windowBackgroundColor()
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) win.setBackgroundColor(bg)
      }
    })

    // Show splash while RLM initializes
    splashWindow = createSplashWindow()

    // Create main window
    mainWindow = createMainWindow()
    runSmokeChecks(mainWindow)

    // Initialize RLM manager
    rlmManager = new RLMManager(mainWindow)

    // Initialize NAE manager
    naeManager = new NAEManager(mainWindow, db)

    // Initialize eval framework (must happen before IPC handler registration)
    evalDb = new EvalDatabaseManager()
    await evalDb.initialize()
    const evalCapture = new EvalCapture(evalDb)
    evalWorkerManager = new EvalWorkerManager(evalDb, mainWindow)
    evalCapture.setOnCapture((payload) => evalWorkerManager.enqueueCapture(payload))
    rlmManager.setEvalCapture(evalCapture)
    naeManager.setEvalCapture(evalCapture)
    await evalWorkerManager.start()
    new EvalRetention(evalDb).start()

    // Structured run logging — init log dirs and restore persisted enabled state
    const userDataPath = app.getPath('userData')
    initLogDirs(userDataPath)
    const loggingEnabled = evalDb.getSetting<boolean>('logging.enabled', false)
    rlmManager.setLoggingEnabled(loggingEnabled)
    naeManager.setLoggingEnabled(loggingEnabled)
    new LogRetention(evalDb, userDataPath).start()

    // REQ-21b: Tear down eval IPC listeners when the window closes to prevent listener accumulation
    mainWindow.on('closed', () => {
      evalWorkerManager?.teardownIpcListeners(ipcMain)
    })

    // Register all IPC handlers (eval handlers included)
    setupIpcHandlers(ipcMain, mainWindow, db, rlmManager, {
      evalDb,
      evalWorkerManager,
      naeManager,
      evalCapture,
    })

    // Register NAE IPC handlers
    setupNativeAgentIpcHandlers(ipcMain, naeManager, db, mainWindow)

    // Register mira-file:// protocol — serves files from generated-files/ by opaque fileId.
    // The renderer never sees the actual file path; only the UUID crosses the boundary.
    protocol.handle('mira-file', async (request) => {
      try {
        const fileId = new URL(request.url).hostname
        const absPath = naeManager.resolveFileId(fileId)
        if (!absPath) return new Response('File not found', { status: 404 })
        const { pathToFileURL } = await import('url')
        return net.fetch(pathToFileURL(absPath).toString())
      } catch (e) {
        log.warn('[mira-file] protocol handler error:', e)
        return new Response('Internal error', { status: 500 })
      }
    })

    // Setup system tray
    setupTray(mainWindow, app)

    // Setup auto-updater
    // In CI the release isn't published yet, so the update feed would 404.
    if (!isSmokeTest) setupUpdater(mainWindow)

    // macOS dock menu
    setupDockMenu()

    // Start engines after a short delay (let renderer load first)
    setTimeout(async () => {
      // Smoke test checks the runtime directly; skip the first-run pip bootstrap.
      if (isSmokeTest) return
      const settings = db.getSettings()
      const naeActive = settings?.nae?.enabled === true

      // Only start RLM when it is the active engine.
      // When NAE is active, RLM stays idle — it will start when the user
      // switches engines via Settings, which triggers a reinitialize().
      if (!naeActive) {
        try {
          const rlm = settings.rlm
          await rlmManager.start({
            pythonPath: rlm.pythonPath || undefined,
            rlmPath: rlm.rlmPath || undefined,
            provider: rlm.provider || 'bedrock',
            modelId: rlm.modelId,
            region: rlm.awsRegion,
            baseUrl: rlm.baseUrl || undefined,
            temperature: rlm.temperature,
            maxTokens: rlm.maxTokens,
            maxIterations: rlm.maxIterations,
          })
        } catch (err) {
          log.error('Failed to start RLM manager:', err)
        }
      } else {
        log.info('NAE is the active engine — RLM startup skipped')
      }

      // Start NAE if enabled in settings
      try {
        if (naeActive) {
          log.info('NAE is enabled — starting…')
          await naeManager.start({
            provider: settings.nae!.provider,
            modelId: settings.nae!.modelId,
            baseUrl: settings.nae!.baseUrl,
            contextBudgetCeiling: settings.nae!.contextBudgetCeiling,
            maxOutputTokens: settings.nae!.maxOutputTokens,
            compactionWarnThreshold: settings.nae!.compactionWarnThreshold,
            maxSubAgents: settings.nae!.maxSubAgents,
            subAgentParallelism: settings.nae!.subAgentParallelism,
            mcpToolTimeout: settings.nae!.mcpToolTimeout,
          })
        } else {
          log.info('NAE is disabled in settings — skipping startup')
        }
      } catch (err) {
        log.error('Failed to start NAE manager:', err)
      }
    }, 1500)

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow()
      } else {
        mainWindow?.show()
      }
    })

    log.info(`${APP_NAME} started. PID: ${process.pid}`)
  })
  .catch((err) => {
    // Without this, a startup failure leaves an invisible background process and no window.
    log.error('Fatal startup error:', err)
    reportSmokeResult(false, [`fatal startup error: ${err?.stack || err}`])
    dialog.showErrorBox(
      `${APP_NAME} failed to start`,
      `${err?.message || err}\n\nLog file: ${log.transports.file.getFile().path}`
    )
    app.exit(1)
  })

// Shutdown cleanup — close databases and clear timers.
// Bridge processes are already killed by SIGINT — no need to await their shutdown.
let isShuttingDown = false
function shutdownResources(): void {
  if (isShuttingDown) return
  isShuttingDown = true
  log.info('App shutting down…')

  // Mark managers as shutting down and clear their timers synchronously
  if (rlmManager) {
    rlmManager.isShuttingDown = true
    rlmManager.clearTimers()
  }
  if (naeManager) {
    naeManager.isShuttingDown = true
    naeManager.clearTimers()
  }

  try {
    evalWorkerManager?.shutdown()
    evalDb?.close()
  } catch (err: any) {
    log.warn('Eval shutdown error:', err?.message || err)
  }

  try {
    db?.close()
  } catch (err: any) {
    log.warn('DB close error:', err?.message || err)
  }

  log.info('Shutdown complete')

  // Force exit — multiple setIntervals keep the event loop alive.
  // Use every available mechanism to ensure the process actually dies.
  app.exit(0)
  // If app.exit didn't work (e.g. in will-quit context), kill ourselves
  setImmediate(() => process.kill(process.pid, 'SIGKILL'))
}

async function promoteAllSessionMemory(): Promise<void> {
  try {
    const { promoteSessionById } = await import('./memory-promoter-ipc')
    const sessions = db?.listSessions() ?? []
    for (const session of sessions) {
      await promoteSessionById(session.id, db)
    }
  } catch (e) {
    log.warn('[shutdown] Failed to promote session memory:', e)
  }
}

app.on('before-quit', async () => {
  ;(app as any).isQuitting = true

  // Immediately prevent bridge managers from restarting crashed processes
  if (rlmManager) rlmManager.isShuttingDown = true
  if (naeManager) naeManager.isShuttingDown = true

  try {
    evalDb?.backup()
  } catch {
    /* ignore */
  }

  // Promote durable session memory into global stores before exit.
  await promoteAllSessionMemory()
})

app.on('will-quit', () => {
  shutdownResources()
})

// When running under electron-vite (dev mode), Ctrl+C kills the parent process
// which orphans the Electron app. Handle SIGINT/SIGTERM directly to ensure cleanup + exit.
process.on('SIGINT', () => {
  log.info('Received SIGINT')
  try {
    evalDb?.backup()
  } catch {
    /* ignore */
  }
  shutdownResources()
})
process.on('SIGTERM', () => {
  log.info('Received SIGTERM')
  try {
    evalDb?.backup()
  } catch {
    /* ignore */
  }
  shutdownResources()
})

// Dev only: if stdin closes, the parent (electron-vite) is gone. Packaged apps launched from
// Explorer/Finder have a closed or /dev/null stdin, which would make the app exit immediately.
if (is.dev) {
  process.stdin?.on('end', () => {
    log.info('Parent process stdin closed — exiting')
    try {
      evalDb?.backup()
    } catch {
      /* ignore */
    }
    shutdownResources()
  })
  process.stdin?.resume()
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
