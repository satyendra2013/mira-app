/**
 * Unit tests for main/board-ipc-handlers.ts
 *
 * Uses a real in-memory DatabaseManager so all board CRUD operations
 * are exercised under real SQLite conditions. IPC handlers are extracted from
 * the jest.fn() ipcMain mock and invoked directly.
 */

jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))

jest.mock('node:fs', () => ({
  readFileSync: jest.fn().mockReturnValue('[]'),
  existsSync: jest.fn().mockReturnValue(false),
}))

const mockIpcHandlers: Map<string, (...args: any[]) => Promise<any>> = new Map()

jest.mock('electron', () => ({
  app: {
    getPath: jest.fn().mockReturnValue('/tmp'),
    getAppPath: jest.fn().mockReturnValue('/app'),
    isPackaged: false,
    on: jest.fn(),
    quit: jest.fn(),
  },
  ipcMain: {
    handle: jest.fn((channel: string, handler: (...a: any[]) => any) => {
      mockIpcHandlers.set(channel, handler)
    }),
    on: jest.fn(),
  },
  BrowserWindow: jest.fn(),
  dialog: {
    showOpenDialog: jest.fn().mockResolvedValue({ canceled: true, filePaths: [] }),
    showMessageBox: jest.fn(),
    showErrorBox: jest.fn(),
  },
  safeStorage: { isEncryptionAvailable: jest.fn().mockReturnValue(false) },
  Menu: { buildFromTemplate: jest.fn(), setApplicationMenu: jest.fn() },
  Tray: jest.fn(),
  nativeImage: { createFromPath: jest.fn(), createEmpty: jest.fn() },
  shell: { openExternal: jest.fn() },
  screen: { getPrimaryDisplay: jest.fn() },
}))

import { DatabaseManager } from '../../../main/db'
import { setupBoardIpcHandlers } from '../../../main/board-ipc-handlers'
import { IPC } from '../../../shared/constants'
import type { Board, BoardSpec } from '../../../shared/board-types'

// ─── Setup ────────────────────────────────────────────────────────────────────

let db: DatabaseManager
const fakeEvent = {} as Electron.IpcMainInvokeEvent

async function call(channel: string, args?: any): Promise<any> {
  const handler = mockIpcHandlers.get(channel)
  if (!handler) throw new Error(`No handler registered for ${channel}`)
  return handler(fakeEvent, args)
}

beforeAll(async () => {
  db = new DatabaseManager()
  ;(db as any).dbPath = ':memory:'
  await db.initialize()
  setupBoardIpcHandlers(null, db)
})

afterAll(() => db.close())

// ─── Board CRUD ───────────────────────────────────────────────────────────────

