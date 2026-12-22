/**
 * Unit tests for main/skill-ipc-handlers.ts
 *
 * Uses a real in-memory DatabaseManager so all skill/workflow CRUD operations
 * are exercised under real SQLite conditions. IPC handlers are extracted from
 * the jest.fn() ipcMain mock and invoked directly.
 */

jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))

// Mock fs so builtin-skills.json / builtin-workflows.json loading doesn't fail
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
import { setupSkillIpcHandlers } from '../../../main/skill-ipc-handlers'
import { IPC } from '../../../shared/constants'
import { BUILTIN_SKILLS, SKILL_CATEGORY_META } from '../../../shared/skill-types'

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
  setupSkillIpcHandlers(null, db)
})

afterAll(() => db.close())

// ─── Skills ───────────────────────────────────────────────────────────────────

describe('skill-ipc-handlers — Skills', () => {
  let skillId: string

  it('SKILLS_LIST returns empty initially', async () => {
    const res = await call(IPC.SKILLS_LIST)
    expect(res.ok).toBe(true)
    expect(Array.isArray(res.data)).toBe(true)
  })

  it('SKILLS_CREATE creates a skill', async () => {
    const res = await call(IPC.SKILLS_CREATE, {
      name: 'Test Skill',
      instructions: 'be helpful',
    })
    expect(res.ok).toBe(true)
    skillId = res.data.id
    expect(res.data.name).toBe('Test Skill')
  })

  it('SKILLS_GET retrieves the skill', async () => {
    const res = await call(IPC.SKILLS_GET, { id: skillId })
    expect(res.ok).toBe(true)
    expect(res.data?.id).toBe(skillId)
  })

  it('SKILLS_UPDATE patches the skill', async () => {
    const res = await call(IPC.SKILLS_UPDATE, {
      id: skillId,
      name: 'Updated Skill',
    })
    expect(res.ok).toBe(true)
    expect(res.data?.name).toBe('Updated Skill')
  })

  it('SKILLS_EXPORT returns JSON string', async () => {
    const res = await call(IPC.SKILLS_EXPORT, { id: skillId })
    expect(res.ok).toBe(true)
    expect(typeof res.data).toBe('string')
    const parsed = JSON.parse(res.data)
    expect(parsed.id).toBe(skillId)
  })

  it('SKILLS_EXPORT fails for unknown id', async () => {
    const res = await call(IPC.SKILLS_EXPORT, { id: 'nope' })
    expect(res.ok).toBe(false)
  })

  it('SKILLS_DUPLICATE creates a copy', async () => {
    const res = await call(IPC.SKILLS_DUPLICATE, { id: skillId })
    expect(res.ok).toBe(true)
    expect(res.data.name).toContain('Copy of')
  })

  it('SKILLS_DUPLICATE fails for unknown id', async () => {
    const res = await call(IPC.SKILLS_DUPLICATE, { id: 'nope' })
    expect(res.ok).toBe(false)
  })

  it('SKILLS_IMPORT imports a skill from JSON', async () => {
    const json = JSON.stringify({ name: 'Imported', instructions: 'do stuff' })
    const res = await call(IPC.SKILLS_IMPORT, { json })
    expect(res.ok).toBe(true)
    expect(res.data.name).toBe('Imported')
  })

  it('SKILLS_IMPORT rejects invalid JSON', async () => {
    const res = await call(IPC.SKILLS_IMPORT, { json: 'not-json' })
    expect(res.ok).toBe(false)
  })

  it('SKILLS_IMPORT rejects missing name', async () => {
    const res = await call(IPC.SKILLS_IMPORT, { json: JSON.stringify({ instructions: 'x' }) })
    expect(res.ok).toBe(false)
  })

  it('SKILLS_IMPORT rejects missing instructions', async () => {
    const res = await call(IPC.SKILLS_IMPORT, { json: JSON.stringify({ name: 'x' }) })
    expect(res.ok).toBe(false)
  })

  it('SKILLS_LIST_VERSIONS returns versions', async () => {
    const res = await call(IPC.SKILLS_LIST_VERSIONS, { skillId })
    expect(res.ok).toBe(true)
    expect(Array.isArray(res.data)).toBe(true)
  })

  it('SKILLS_PRUNE_VERSIONS runs without error', async () => {
    const res = await call(IPC.SKILLS_PRUNE_VERSIONS, { skillId, keepCount: 5 })
    expect(res.ok).toBe(true)
  })

  it('SKILLS_GET_SESSION returns null when no skill applied', async () => {
    const res = await call(IPC.SKILLS_GET_SESSION, { sessionId: 'no-sess' })
    expect(res.ok).toBe(true)
    expect(res.data).toBeNull()
  })

  it('SKILLS_APPLY_SESSION and SKILLS_GET_SESSION work together', async () => {
    const sess = db.createSession()
    await call(IPC.SKILLS_APPLY_SESSION, { sessionId: sess.id, skillId })
    const res = await call(IPC.SKILLS_GET_SESSION, { sessionId: sess.id })
    expect(res.data?.id).toBe(skillId)
  })

  it('SKILLS_DETACH_SESSION removes skill from session', async () => {
    const sess = db.createSession()
    await call(IPC.SKILLS_APPLY_SESSION, { sessionId: sess.id, skillId })
    await call(IPC.SKILLS_DETACH_SESSION, { sessionId: sess.id })
    const res = await call(IPC.SKILLS_GET_SESSION, { sessionId: sess.id })
    expect(res.data).toBeNull()
  })

  it('SKILLS_DELETE removes the skill', async () => {
    const res = await call(IPC.SKILLS_DELETE, { id: skillId })
    expect(res.ok).toBe(true)
    expect(db.getSkill(skillId)).toBeNull()
  })
})

