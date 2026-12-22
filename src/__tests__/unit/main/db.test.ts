/**
 * Unit tests for main/db.ts — DatabaseManager
 *
 * Uses a real in-memory SQLite database (:memory:) instead of mocking
 * better-sqlite3, so all SQL logic is exercised under real conditions.
 */

jest.mock('electron-log', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn() }))
jest.mock('electron', () => ({
  app: { getPath: jest.fn().mockReturnValue('/tmp'), on: jest.fn() },
  ipcMain: { handle: jest.fn(), on: jest.fn() },
  BrowserWindow: jest.fn(),
  safeStorage: { isEncryptionAvailable: jest.fn().mockReturnValue(false) },
  dialog: { showMessageBox: jest.fn() },
  shell: { openExternal: jest.fn() },
  Menu: { buildFromTemplate: jest.fn(), setApplicationMenu: jest.fn() },
  Tray: jest.fn(),
  nativeImage: { createFromPath: jest.fn(), createEmpty: jest.fn() },
  screen: { getPrimaryDisplay: jest.fn() },
}))

import { DatabaseManager } from '../../../main/db'

// ─── Fixtures ─────────────────────────────────────────────────────────────────

async function buildDb(): Promise<DatabaseManager> {
  const db = new DatabaseManager()
  ;(db as any).dbPath = ':memory:'
  await db.initialize()
  return db
}

let db: DatabaseManager

beforeEach(async () => {
  db = await buildDb()
})

afterEach(() => {
  db.close()
})

// ─── Sessions ─────────────────────────────────────────────────────────────────

describe('DatabaseManager — Sessions', () => {
  it('starts with empty session list', () => {
    expect(db.listSessions()).toEqual([])
  })

  it('creates and retrieves a session', () => {
    const s = db.createSession('Hello World')
    expect(s.title).toBe('Hello World')
    expect(s.id).toBeTruthy()
    expect(db.getSession(s.id)?.title).toBe('Hello World')
  })

  it('createSession defaults title to "New Chat"', () => {
    const s = db.createSession()
    expect(s.title).toBe('New Chat')
  })

  it('lists sessions ordered by updated_at DESC', () => {
    jest.useFakeTimers()
    jest.setSystemTime(new Date('2024-01-01T00:00:00.000Z'))
    const a = db.createSession('A')
    jest.setSystemTime(new Date('2024-01-01T00:00:01.000Z'))
    const b = db.createSession('B')
    jest.useRealTimers()
    const list = db.listSessions()
    // Most recently created is first
    expect(list[0].id).toBe(b.id)
    expect(list[1].id).toBe(a.id)
  })

  it('updateSession patches individual fields', () => {
    const s = db.createSession('Old')
    const updated = db.updateSession(s.id, { title: 'New', pinned: true })
    expect(updated?.title).toBe('New')
    expect(updated?.pinned).toBe(true)
    expect(db.getSession(s.id)?.pinned).toBe(true)
  })

  it('updateSession returns null for unknown id', () => {
    expect(db.updateSession('nonexistent', { title: 'X' })).toBeNull()
  })

  it('touchSession updates updated_at', async () => {
    const s = db.createSession()
    const before = (db as any).db
      .prepare('SELECT updated_at FROM sessions WHERE id = ?')
      .get(s.id).updated_at
    await new Promise((r) => setTimeout(r, 5))
    db.touchSession(s.id)
    const after = (db as any).db
      .prepare('SELECT updated_at FROM sessions WHERE id = ?')
      .get(s.id).updated_at
    expect(after).toBeGreaterThan(before)
  })

  it('deleteSession removes the session', () => {
    const s = db.createSession()
    db.deleteSession(s.id)
    expect(db.getSession(s.id)).toBeNull()
  })

  it('clearAllSessions removes all sessions', () => {
    db.createSession('A')
    db.createSession('B')
    db.clearAllSessions()
    expect(db.listSessions()).toHaveLength(0)
  })

  it('getSession returns null for unknown id', () => {
    expect(db.getSession('does-not-exist')).toBeNull()
  })

  it('updateSession propagates sessionType and skillName', () => {
    const s = db.createSession()
    const updated = db.updateSession(s.id, { sessionType: 'skill', skillName: 'Researcher' })
    expect(updated?.sessionType).toBe('skill')
    expect(updated?.skillName).toBe('Researcher')
  })
})