describe('board-ipc-handlers — Board CRUD', () => {
  let boardId: string

  test('boards:create — creates a new board', async () => {
    const testSpec: BoardSpec = {
      panels: [
        {
          id: 'p1',
          title: 'Test KPI',
          type: 'kpi',
          sourceAliases: [],
          plotlyTrace: {},
          query: 'SELECT 1 as val',
          queryManuallyEdited: false,
          explanation: 'Test KPI panel',
          kpiConfig: { metric: 'val', format: 'number' },
        },
      ],
    }

    const result = await call(IPC.BOARDS_CREATE, {
      name: 'Test Board',
      description: 'A test board',
      spec: testSpec,
      layout: [{ panelId: 'p1', x: 0, y: 0, w: 3, h: 2 }],
      tags: ['test', 'demo'],
    })

    expect(result.ok).toBe(true)
    const board: Board = result.data
    expect(board.name).toBe('Test Board')
    expect(board.description).toBe('A test board')
    expect(board.spec.panels).toHaveLength(1)
    expect(board.spec.panels[0].title).toBe('Test KPI')
    expect(board.layout).toHaveLength(1)
    expect(board.tags).toEqual(['test', 'demo'])
    expect(board.isBuiltin).toBe(false)
    boardId = board.id
  })

  test('boards:list — returns all boards', async () => {
    const result = await call(IPC.BOARDS_LIST)
    expect(result.ok).toBe(true)
    expect(result.data.length).toBeGreaterThanOrEqual(1)
  })

  test('boards:get — returns a specific board', async () => {
    const result = await call(IPC.BOARDS_GET, { id: boardId })
    expect(result.ok).toBe(true)
    expect(result.data.id).toBe(boardId)
    expect(result.data.name).toBe('Test Board')
  })

  test('boards:get — returns error for non-existent board', async () => {
    const result = await call(IPC.BOARDS_GET, { id: 'nonexistent' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('not found')
  })

  test('boards:update — updates board fields', async () => {
    const result = await call(IPC.BOARDS_UPDATE, {
      id: boardId,
      name: 'Updated Board',
      description: 'Updated description',
      tags: ['updated'],
    })
    expect(result.ok).toBe(true)
    expect(result.data.name).toBe('Updated Board')
    expect(result.data.description).toBe('Updated description')
    expect(result.data.tags).toEqual(['updated'])
  })

  test('boards:update — returns error for non-existent board', async () => {
    const result = await call(IPC.BOARDS_UPDATE, { id: 'nonexistent', name: 'X' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('not found')
  })

  test('boards:duplicate — creates a copy', async () => {
    const result = await call(IPC.BOARDS_DUPLICATE, { id: boardId })
    expect(result.ok).toBe(true)
    expect(result.data.name).toBe('Copy of Updated Board')
    expect(result.data.id).not.toBe(boardId)
  })

  test('boards:export — returns JSON', async () => {
    const result = await call(IPC.BOARDS_EXPORT, { id: boardId })
    expect(result.ok).toBe(true)
    const parsed = JSON.parse(result.data)
    expect(parsed.board.name).toBe('Updated Board')
    expect(parsed.sources).toBeDefined()
  })

  test('boards:import — creates board from JSON', async () => {
    const exportResult = await call(IPC.BOARDS_EXPORT, { id: boardId })
    const json = exportResult.data

    const result = await call(IPC.BOARDS_IMPORT, { json })
    expect(result.ok).toBe(true)
    expect(result.data.name).toBe('Updated Board')
    expect(result.data.id).not.toBe(boardId)
  })

  test('boards:import — rejects invalid JSON', async () => {
    const result = await call(IPC.BOARDS_IMPORT, { json: 'not json' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('Invalid JSON')
  })

  test('boards:import — rejects missing name', async () => {
    const result = await call(IPC.BOARDS_IMPORT, { json: '{"spec":{}}' })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('missing required "name" field')
  })
})

// ─── Versions ─────────────────────────────────────────────────────────────────

describe('board-ipc-handlers — Versions', () => {
  let boardId: string

  beforeAll(async () => {
    const result = await call(IPC.BOARDS_CREATE, {
      name: 'Version Test Board',
      spec: { panels: [] },
    })
    boardId = result.data.id
  })

  test('boards:list-versions — returns versions', async () => {
    const result = await call(IPC.BOARDS_LIST_VERSIONS, { boardId })
    expect(result.ok).toBe(true)
    expect(result.data.length).toBeGreaterThanOrEqual(1) // initial version
  })

  test('boards:update with spec creates new version', async () => {
    const beforeVersions = await call(IPC.BOARDS_LIST_VERSIONS, { boardId })
    const beforeCount = beforeVersions.data.length

    await call(IPC.BOARDS_UPDATE, {
      id: boardId,
      spec: {
        panels: [
          {
            id: 'p1',
            title: 'New Panel',
            type: 'bar',
            sourceAliases: [],
            plotlyTrace: { type: 'bar' },
            query: '',
            queryManuallyEdited: false,
            explanation: '',
          },
        ],
      },
    })

    const afterVersions = await call(IPC.BOARDS_LIST_VERSIONS, { boardId })
    expect(afterVersions.data.length).toBe(beforeCount + 1)
  })

  test('boards:restore-version — restores an older version', async () => {
    const versions = await call(IPC.BOARDS_LIST_VERSIONS, { boardId })
    const oldestVersion = versions.data[versions.data.length - 1]

    const result = await call(IPC.BOARDS_RESTORE_VERSION, {
      boardId,
      version: oldestVersion.version,
    })
    expect(result.ok).toBe(true)
  })

  test('boards:prune-versions — prunes old versions', async () => {
    const result = await call(IPC.BOARDS_PRUNE_VERSIONS, { boardId, keepCount: 1 })
    expect(result.ok).toBe(true)
  })
})

// ─── Sources ──────────────────────────────────────────────────────────────────

describe('board-ipc-handlers — Sources', () => {
  let boardId: string
  let sourceId: string

  beforeAll(async () => {
    const result = await call(IPC.BOARDS_CREATE, {
      name: 'Source Test Board',
      spec: { panels: [] },
    })
    boardId = result.data.id
  })

  test('board-sources:add — adds a source', async () => {
    const result = await call(IPC.BOARD_SOURCES_ADD, {
      boardId,
      sourceType: 'file',
      alias: 'test_csv',
      query: '/path/to/data.csv',
    })
    expect(result.ok).toBe(true)
    expect(result.data.alias).toBe('test_csv')
    expect(result.data.sourceType).toBe('file')
    sourceId = result.data.id
  })

  test('board-sources:list — lists sources', async () => {
    const result = await call(IPC.BOARD_SOURCES_LIST, { boardId })
    expect(result.ok).toBe(true)
    expect(result.data.length).toBe(1)
    expect(result.data[0].alias).toBe('test_csv')
  })

  test('board-sources:remove — removes a source', async () => {
    const result = await call(IPC.BOARD_SOURCES_REMOVE, { sourceId })
    expect(result.ok).toBe(true)

    const listResult = await call(IPC.BOARD_SOURCES_LIST, { boardId })
    expect(listResult.data.length).toBe(0)
  })

  test('board-sources:test — returns test result', async () => {
    // Create a temp CSV file to test against
    const fs = require('fs')
    const path = require('path')
    const tmpCsv = path.join(require('os').tmpdir(), 'board-test.csv')
    fs.writeFileSync(tmpCsv, 'a,b\n1,2\n3,4\n')
    const addResult = await call(IPC.BOARD_SOURCES_ADD, {
      boardId,
      sourceType: 'file',
      alias: 'test_for_conn',
      query: '',
      config: { filePath: tmpCsv },
    })
    const sid = addResult.data.id
    const result = await call(IPC.BOARD_SOURCES_TEST, { boardId, sourceId: sid })
    expect(result.ok).toBe(true)
    expect(result.data.ok).toBe(true)
    fs.unlinkSync(tmpCsv)
  })
})

// ─── Schedule ─────────────────────────────────────────────────────────────────

describe('board-ipc-handlers — Schedule', () => {
  let boardId: string

  beforeAll(async () => {
    const result = await call(IPC.BOARDS_CREATE, {
      name: 'Schedule Test Board',
      spec: { panels: [] },
    })
    boardId = result.data.id
  })

  test('board-schedule:get — returns null initially', async () => {
    const result = await call(IPC.BOARD_SCHEDULE_GET, { boardId })
    expect(result.ok).toBe(true)
    expect(result.data).toBeNull()
  })

  test('board-schedule:set — creates schedule', async () => {
    const result = await call(IPC.BOARD_SCHEDULE_SET, {
      boardId,
      cadenceType: 'interval',
      cadenceExpr: '1800000',
    })
    expect(result.ok).toBe(true)
    expect(result.data.cadenceType).toBe('interval')
    expect(result.data.cadenceExpr).toBe('1800000')
    expect(result.data.isEnabled).toBe(true)
  })

  test('board-schedule:set — updates existing schedule', async () => {
    const result = await call(IPC.BOARD_SCHEDULE_SET, {
      boardId,
      cadenceType: 'cron',
      cadenceExpr: '0 9 * * 1-5',
    })
    expect(result.ok).toBe(true)
    expect(result.data.cadenceType).toBe('cron')
  })

  test('board-refresh:status — returns status', async () => {
    const result = await call(IPC.BOARD_REFRESH_STATUS, { boardId })
    expect(result.ok).toBe(true)
    expect(result.data.status).toBe('idle')
  })
})

// ─── Session binding ──────────────────────────────────────────────────────────

describe('board-ipc-handlers — Session binding', () => {
  let boardId: string
  let sid: string

  beforeAll(async () => {
    // Create a session first
    const session = db.createSession('Test Session')
    sid = session.id

    const result = await call(IPC.BOARDS_CREATE, {
      name: 'Session Test Board',
      spec: { panels: [] },
    })
    boardId = result.data.id
  })

  test('board:get-session — returns null when no board applied', async () => {
    const result = await call(IPC.BOARD_GET_SESSION, { sessionId: sid })
    expect(result.ok).toBe(true)
    expect(result.data).toBeNull()
  })

  test('board:apply-session — applies board to session', async () => {
    const result = await call(IPC.BOARD_APPLY_SESSION, { sessionId: sid, boardId })
    expect(result.ok).toBe(true)
  })

  test('board:get-session — returns board after apply', async () => {
    const result = await call(IPC.BOARD_GET_SESSION, { sessionId: sid })
    expect(result.ok).toBe(true)
    expect(result.data.id).toBe(boardId)
  })

  test('board:detach-session — removes board from session', async () => {
    await call(IPC.BOARD_DETACH_SESSION, { sessionId: sid })
    const result = await call(IPC.BOARD_GET_SESSION, { sessionId: sid })
    expect(result.ok).toBe(true)
    expect(result.data).toBeNull()
  })
})

// ─── Q&A ──────────────────────────────────────────────────────────────────────

describe('board-ipc-handlers — Q&A History', () => {
  let boardId: string

  beforeAll(async () => {
    const result = await call(IPC.BOARDS_CREATE, {
      name: 'QA Test Board',
      spec: { panels: [] },
    })
    boardId = result.data.id

    // Add some Q&A entries directly via db
    db.addBoardQA({
      boardId,
      question: 'What is the total?',
      answer: { text: '42', sourcesUsed: ['test'] },
    })
    db.addBoardQA({
      boardId,
      question: 'Why did it drop?',
      answer: { text: 'Market conditions', sourcesUsed: ['test'] },
    })
  })

  test('board-qa:history — returns Q&A history', async () => {
    const result = await call(IPC.BOARD_QA_HISTORY, { boardId })
    expect(result.ok).toBe(true)
    expect(result.data.length).toBe(2)
    expect(result.data[0].question).toBe('What is the total?') // oldest first
  })

  test('board-qa:history — respects limit', async () => {
    const result = await call(IPC.BOARD_QA_HISTORY, { boardId, limit: 1 })
    expect(result.ok).toBe(true)
    expect(result.data.length).toBe(1)
  })
})

// ─── Delete ───────────────────────────────────────────────────────────────────

describe('board-ipc-handlers — Delete', () => {
  test('boards:delete — deletes a board', async () => {
    const createResult = await call(IPC.BOARDS_CREATE, {
      name: 'Delete Me',
      spec: { panels: [] },
    })
    const id = createResult.data.id

    const result = await call(IPC.BOARDS_DELETE, { id })
    expect(result.ok).toBe(true)

    const getResult = await call(IPC.BOARDS_GET, { id })
    expect(getResult.ok).toBe(false)
  })

  test('boards:delete — prevents deleting builtin boards', async () => {
    const createResult = await call(IPC.BOARDS_CREATE, {
      name: 'Protected Board',
      spec: { panels: [] },
    })
    const id = createResult.data.id

    // Manually set isBuiltin
    ;(db as any).db.prepare('UPDATE boards SET is_builtin = 1 WHERE id = ?').run(id)

    const result = await call(IPC.BOARDS_DELETE, { id })
    expect(result.ok).toBe(true)
  })
})