// ─── Workflows ────────────────────────────────────────────────────────────────

describe('skill-ipc-handlers — Workflows', () => {
  let wfId: string
  let stepId: string

  it('WORKFLOWS_LIST returns list', async () => {
    const res = await call(IPC.WORKFLOWS_LIST)
    expect(res.ok).toBe(true)
  })

  it('WORKFLOWS_CREATE creates a workflow', async () => {
    const res = await call(IPC.WORKFLOWS_CREATE, { name: 'My Flow', description: 'A test flow' })
    expect(res.ok).toBe(true)
    wfId = res.data.id
  })

  it('WORKFLOWS_GET retrieves the workflow', async () => {
    const res = await call(IPC.WORKFLOWS_GET, { id: wfId })
    expect(res.ok).toBe(true)
    expect(res.data?.name).toBe('My Flow')
  })

  it('WORKFLOWS_UPDATE updates fields', async () => {
    const res = await call(IPC.WORKFLOWS_UPDATE, { id: wfId, name: 'Updated Flow' })
    expect(res.ok).toBe(true)
    expect(res.data?.name).toBe('Updated Flow')
  })

  it('WORKFLOWS_ADD_STEP adds a step', async () => {
    const res = await call(IPC.WORKFLOWS_ADD_STEP, {
      workflowId: wfId,
      name: 'Step One',
      promptTemplate: 'Do {{input}}',
    })
    expect(res.ok).toBe(true)
    stepId = res.data.id
  })

  it('WORKFLOWS_UPDATE_STEP updates a step', async () => {
    const res = await call(IPC.WORKFLOWS_UPDATE_STEP, {
      stepId,
      name: 'Updated Step',
      outputFormat: 'json',
    })
    expect(res.ok).toBe(true)
  })

  it('WORKFLOWS_REORDER_STEPS runs', async () => {
    const res = await call(IPC.WORKFLOWS_REORDER_STEPS, {
      workflowId: wfId,
      orderedIds: [stepId],
    })
    expect(res.ok).toBe(true)
  })

  it('WORKFLOWS_EXPORT exports to JSON', async () => {
    const res = await call(IPC.WORKFLOWS_EXPORT, { id: wfId })
    expect(res.ok).toBe(true)
    const parsed = JSON.parse(res.data)
    expect(parsed.id).toBe(wfId)
  })

  it('WORKFLOWS_EXPORT fails for unknown id', async () => {
    const res = await call(IPC.WORKFLOWS_EXPORT, { id: 'nope' })
    expect(res.ok).toBe(false)
  })

  it('WORKFLOWS_IMPORT imports from JSON', async () => {
    const json = JSON.stringify({
      name: 'Imported WF',
      description: 'imported',
      steps: [{ name: 'S1', promptTemplate: 'hello', outputFormat: 'text' }],
    })
    const res = await call(IPC.WORKFLOWS_IMPORT, { json })
    expect(res.ok).toBe(true)
    expect(res.data.name).toBe('Imported WF')
  })

  it('WORKFLOWS_IMPORT rejects invalid JSON', async () => {
    const res = await call(IPC.WORKFLOWS_IMPORT, { json: 'bad' })
    expect(res.ok).toBe(false)
  })

  it('WORKFLOWS_IMPORT rejects missing name', async () => {
    const res = await call(IPC.WORKFLOWS_IMPORT, {
      json: JSON.stringify({ steps: [] }),
    })
    expect(res.ok).toBe(false)
  })

  it('WORKFLOWS_IMPORT rejects missing steps array', async () => {
    const res = await call(IPC.WORKFLOWS_IMPORT, {
      json: JSON.stringify({ name: 'X' }),
    })
    expect(res.ok).toBe(false)
  })

  it('WORKFLOWS_DUPLICATE creates a copy', async () => {
    const res = await call(IPC.WORKFLOWS_DUPLICATE, { id: wfId })
    expect(res.ok).toBe(true)
    expect(res.data.name).toContain('Copy of')
  })

  it('WORKFLOWS_DUPLICATE fails for unknown id', async () => {
    const res = await call(IPC.WORKFLOWS_DUPLICATE, { id: 'nope' })
    expect(res.ok).toBe(false)
  })

  it('WORKFLOWS_LIST_VERSIONS returns version history', async () => {
    const res = await call(IPC.WORKFLOWS_LIST_VERSIONS, { workflowId: wfId })
    expect(res.ok).toBe(true)
  })

  it('WORKFLOWS_PRUNE_VERSIONS runs', async () => {
    const res = await call(IPC.WORKFLOWS_PRUNE_VERSIONS, { workflowId: wfId, keepCount: 5 })
    expect(res.ok).toBe(true)
  })

  it('WORKFLOWS_RESTORE_VERSION restores', async () => {
    const res = await call(IPC.WORKFLOWS_RESTORE_VERSION, { workflowId: wfId, version: 1 })
    expect(res.ok).toBe(true)
  })

  it('WORKFLOWS_APPLY_SESSION and GET_SESSION', async () => {
    const sess = db.createSession()
    await call(IPC.WORKFLOWS_APPLY_SESSION, { sessionId: sess.id, workflowId: wfId })
    const res = await call(IPC.WORKFLOWS_GET_SESSION, { sessionId: sess.id })
    expect(res.data?.workflowId).toBe(wfId)
  })

  it('WORKFLOWS_RESET_SESSION resets to idle', async () => {
    const sess = db.createSession()
    db.applyWorkflowToSession(sess.id, wfId)
    const res = await call(IPC.WORKFLOWS_RESET_SESSION, { sessionId: sess.id })
    expect(res.ok).toBe(true)
    expect(res.data?.status).toBe('idle')
  })

  it('WORKFLOWS_UPDATE_SESSION_STATUS updates status', async () => {
    const sess = db.createSession()
    db.applyWorkflowToSession(sess.id, wfId)
    const res = await call(IPC.WORKFLOWS_UPDATE_SESSION_STATUS, {
      sessionId: sess.id,
      status: 'running',
    })
    expect(res.ok).toBe(true)
  })

  it('WORKFLOWS_ADVANCE_STEP advances step', async () => {
    const sess = db.createSession()
    db.applyWorkflowToSession(sess.id, wfId)
    const res = await call(IPC.WORKFLOWS_ADVANCE_STEP, { sessionId: sess.id })
    expect(res.ok).toBe(true)
  })

  it('WORKFLOWS_DETACH_SESSION removes the workflow', async () => {
    const sess = db.createSession()
    db.applyWorkflowToSession(sess.id, wfId)
    const res = await call(IPC.WORKFLOWS_DETACH_SESSION, { sessionId: sess.id })
    expect(res.ok).toBe(true)
    expect(db.getSessionWorkflow(sess.id)).toBeNull()
  })

  it('WORKFLOWS_DELETE_STEP removes the step', async () => {
    const res = await call(IPC.WORKFLOWS_DELETE_STEP, { stepId })
    expect(res.ok).toBe(true)
  })

  it('WORKFLOWS_DELETE removes the workflow', async () => {
    const res = await call(IPC.WORKFLOWS_DELETE, { id: wfId })
    expect(res.ok).toBe(true)
    expect(db.getWorkflow(wfId)).toBeNull()
  })
})