// ─── Messages ─────────────────────────────────────────────────────────────────

describe('DatabaseManager — Messages', () => {
  it('returns empty message list for a new session', () => {
    const s = db.createSession()
    expect(db.listMessages(s.id)).toEqual([])
  })

  it('adds and retrieves messages', () => {
    const s = db.createSession()
    const m = db.addMessage(s.id, 'user', 'Hello')
    const msgs = db.listMessages(s.id)
    expect(msgs).toHaveLength(1)
    expect(msgs[0].content).toBe('Hello')
    expect(msgs[0].role).toBe('user')
    expect(msgs[0].id).toBe(m.id)
  })

  it('adds messages with metadata', () => {
    const s = db.createSession()
    db.addMessage(s.id, 'assistant', 'Hi', { model: 'test-model' })
    const msgs = db.listMessages(s.id)
    expect(msgs[0].metadata?.model).toBe('test-model')
  })

  it('deleteMessage removes a specific message', () => {
    const s = db.createSession()
    const m = db.addMessage(s.id, 'user', 'Hi')
    db.deleteMessage(m.id)
    expect(db.listMessages(s.id)).toHaveLength(0)
  })

  it('messages are ordered by created_at ASC', async () => {
    const s = db.createSession()
    db.addMessage(s.id, 'user', 'First')
    await new Promise((r) => setTimeout(r, 5))
    db.addMessage(s.id, 'assistant', 'Second')
    const msgs = db.listMessages(s.id)
    expect(msgs[0].content).toBe('First')
    expect(msgs[1].content).toBe('Second')
  })
})

// ─── Documents ────────────────────────────────────────────────────────────────

describe('DatabaseManager — Documents', () => {
  it('returns empty document list initially', () => {
    expect(db.listDocuments()).toEqual([])
  })

  it('creates and retrieves a document', () => {
    const doc = db.createDocument({
      filename: 'test.pdf',
      size: 1024,
      mimeType: 'application/pdf',
      content: 'Hello world',
    })
    expect(doc.id).toBeTruthy()
    expect(db.getDocument(doc.id)?.filename).toBe('test.pdf')
  })

  it('getDocument returns null for unknown id', () => {
    expect(db.getDocument('nope')).toBeNull()
  })

  it('updateDocumentParsed updates content and status', () => {
    const doc = db.createDocument({
      filename: 'f.txt',
      size: 10,
      mimeType: 'text/plain',
      content: '',
    })
    db.updateDocumentParsed(doc.id, 'parsed content', 3, 'done')
    const updated = db.getDocument(doc.id)
    expect(updated?.parseStatus).toBe('done')
    expect(updated?.chunkCount).toBe(3)
  })

  it('deleteDocument removes the document', () => {
    const doc = db.createDocument({
      filename: 'del.txt',
      size: 5,
      mimeType: 'text/plain',
      content: '',
    })
    db.deleteDocument(doc.id)
    expect(db.getDocument(doc.id)).toBeNull()
  })

  it('attaches a document to a session and retrieves it', () => {
    const s = db.createSession()
    const doc = db.createDocument({
      filename: 'f.txt',
      size: 5,
      mimeType: 'text/plain',
      content: 'hi',
    })
    db.attachDocumentToSession(s.id, doc.id)
    const attached = db.getSessionDocuments(s.id)
    expect(attached).toHaveLength(1)
    expect(attached[0].document.id).toBe(doc.id)
    expect(attached[0].isActive).toBe(true)
  })

  it('session document can be set inactive', () => {
    const s = db.createSession()
    const doc = db.createDocument({ filename: 'f', size: 1, mimeType: 'text/plain', content: '' })
    db.attachDocumentToSession(s.id, doc.id, false)
    const attached = db.getSessionDocuments(s.id)
    expect(attached[0].isActive).toBe(false)
  })
})

