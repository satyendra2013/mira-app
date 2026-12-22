/**
 * Unit tests for main/eval-notifications.ts
 *
 * Tests deduplication logic, all notification types, and fallback behaviour
 * when Notification is not supported — all with fake timers.
 */

// ─── Mock Electron Notification — factory must not reference outer vars ────
let isNotificationSupported = true

jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
jest.mock('electron', () => {
  const notifInstance = { show: jest.fn(), on: jest.fn() }
  const NotifCtor = jest.fn().mockImplementation(() => notifInstance)
  ;(NotifCtor as any).isSupported = () => isNotificationSupported
  return {
    Notification: NotifCtor,
    app: { getPath: jest.fn().mockReturnValue('/tmp'), on: jest.fn() },
    BrowserWindow: jest.fn(),
    ipcMain: { handle: jest.fn(), on: jest.fn() },
    safeStorage: { isEncryptionAvailable: jest.fn().mockReturnValue(false) },
    Menu: { buildFromTemplate: jest.fn(), setApplicationMenu: jest.fn() },
    Tray: jest.fn(),
    nativeImage: {
      createFromPath: jest.fn().mockReturnValue(''),
      createEmpty: jest.fn().mockReturnValue(''),
    },
    dialog: { showMessageBox: jest.fn(), showErrorBox: jest.fn() },
    shell: { openExternal: jest.fn() },
    screen: { getPrimaryDisplay: jest.fn() },
  }
})

import { EvalNotifications } from '../../../main/eval-notifications'