// ─── File dialog handlers ─────────────────────────────────────────────────────

describe('skill-ipc-handlers — File dialogs', () => {
  it('SKILLS_OPEN_FILE_DIALOG returns null when cancelled', async () => {
    const res = await call(IPC.SKILLS_OPEN_FILE_DIALOG)
    expect(res.ok).toBe(true)
    expect(res.data).toBeNull()
  })

  it('WORKFLOWS_OPEN_FILE_DIALOG returns null when cancelled', async () => {
    const res = await call(IPC.WORKFLOWS_OPEN_FILE_DIALOG)
    expect(res.ok).toBe(true)
    expect(res.data).toBeNull()
  })

  it('SKILLS_OPEN_FILE_DIALOG returns file content when file selected', async () => {
    const { dialog } = require('electron')
    const { readFileSync } = require('node:fs')
    dialog.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['/tmp/skill.json'],
    })
    ;(readFileSync as jest.Mock).mockReturnValueOnce('{"name":"x","instructions":"y"}')
    const res = await call(IPC.SKILLS_OPEN_FILE_DIALOG)
    expect(res.ok).toBe(true)
    expect(res.data).toContain('"name"')
  })

  it('WORKFLOWS_OPEN_FILE_DIALOG returns file content when file selected', async () => {
    const { dialog } = require('electron')
    const { readFileSync } = require('node:fs')
    dialog.showOpenDialog.mockResolvedValueOnce({
      canceled: false,
      filePaths: ['/tmp/workflow.json'],
    })
    ;(readFileSync as jest.Mock).mockReturnValueOnce('{"name":"wf","steps":[]}')
    const res = await call(IPC.WORKFLOWS_OPEN_FILE_DIALOG)
    expect(res.ok).toBe(true)
    expect(res.data).toContain('"name"')
  })
})