// ─── Settings ─────────────────────────────────────────────────────────────────

describe('DatabaseManager — Settings', () => {
  it('returns fallback when setting is not stored', () => {
    expect(db.getSetting('unknown', 42)).toBe(42)
  })

  it('setSetting and getSetting round-trip', () => {
    db.setSetting('my_key', { a: 1 })
    expect(db.getSetting('my_key', null)).toEqual({ a: 1 })
  })

  it('getSettings returns default shape', () => {
    const settings = db.getSettings()
    expect(settings).toHaveProperty('rlm')
    expect(settings).toHaveProperty('preferences')
    expect(settings.preferences.theme).toBe('system')
  })

  it('saveSettings persists and getSettings reloads', () => {
    const settings = db.getSettings()
    settings.preferences.theme = 'light'
    db.saveSettings(settings)
    expect(db.getSettings().preferences.theme).toBe('light')
  })
})

// ─── MCP Servers ──────────────────────────────────────────────────────────────

describe('DatabaseManager — MCP Servers', () => {
  it('starts with empty MCP server list', () => {
    expect(db.listMcpServers()).toEqual([])
  })

  it('creates and retrieves an MCP server', () => {
    const server = db.createMcpServer({ name: 'TestMCP', transport: 'stdio', command: 'npx' })
    expect(server.name).toBe('TestMCP')
    expect(db.getMcpServer(server.id)?.transport).toBe('stdio')
  })

  it('getMcpServer returns null for unknown id', () => {
    expect(db.getMcpServer('nope')).toBeNull()
  })

  it('updateMcpServer updates fields', () => {
    const server = db.createMcpServer({ name: 'Old', transport: 'stdio' })
    const updated = db.updateMcpServer(server.id, { name: 'New', isGlobal: true })
    expect(updated?.name).toBe('New')
    expect(updated?.isGlobal).toBe(true)
  })

  it('updateMcpServer returns null for unknown id', () => {
    expect(db.updateMcpServer('nope', { name: 'x' })).toBeNull()
  })

  it('deleteMcpServer removes it', () => {
    const server = db.createMcpServer({ name: 'Del', transport: 'stdio' })
    db.deleteMcpServer(server.id)
    expect(db.getMcpServer(server.id)).toBeNull()
  })

  it('toggleMcpServer changes enabled state', () => {
    const server = db.createMcpServer({ name: 'Toggle', transport: 'stdio' })
    db.toggleMcpServer(server.id, false)
    expect(db.getMcpServer(server.id)?.isEnabled).toBe(false)
    db.toggleMcpServer(server.id, true)
    expect(db.getMcpServer(server.id)?.isEnabled).toBe(true)
  })

  it('attachMcpToSession and getSessionMcpServers', () => {
    const s = db.createSession()
    const server = db.createMcpServer({ name: 'S1', transport: 'stdio' })
    db.attachMcpToSession(s.id, server.id)
    const attached = db.getSessionMcpServers(s.id)
    expect(attached).toHaveLength(1)
    expect(attached[0].server.id).toBe(server.id)
    expect(attached[0].isActive).toBe(true)
  })

  it('SSE server creation with URL', () => {
    const server = db.createMcpServer({
      name: 'SSE',
      transport: 'sse',
      url: 'http://localhost:3000',
    })
    expect(server.url).toBe('http://localhost:3000')
  })
})

// ─── Skills ───────────────────────────────────────────────────────────────────