// Accessors for the mocked Notification constructor and last instance
function MockNotification() {
  return require('electron').Notification
}
function mockNotificationShow() {
  const i = new (require('electron').Notification)({})
  return i.show
}
function getLastNotifInstance() {
  const ctor = require('electron').Notification as jest.MockedFunction<any>
  const calls = ctor.mock.results
  return calls.length ? calls[calls.length - 1].value : null
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function makeNotifications(hasWindow = true) {
  const win = hasWindow
    ? ({
        show: jest.fn(),
        focus: jest.fn(),
        isDestroyed: jest.fn().mockReturnValue(false),
        webContents: { send: jest.fn() },
      } as any)
    : null
  return { notif: new EvalNotifications(win), win }
}

// ─── Tests ────────────────────────────────────────────────────────────────────

beforeEach(() => {
  jest.clearAllMocks()
  jest.useFakeTimers()
  isNotificationSupported = true
})

afterEach(() => {
  jest.useRealTimers()
})

describe('EvalNotifications — basic dispatch', () => {
  it('fires a Notification for notifyCriticalFailure', () => {
    const { notif } = makeNotifications()
    const NotifCtor = require('electron').Notification as jest.MockedFunction<any>
    notif.notifyCriticalFailure('abc123', 0)

    expect(NotifCtor).toHaveBeenCalledTimes(1)
    const args = NotifCtor.mock.calls[0][0]
    expect(args.title).toContain('Critical')
    expect(args.body).toContain('abc123'.slice(0, 8))
    expect(NotifCtor.mock.results[0].value.show).toHaveBeenCalledTimes(1)
  })

  it('fires a Notification for notifyRegression', () => {
    const { notif } = makeNotifications()
    const NotifCtor = require('electron').Notification as jest.MockedFunction<any>
    notif.notifyRegression('my-eval', 0.45, 0.8)

    expect(NotifCtor).toHaveBeenCalledTimes(1)
    const { body } = NotifCtor.mock.calls[0][0]
    expect(body).toContain('my-eval')
    expect(body).toContain('45.0')
    expect(body).toContain('80.0')
  })

  it('fires a Notification for notifyWorkerCrash', () => {
    const { notif } = makeNotifications()
    const NotifCtor = require('electron').Notification as jest.MockedFunction<any>
    notif.notifyWorkerCrash()

    expect(NotifCtor).toHaveBeenCalledTimes(1)
    expect(NotifCtor.mock.calls[0][0].title).toMatch(/crash/i)
  })

  it('fires a Notification for notifyThrottleProlonged', () => {
    const { notif } = makeNotifications()
    const NotifCtor = require('electron').Notification as jest.MockedFunction<any>
    notif.notifyThrottleProlonged(15)

    const { body } = NotifCtor.mock.calls[0][0]
    expect(body).toContain('15')
  })

  it('fires a Notification for notifyScoreBelowThreshold', () => {
    const { notif } = makeNotifications()
    const NotifCtor = require('electron').Notification as jest.MockedFunction<any>
    notif.notifyScoreBelowThreshold('score-eval', 0.3, 0.5)

    const { body } = NotifCtor.mock.calls[0][0]
    expect(body).toContain('score-eval')
    expect(body).toContain('30.0')
  })
})

describe('EvalNotifications — deduplication', () => {
  it('suppresses a second identical notification within the dedup window', () => {
    const { notif } = makeNotifications()
    const NotifCtor = require('electron').Notification as jest.MockedFunction<any>
    notif.notifyWorkerCrash()
    notif.notifyWorkerCrash()

    expect(NotifCtor).toHaveBeenCalledTimes(1)
  })

  it('fires again after the dedup window has elapsed', () => {
    const { notif } = makeNotifications()
    const NotifCtor = require('electron').Notification as jest.MockedFunction<any>
    notif.notifyWorkerCrash()

    jest.advanceTimersByTime(61 * 1000)

    notif.notifyWorkerCrash()

    expect(NotifCtor).toHaveBeenCalledTimes(2)
  })

  it('uses separate dedup keys for different eval names', () => {
    const { notif } = makeNotifications()
    const NotifCtor = require('electron').Notification as jest.MockedFunction<any>
    notif.notifyRegression('eval-a', 0.5, 0.8)
    notif.notifyRegression('eval-b', 0.4, 0.7)

    expect(NotifCtor).toHaveBeenCalledTimes(2)
  })

  it('deduplicates the same regression eval name independently', () => {
    const { notif } = makeNotifications()
    const NotifCtor = require('electron').Notification as jest.MockedFunction<any>
    notif.notifyRegression('eval-a', 0.5, 0.8)
    notif.notifyRegression('eval-a', 0.5, 0.8)

    expect(NotifCtor).toHaveBeenCalledTimes(1)
  })
})

describe('EvalNotifications — fallback when not supported', () => {
  it('does not construct a Notification when isSupported is false', () => {
    isNotificationSupported = false
    const { notif } = makeNotifications()
    const NotifCtor = require('electron').Notification as jest.MockedFunction<any>
    notif.notifyCriticalFailure('xyz', 0)

    expect(NotifCtor).not.toHaveBeenCalled()
  })

  it('logs instead when notifications are not supported', () => {
    isNotificationSupported = false
    const log = require('electron-log')
    const { notif } = makeNotifications()
    notif.notifyCriticalFailure('xyz', 0)

    expect(log.info).toHaveBeenCalled()
  })
})

describe('EvalNotifications — click handler', () => {
  it('registers an on-click handler that focuses the main window', () => {
    const { notif, win } = makeNotifications()
    const NotifCtor = require('electron').Notification as jest.MockedFunction<any>
    notif.notifyWorkerCrash()

    const instance = NotifCtor.mock.results[0].value
    const [event, handler] = instance.on.mock.calls[0]
    expect(event).toBe('click')

    handler()

    expect(win!.show).toHaveBeenCalled()
    expect(win!.focus).toHaveBeenCalled()
    expect(win!.webContents.send).toHaveBeenCalledWith('app:deep-link', { action: 'open-evals' })
  })

  it('does not throw when mainWindow is null', () => {
    const { notif } = makeNotifications(false)
    const NotifCtor = require('electron').Notification as jest.MockedFunction<any>
    notif.notifyWorkerCrash()

    const instance = NotifCtor.mock.results[0].value
    const [, handler] = instance.on.mock.calls[0]
    expect(() => handler()).not.toThrow()
  })
})