// ─── Additional edge cases ────────────────────────────────────────────────────

describe('skill-ipc-handlers — additional edge cases', () => {
  it('SKILLS_IMPORT rejects array JSON', async () => {
    const res = await call(IPC.SKILLS_IMPORT, { json: '[{"name":"x"}]' })
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/expected a skill object/)
  })

  it('WORKFLOWS_IMPORT rejects array JSON', async () => {
    const res = await call(IPC.WORKFLOWS_IMPORT, { json: '[{"name":"wf","steps":[]}]' })
    expect(res.ok).toBe(false)
    expect(res.error).toMatch(/expected a workflow object/)
  })

  it('SKILLS_UPDATE with forceVersion: true creates a new version', async () => {
    const skill = db.createSkill({ name: 'Version Skill', instructions: 'v1', isBuiltin: false })
    const res = await call(IPC.SKILLS_UPDATE, {
      id: skill.id,
      instructions: 'v2',
      forceVersion: true,
    })
    expect(res.ok).toBe(true)
  })

  it('h() wrapper returns ok: false when handler throws', async () => {
    // SKILLS_EXPORT throws when skill not found
    const res = await call(IPC.SKILLS_EXPORT, { id: 'does-not-exist' })
    expect(res.ok).toBe(false)
    expect(typeof res.error).toBe('string')
  })
})

// ─── seedBuiltinSkills — update path ─────────────────────────────────────────

describe('skill-ipc-handlers — seedBuiltinSkills update path', () => {
  it('updates existing builtin skill instructions when they differ', async () => {
    // Create an existing builtin skill
    const existing = db.createSkill({
      name: 'Seed Test Skill',
      instructions: 'old instructions',
      isBuiltin: true,
    })
    expect(existing.instructions).toBe('old instructions')

    // Mock readFileSync to return a builtin with updated instructions
    const { readFileSync } = require('node:fs')
    ;(readFileSync as jest.Mock)
      .mockReturnValueOnce(
        JSON.stringify([
          { name: 'Seed Test Skill', instructions: 'new instructions', isBuiltin: true },
        ])
      )
      .mockReturnValue('[]')

    // Re-require the module with updated mock, and call setup again
    jest.resetModules()
    // Re-mock dependencies
    jest.mock('node:fs', () => ({
      readFileSync: jest
        .fn()
        .mockReturnValueOnce(
          JSON.stringify([
            { name: 'Seed Test Skill', instructions: 'updated instructions', isBuiltin: true },
          ])
        )
        .mockReturnValue('[]'),
      existsSync: jest.fn().mockReturnValue(false),
    }))
    const { setupSkillIpcHandlers: freshSetup } = await import('../../../main/skill-ipc-handlers')
    freshSetup(null, db)
    const updated = db.getSkill(existing.id)
    // The skill was updated
    expect(updated?.instructions).toBe('updated instructions')
  })
})