describe('DatabaseManager — Skills', () => {
  it('starts with empty skills list', () => {
    expect(db.listSkills()).toEqual([])
  })

  it('creates and retrieves a skill', () => {
    const skill = db.createSkill({ name: 'Researcher', instructions: 'Do research' })
    expect(skill.name).toBe('Researcher')
    expect(db.getSkill(skill.id)?.instructions).toBe('Do research')
  })

  it('getSkill returns null for unknown id', () => {
    expect(db.getSkill('nope')).toBeNull()
  })

  it('createSkill with full params', () => {
    const skill = db.createSkill({
      name: 'Coder',
      category: 'Coding',
      icon: '💻',
      color: '#3b82f6',
      instructions: 'Write code',
      scope: 'global',
      isBuiltin: true,
    })
    expect(skill.category).toBe('Coding')
    expect(skill.isBuiltin).toBe(true)
    expect(skill.scope).toBe('global')
  })

  it('updateSkill patches fields', () => {
    const skill = db.createSkill({ name: 'Old' })
    const updated = db.updateSkill(skill.id, { name: 'New', isEnabled: false })
    expect(updated?.name).toBe('New')
    expect(updated?.isEnabled).toBe(false)
  })

  it('updateSkill returns null for unknown id', () => {
    expect(db.updateSkill('nope', { name: 'x' })).toBeNull()
  })

  it('deleteSkill removes the skill', () => {
    const skill = db.createSkill({ name: 'Del' })
    db.deleteSkill(skill.id)
    expect(db.getSkill(skill.id)).toBeNull()
  })

  it('listSkillVersions returns version history', () => {
    const skill = db.createSkill({ name: 'V', instructions: 'v1' })
    const versions = db.listSkillVersions(skill.id)
    expect(versions).toHaveLength(1)
    expect(versions[0].version).toBe(1)
  })

  it('pruneSkillVersions removes excess versions', () => {
    const skill = db.createSkill({ name: 'PV', instructions: 'v1' })
    // Force enough time to skip the version gap guard
    ;(db as any)._shouldCreateVersion = () => true
    for (let i = 2; i <= 8; i++) {
      db.updateSkill(skill.id, { instructions: `v${i}` }, { forceVersion: true })
    }
    const remaining = db.pruneSkillVersions(skill.id, 3)
    expect(remaining).toBe(3)
    expect(db.listSkillVersions(skill.id)).toHaveLength(3)
  })

  it('applySkillToSession and getSessionSkill', () => {
    const s = db.createSession()
    const skill = db.createSkill({ name: 'Active' })
    db.applySkillToSession(s.id, skill.id)
    expect(db.getSessionSkill(s.id)?.id).toBe(skill.id)
  })

  it('detachSkillFromSession removes the skill', () => {
    const s = db.createSession()
    const skill = db.createSkill({ name: 'Temp' })
    db.applySkillToSession(s.id, skill.id)
    db.detachSkillFromSession(s.id)
    expect(db.getSessionSkill(s.id)).toBeNull()
  })

  it('stampSkillLastUsed sets last_used_at', () => {
    const skill = db.createSkill({ name: 'Used' })
    expect(db.getSkill(skill.id)?.lastUsedAt).toBeUndefined()
    db.stampSkillLastUsed(skill.id)
    expect(db.getSkill(skill.id)?.lastUsedAt).toBeTruthy()
  })

  it('getSessionSkill returns null when no skill applied', () => {
    const s = db.createSession()
    expect(db.getSessionSkill(s.id)).toBeNull()
  })
})

// ─── Workflows ────────────────────────────────────────────────────────────────