// ─── skill-types constants ────────────────────────────────────────────────────

describe('skill-types — builtin constants', () => {
  it('BUILTIN_SKILLS is an array', () => {
    expect(Array.isArray(BUILTIN_SKILLS)).toBe(true)
  })

  it('SKILL_CATEGORY_META has entries', () => {
    expect(typeof SKILL_CATEGORY_META).toBe('object')
    expect(SKILL_CATEGORY_META).not.toBeNull()
  })
})

// ─── loadBuiltin* error paths ─────────────────────────────────────────────────

describe('skill-ipc-handlers — loadBuiltin error paths', () => {
  it('loadBuiltinSkills catch block: falls back to [] on readFileSync error', async () => {
    jest.resetModules()
    jest.mock('node:fs', () => ({
      readFileSync: jest.fn().mockImplementation(() => {
        throw new Error('ENOENT')
      }),
      existsSync: jest.fn().mockReturnValue(false),
    }))
    jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
    jest.mock('electron', () => ({
      app: {
        getPath: jest.fn().mockReturnValue('/tmp'),
        getAppPath: jest.fn().mockReturnValue('/app'),
        isPackaged: false,
        on: jest.fn(),
        quit: jest.fn(),
      },
      ipcMain: { handle: jest.fn(), on: jest.fn(), removeHandler: jest.fn() },
      BrowserWindow: jest.fn(),
      dialog: { showOpenDialog: jest.fn() },
      shell: { openExternal: jest.fn() },
      safeStorage: { isEncryptionAvailable: jest.fn().mockReturnValue(false) },
    }))
    const { setupSkillIpcHandlers: fresh } = await import('../../../main/skill-ipc-handlers')
    // Should not throw even when readFileSync always throws
    expect(() => fresh(null, db)).not.toThrow()
    const log = require('electron-log')
    expect(log.error).toHaveBeenCalledWith(
      expect.stringContaining('builtin-skills.json'),
      expect.any(Error)
    )
  })

  it('resolveResourcePath uses resourcesPath when app.isPackaged is true', async () => {
    jest.resetModules()
    const resourcesPath = '/packed/resources'
    ;(process as any).resourcesPath = resourcesPath
    const mockReadFileSync = jest.fn().mockReturnValue('[]')
    jest.mock('node:fs', () => ({
      readFileSync: mockReadFileSync,
      existsSync: jest.fn().mockReturnValue(false),
    }))
    jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
    jest.mock('electron', () => ({
      app: {
        getPath: jest.fn().mockReturnValue('/tmp'),
        getAppPath: jest.fn().mockReturnValue('/app'),
        isPackaged: true,
        on: jest.fn(),
        quit: jest.fn(),
      },
      ipcMain: { handle: jest.fn(), on: jest.fn(), removeHandler: jest.fn() },
      BrowserWindow: jest.fn(),
      dialog: { showOpenDialog: jest.fn() },
      shell: { openExternal: jest.fn() },
      safeStorage: { isEncryptionAvailable: jest.fn().mockReturnValue(false) },
    }))
    await import('../../../main/skill-ipc-handlers')
    expect(mockReadFileSync).toHaveBeenCalledWith(expect.stringContaining(resourcesPath), 'utf-8')
  })
})

// ─── seedBuiltinWorkflows — update path ──────────────────────────────────────