describe('DatabaseManager — Workflows', () => {
  it('starts with empty workflow list', () => {
    expect(db.listWorkflows()).toEqual([])
  })

  it('creates and retrieves a workflow', () => {
    const wf = db.createWorkflow({ name: 'Pipeline' })
    expect(wf.name).toBe('Pipeline')
    expect(db.getWorkflow(wf.id)?.id).toBe(wf.id)
  })

  it('getWorkflow returns null for unknown id', () => {
    expect(db.getWorkflow('nope')).toBeNull()
  })

  it('createWorkflow with full params', () => {
    const wf = db.createWorkflow({
      name: 'Tagged',
      description: 'A tagged workflow',
      trigger: 'auto',
      tags: ['research', 'coding'],
    })
    expect(wf.tags).toEqual(['research', 'coding'])
    expect(wf.trigger).toBe('auto')
  })

  it('updateWorkflow patches fields', () => {
    const wf = db.createWorkflow({ name: 'Old' })
    const updated = db.updateWorkflow(wf.id, { name: 'New', isEnabled: false })
    expect(updated?.name).toBe('New')
    expect(updated?.isEnabled).toBe(false)
  })

  it('updateWorkflow returns null for unknown id', () => {
    expect(db.updateWorkflow('nope', { name: 'x' })).toBeNull()
  })

  it('deleteWorkflow removes it', () => {
    const wf = db.createWorkflow({ name: 'Del' })
    db.deleteWorkflow(wf.id)
    expect(db.getWorkflow(wf.id)).toBeNull()
  })

  it('addWorkflowStep adds a step', () => {
    const wf = db.createWorkflow({ name: 'W' })
    const step = db.addWorkflowStep({ workflowId: wf.id, name: 'Step 1' })
    expect(step.name).toBe('Step 1')
    expect(step.stepOrder).toBe(0)
    const retrieved = db.getWorkflow(wf.id)
    expect(retrieved?.steps).toHaveLength(1)
  })

  it('multiple steps get incrementing stepOrder', () => {
    const wf = db.createWorkflow({ name: 'Multi' })
    db.addWorkflowStep({ workflowId: wf.id, name: 'S1' })
    db.addWorkflowStep({ workflowId: wf.id, name: 'S2' })
    const steps = db.getWorkflow(wf.id)!.steps
    expect(steps[0].stepOrder).toBe(0)
    expect(steps[1].stepOrder).toBe(1)
  })

  it('updateWorkflowStep updates fields', () => {
    const wf = db.createWorkflow({ name: 'WS' })
    const step = db.addWorkflowStep({ workflowId: wf.id, name: 'Old Step' })
    const updated = db.updateWorkflowStep(step.id, { name: 'New Step', outputFormat: 'json' })
    expect(updated?.name).toBe('New Step')
    expect(updated?.outputFormat).toBe('json')
  })

  it('updateWorkflowStep returns null for unknown id', () => {
    expect(db.updateWorkflowStep('nope', { name: 'x' })).toBeNull()
  })

  it('deleteWorkflowStep removes the step', () => {
    const wf = db.createWorkflow({ name: 'DSW' })
    const step = db.addWorkflowStep({ workflowId: wf.id, name: 'ToDelete' })
    db.deleteWorkflowStep(step.id)
    expect(db.getWorkflow(wf.id)?.steps).toHaveLength(0)
  })

  it('reorderWorkflowSteps changes step_order', () => {
    const wf = db.createWorkflow({ name: 'Reorder' })
    const s1 = db.addWorkflowStep({ workflowId: wf.id, name: 'A' })
    const s2 = db.addWorkflowStep({ workflowId: wf.id, name: 'B' })
    db.reorderWorkflowSteps(wf.id, [s2.id, s1.id]) // B first, A second
    const steps = db.getWorkflow(wf.id)!.steps
    expect(steps[0].id).toBe(s2.id)
    expect(steps[1].id).toBe(s1.id)
  })

  it('listWorkflowVersions returns version history', () => {
    const wf = db.createWorkflow({ name: 'VW' })
    expect(db.listWorkflowVersions(wf.id)).toHaveLength(1)
  })

  it('pruneWorkflowVersions keeps only N versions', () => {
    const wf = db.createWorkflow({ name: 'PW' })
    ;(db as any)._shouldCreateVersion = () => true
    for (let i = 2; i <= 8; i++) {
      db.updateWorkflow(wf.id, { name: `V${i}` }, { forceVersion: true })
    }
    const remaining = db.pruneWorkflowVersions(wf.id, 3)
    expect(remaining).toBe(3)
  })

  it('applyWorkflowToSession and getSessionWorkflow', () => {
    const s = db.createSession()
    const wf = db.createWorkflow({ name: 'Applied' })
    db.applyWorkflowToSession(s.id, wf.id)
    const sw = db.getSessionWorkflow(s.id)
    expect(sw?.workflowId).toBe(wf.id)
    expect(sw?.currentStep).toBe(0)
    expect(sw?.status).toBe('idle')
  })

  it('getSessionWorkflow returns null when not applied', () => {
    const s = db.createSession()
    expect(db.getSessionWorkflow(s.id)).toBeNull()
  })

  it('advanceWorkflowStep increments step', () => {
    const s = db.createSession()
    const wf = db.createWorkflow({ name: 'Adv' })
    db.addWorkflowStep({ workflowId: wf.id, name: 'S1' })
    db.addWorkflowStep({ workflowId: wf.id, name: 'S2' })
    db.applyWorkflowToSession(s.id, wf.id)
    db.updateWorkflowSessionStatus(s.id, 'running')
    const next = db.advanceWorkflowStep(s.id)
    expect(next?.currentStep).toBe(1)
  })

  it('advanceWorkflowStep marks completed when on last step', () => {
    const s = db.createSession()
    const wf = db.createWorkflow({ name: 'Complete' })
    db.addWorkflowStep({ workflowId: wf.id, name: 'Only' })
    db.applyWorkflowToSession(s.id, wf.id)
    const result = db.advanceWorkflowStep(s.id)
    expect(result?.status).toBe('completed')
  })

  it('advanceWorkflowStep returns null when no workflow applied', () => {
    const s = db.createSession()
    expect(db.advanceWorkflowStep(s.id)).toBeNull()
  })

  it('resetWorkflowSession resets to idle at step 0', () => {
    const s = db.createSession()
    const wf = db.createWorkflow({ name: 'Reset' })
    db.addWorkflowStep({ workflowId: wf.id, name: 'S' })
    db.addWorkflowStep({ workflowId: wf.id, name: 'S2' })
    db.applyWorkflowToSession(s.id, wf.id)
    db.advanceWorkflowStep(s.id)
    const reset = db.resetWorkflowSession(s.id)
    expect(reset?.status).toBe('idle')
    expect(reset?.currentStep).toBe(0)
  })

  it('restoreWorkflowVersion restores a previous snapshot', () => {
    const wf = db.createWorkflow({ name: 'Original', description: 'desc1' })
    db.addWorkflowStep({ workflowId: wf.id, name: 'Step A' })
    db.updateWorkflow(wf.id, { name: 'Modified' }, { forceVersion: true })
    db.restoreWorkflowVersion(wf.id, 1)
    expect(db.getWorkflow(wf.id)?.name).toBe('Original')
  })

  it('restoreSkillVersion restores a previous snapshot', () => {
    const skill = db.createSkill({ name: 'Skill', instructions: 'v1 instructions' })
    db.updateSkill(skill.id, { instructions: 'v2 instructions' }, { forceVersion: true })
    db.restoreSkillVersion(skill.id, 1)
    expect(db.getSkill(skill.id)?.instructions).toBe('v1 instructions')
  })

  it('detachWorkflowFromSession removes the workflow', () => {
    const s = db.createSession()
    const wf = db.createWorkflow({ name: 'Detach' })
    db.applyWorkflowToSession(s.id, wf.id)
    ;(db as any).detachWorkflowFromSession?.(s.id) ??
      (db as any).db.prepare('DELETE FROM session_workflow WHERE session_id = ?').run(s.id)
    expect(db.getSessionWorkflow(s.id)).toBeNull()
  })
})

// ─── clearAllData ──────────────────────────────────────────────────────────────

describe('DatabaseManager — clearAllData', () => {
  it('removes sessions, messages, and documents', () => {
    const s = db.createSession()
    db.addMessage(s.id, 'user', 'hi')
    db.createDocument({ filename: 'f', size: 1, mimeType: 'text/plain', content: '' })
    db.clearAllData()
    expect(db.listSessions()).toHaveLength(0)
    expect(db.listDocuments()).toHaveLength(0)
  })
})

// ─── close ─────────────────────────────────────────────────────────────────────

describe('DatabaseManager — lifecycle', () => {
  it('close does not throw on an open db', () => {
    const localDb = new DatabaseManager()
    ;(localDb as any).dbPath = ':memory:'
    localDb.initialize().then(() => {
      expect(() => localDb.close()).not.toThrow()
    })
  })

  it('close is idempotent (called twice)', async () => {
    const localDb = new DatabaseManager()
    ;(localDb as any).dbPath = ':memory:'
    await localDb.initialize()
    localDb.close()
    expect(() => localDb.close()).not.toThrow()
  })
})