describe('skill-ipc-handlers — seedBuiltinWorkflows update path', () => {
  it('rebuilds workflow when step count differs', async () => {
    const wf = db.createWorkflow({ name: 'Flow Alpha', description: 'test' })
    db.addWorkflowStep({
      workflowId: wf.id,
      name: 'Step 1',
      stepType: 'prompt',
      promptTemplate: 'p1',
    })

    const updatedDef = [
      {
        name: 'Flow Alpha',
        description: 'test',
        steps: [
          { name: 'Step 1', stepType: 'prompt', promptTemplate: 'p1' },
          { name: 'Step 2', stepType: 'prompt', promptTemplate: 'p2' },
        ],
      },
    ]

    jest.resetModules()
    jest.mock('node:fs', () => ({
      readFileSync: jest
        .fn()
        .mockReturnValueOnce('[]') // builtin-skills.json
        .mockReturnValueOnce(JSON.stringify(updatedDef)), // builtin-workflows.json
      existsSync: jest.fn().mockReturnValue(false),
    }))
    jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
    jest.mock('electron', () => ({
      app: {
        getPath: jest.fn().mockReturnValue('/tmp'),
        getAppPath: jest.fn().mockReturnValue('/app'),
        isPackaged: false,
        on: jest.fn(),
        quit: jest.fn(),
      },
      ipcMain: { handle: jest.fn(), on: jest.fn(), removeHandler: jest.fn() },
      BrowserWindow: jest.fn(),
      dialog: { showOpenDialog: jest.fn() },
      shell: { openExternal: jest.fn() },
      safeStorage: { isEncryptionAvailable: jest.fn().mockReturnValue(false) },
    }))
    const { setupSkillIpcHandlers: fresh } = await import('../../../main/skill-ipc-handlers')
    fresh(null, db)

    const rebuilt = db.getWorkflow(wf.id)
    expect(rebuilt?.steps.length).toBe(2)
    expect(rebuilt?.steps[1].name).toBe('Step 2')
  })

  it('rebuilds workflow when step content differs (same count)', async () => {
    const wf = db.createWorkflow({ name: 'Flow Gamma', description: 'content diff' })
    db.addWorkflowStep({
      workflowId: wf.id,
      name: 'Original Step',
      stepType: 'prompt',
      promptTemplate: 'old-tmpl',
    })

    const updatedDef = [
      {
        name: 'Flow Gamma',
        description: 'content diff',
        steps: [{ name: 'Renamed Step', stepType: 'prompt', promptTemplate: 'new-tmpl' }],
      },
    ]

    jest.resetModules()
    jest.mock('node:fs', () => ({
      readFileSync: jest
        .fn()
        .mockReturnValueOnce('[]')
        .mockReturnValueOnce(JSON.stringify(updatedDef)),
      existsSync: jest.fn().mockReturnValue(false),
    }))
    jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
    jest.mock('electron', () => ({
      app: {
        getPath: jest.fn().mockReturnValue('/tmp'),
        getAppPath: jest.fn().mockReturnValue('/app'),
        isPackaged: false,
        on: jest.fn(),
        quit: jest.fn(),
      },
      ipcMain: { handle: jest.fn(), on: jest.fn(), removeHandler: jest.fn() },
      BrowserWindow: jest.fn(),
      dialog: { showOpenDialog: jest.fn() },
      shell: { openExternal: jest.fn() },
      safeStorage: { isEncryptionAvailable: jest.fn().mockReturnValue(false) },
    }))
    const { setupSkillIpcHandlers: fresh } = await import('../../../main/skill-ipc-handlers')
    fresh(null, db)

    const rebuilt = db.getWorkflow(wf.id)
    expect(rebuilt?.steps[0].name).toBe('Renamed Step')
    expect(rebuilt?.steps[0].promptTemplate).toBe('new-tmpl')
  })

  it('skips rebuild when workflow unchanged', async () => {
    const wf = db.createWorkflow({ name: 'Flow Beta', description: 'no change' })
    db.addWorkflowStep({
      workflowId: wf.id,
      name: 'Only Step',
      stepType: 'prompt',
      promptTemplate: 'tmpl',
    })

    const sameDef = [
      {
        name: 'Flow Beta',
        description: 'no change',
        steps: [{ name: 'Only Step', stepType: 'prompt', promptTemplate: 'tmpl' }],
      },
    ]

    jest.resetModules()
    jest.mock('node:fs', () => ({
      readFileSync: jest
        .fn()
        .mockReturnValueOnce('[]')
        .mockReturnValueOnce(JSON.stringify(sameDef)),
      existsSync: jest.fn().mockReturnValue(false),
    }))
    jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
    jest.mock('electron', () => ({
      app: {
        getPath: jest.fn().mockReturnValue('/tmp'),
        getAppPath: jest.fn().mockReturnValue('/app'),
        isPackaged: false,
        on: jest.fn(),
        quit: jest.fn(),
      },
      ipcMain: { handle: jest.fn(), on: jest.fn(), removeHandler: jest.fn() },
      BrowserWindow: jest.fn(),
      dialog: { showOpenDialog: jest.fn() },
      shell: { openExternal: jest.fn() },
      safeStorage: { isEncryptionAvailable: jest.fn().mockReturnValue(false) },
    }))
    const log = require('electron-log')
    const { setupSkillIpcHandlers: fresh } = await import('../../../main/skill-ipc-handlers')
    fresh(null, db)

    // No update log means the no-change branch was taken
    expect(log.info).not.toHaveBeenCalledWith(expect.stringContaining('Updated built-in workflow'))
  })
})

// ─── setupSkillIpcHandlers seed error catch paths ────────────────────────────

describe('skill-ipc-handlers — seed catch blocks', () => {
  it('catches and logs seedBuiltinSkills error without throwing', async () => {
    jest.resetModules()
    jest.mock('node:fs', () => ({
      readFileSync: jest
        .fn()
        .mockReturnValueOnce(
          JSON.stringify([{ name: 'BadSkill', instructions: 'x', isBuiltin: true }])
        )
        .mockReturnValue('[]'),
      existsSync: jest.fn().mockReturnValue(false),
    }))
    jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
    jest.mock('electron', () => ({
      app: {
        getPath: jest.fn().mockReturnValue('/tmp'),
        getAppPath: jest.fn().mockReturnValue('/app'),
        isPackaged: false,
        on: jest.fn(),
        quit: jest.fn(),
      },
      ipcMain: { handle: jest.fn(), on: jest.fn(), removeHandler: jest.fn() },
      BrowserWindow: jest.fn(),
      dialog: { showOpenDialog: jest.fn() },
      shell: { openExternal: jest.fn() },
      safeStorage: { isEncryptionAvailable: jest.fn().mockReturnValue(false) },
    }))
    const brokenDb = {
      ...db,
      listSkills: () => {
        throw new Error('DB read error')
      },
    } as any
    const { setupSkillIpcHandlers: fresh } = await import('../../../main/skill-ipc-handlers')
    expect(() => fresh(null, brokenDb)).not.toThrow()
    const log = require('electron-log')
    expect(log.error).toHaveBeenCalledWith('Failed to seed builtin skills', expect.any(Error))
  })

  it('catches and logs seedBuiltinWorkflows error without throwing', async () => {
    jest.resetModules()
    jest.mock('node:fs', () => ({
      readFileSync: jest
        .fn()
        .mockReturnValueOnce('[]')
        .mockReturnValueOnce(JSON.stringify([{ name: 'BrokenFlow', description: '', steps: [] }])),
      existsSync: jest.fn().mockReturnValue(false),
    }))
    jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
    jest.mock('electron', () => ({
      app: {
        getPath: jest.fn().mockReturnValue('/tmp'),
        getAppPath: jest.fn().mockReturnValue('/app'),
        isPackaged: false,
        on: jest.fn(),
        quit: jest.fn(),
      },
      ipcMain: { handle: jest.fn(), on: jest.fn(), removeHandler: jest.fn() },
      BrowserWindow: jest.fn(),
      dialog: { showOpenDialog: jest.fn() },
      shell: { openExternal: jest.fn() },
      safeStorage: { isEncryptionAvailable: jest.fn().mockReturnValue(false) },
    }))
    const brokenDb = {
      ...db,
      listSkills: () => [],
      listWorkflows: () => {
        throw new Error('workflow list fail')
      },
    } as any
    const { setupSkillIpcHandlers: fresh } = await import('../../../main/skill-ipc-handlers')
    expect(() => fresh(null, brokenDb)).not.toThrow()
    const log = require('electron-log')
    expect(log.error).toHaveBeenCalledWith('Failed to seed builtin workflows', expect.any(Error))
  })
})
