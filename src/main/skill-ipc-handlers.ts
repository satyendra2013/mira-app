import { ipcMain, BrowserWindow, dialog, app } from 'electron'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { DatabaseManager } from './db'
import type { RLMManager } from './rlm-manager'
import { IPC } from '../shared/constants'
import type { Skill, BuiltinWorkflowDef } from '../shared/skill-types'
import { log } from './logger'

/* eslint-disable @typescript-eslint/no-explicit-any */

// 3.8: Load built-in data from JSON resources at runtime so they can be edited
// without recompiling. Works in both dev (from project root) and packaged Electron.
function resolveResourcePath(filename: string): string {
  if (app.isPackaged) {
    return join(process.resourcesPath, filename)
  }
  // Dev: resources/ folder sits next to package.json
  return join(app.getAppPath(), 'resources', filename)
}

function loadBuiltinSkills(): Omit<Skill, 'id' | 'createdAt' | 'updatedAt' | 'currentVersion'>[] {
  try {
    const raw = readFileSync(resolveResourcePath('builtin-skills.json'), 'utf-8')
    return JSON.parse(raw)
  } catch (e) {
    log.error('Failed to load builtin-skills.json, falling back to empty list', e)
    return []
  }
}

function loadBuiltinWorkflows(): BuiltinWorkflowDef[] {
  try {
    const raw = readFileSync(resolveResourcePath('builtin-workflows.json'), 'utf-8')
    return JSON.parse(raw)
  } catch (e) {
    log.error('Failed to load builtin-workflows.json, falling back to empty list', e)
    return []
  }
}

const BUILTIN_SKILLS = loadBuiltinSkills()
const BUILTIN_WORKFLOWS = loadBuiltinWorkflows()

/**
 * Seeds the built-in skills if they don't exist yet, and updates instructions
 * for any existing built-in skill whose instructions have changed (e.g. after an app update).
 * Idempotent — safe to call on every startup.
 */
function seedBuiltinSkills(db: DatabaseManager): void {
  const existing = db.listSkills().filter((s) => s.isBuiltin)
  const existingByName = new Map(existing.map((s) => [s.name, s]))
  for (const skill of BUILTIN_SKILLS) {
    const found = existingByName.get(skill.name)
    if (!found) {
      db.createSkill({ ...skill, isBuiltin: true })
      log.info(`Seeded built-in skill: ${skill.name}`)
    } else if (found.instructions !== skill.instructions) {
      // Re-apply updated instructions whenever skill-types.ts changes
      db.updateSkill(found.id, { instructions: skill.instructions })
      log.info(`Updated built-in skill instructions: ${skill.name}`)
    }
  }
}

/**
 * Seeds the built-in sample workflows if they don't exist yet.
 * If a built-in workflow already exists but its step count differs from the
 * current definition (e.g. a step was added or removed), the workflow is
 * fully rebuilt so users always get the latest template.
 * Idempotent — safe to call on every startup.
 */
function seedBuiltinWorkflows(db: DatabaseManager): void {
  const existing = db.listWorkflows()
  const existingByName = new Map(existing.map((w) => [w.name, w]))
  for (const def of BUILTIN_WORKFLOWS) {
    const existingWf = existingByName.get(def.name)
    if (!existingWf) {
      // First time — create fresh
      const wf = db.createWorkflow({
        name: def.name,
        description: def.description,
        isBuiltin: true,
      })
      for (const step of def.steps) {
        db.addWorkflowStep({
          workflowId: wf.id,
          name: step.name,
          description: step.description,
          stepType: step.stepType,
          conditionExpr: step.conditionExpr,
          promptTemplate: step.promptTemplate,
          outputFormat: step.outputFormat,
          onSuccess: step.onSuccess,
          onFailure: step.onFailure,
        })
      }
      log.info(`Seeded built-in workflow: ${def.name}`)
    } else {
      // Already exists — check if the definition changed (step count or content)
      const existingFull = db.getWorkflow(existingWf.id)
      const needsUpdate =
        existingFull?.steps.length !== def.steps.length ||
        def.steps.some((ds, i) => {
          const es = existingFull?.steps[i]
          return (
            !es ||
            es.name !== ds.name ||
            es.promptTemplate !== ds.promptTemplate ||
            es.stepType !== ds.stepType
          )
        })
      if (needsUpdate) {
        // Delete old steps and re-add the updated definition
        existingFull?.steps.forEach((s) => db.deleteWorkflowStep(s.id))
        for (const step of def.steps) {
          db.addWorkflowStep({
            workflowId: existingWf.id,
            name: step.name,
            description: step.description,
            stepType: step.stepType,
            conditionExpr: step.conditionExpr,
            promptTemplate: step.promptTemplate,
            outputFormat: step.outputFormat,
            onSuccess: step.onSuccess,
            onFailure: step.onFailure,
          })
        }
        log.info(`Updated built-in workflow: ${def.name} (${def.steps.length} steps)`)
      }
    }
  }
}

function h(
  channel: string,
  fn: (_event: Electron.IpcMainInvokeEvent, args: any) => Promise<any>
): void {
  ipcMain.handle(channel, async (event, args) => {
    try {
      const data = await fn(event, args)
      return { ok: true, data }
    } catch (e) {
      log.error(`Skill IPC error [${channel}]:`, e)
      const message = e instanceof Error ? e.message : String(e)
      return { ok: false, error: message }
    }
  })
}

export function setupSkillIpcHandlers(
  _mainWindow: BrowserWindow | null,
  db: DatabaseManager,
  rlmManager?: RLMManager
): void {
  // Seed builtins
  try {
    seedBuiltinSkills(db)
  } catch (e) {
    log.error('Failed to seed builtin skills', e)
  }
  try {
    seedBuiltinWorkflows(db)
  } catch (e) {
    log.error('Failed to seed builtin workflows', e)
  }

  // ─── Skills ───────────────────────────────────────────────────────────────

  h(IPC.WORKFLOWS_RESET_SESSION, async (_e, a) => {
    // 1. Reset DB state (status=idle, step=0)
    const result = db.resetWorkflowSession(a.sessionId)
    log.info(`[workflow] Session reset: ${a.sessionId} → status=idle step=0`)
    // 2. Reset the Python RLM session to wipe accumulated conversation history
    rlmManager?.resetSession(a.sessionId)
    return result
  })

  h(IPC.WORKFLOWS_UPDATE_SESSION_STATUS, async (_e, a) => {
    db.updateWorkflowSessionStatus(
      a.sessionId,
      a.status as Parameters<typeof db.updateWorkflowSessionStatus>[1]
    )
    log.info(`[workflow] Session status updated: ${a.sessionId} → ${a.status}`)
  })

  h(IPC.SKILLS_LIST, async () => db.listSkills())
  h(IPC.SKILLS_GET, async (_e, a) => db.getSkill(a.id))
  h(IPC.SKILLS_CREATE, async (_e, a) => db.createSkill(a))
  h(IPC.SKILLS_UPDATE, async (_e, a) => {
    const { id, forceVersion, ...u } = a
    return db.updateSkill(id, u, { forceVersion: forceVersion === true })
  })
  h(IPC.SKILLS_DELETE, async (_e, a) => {
    const skill = db.getSkill(a.id)
    if (skill?.isBuiltin) throw new Error(`Cannot delete built-in skill: "${skill.name}"`)
    db.deleteSkill(a.id)
  })
  h(IPC.SKILLS_LIST_VERSIONS, async (_e, a) => db.listSkillVersions(a.skillId))
  h(IPC.SKILLS_RESTORE_VERSION, async (_e, a) => db.restoreSkillVersion(a.skillId, a.version))
  h(IPC.SKILLS_PRUNE_VERSIONS, async (_e, a: { skillId: string; keepCount?: number }) => {
    db.pruneSkillVersions(a.skillId, a.keepCount ?? 5)
  })
  h(IPC.SKILLS_EXPORT, async (_e, a) => {
    const skill = db.getSkill(a.id)
    if (!skill) throw new Error(`Skill ${a.id} not found`)
    return JSON.stringify(skill, null, 2)
  })
  h(IPC.SKILLS_IMPORT, async (_e, a) => {
    let data: any
    try {
      data = JSON.parse(a.json)
    } catch {
      throw new Error('Invalid JSON — file is not valid JSON')
    }
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw new Error('Invalid format: expected a skill object, not an array')
    if (!data.name || typeof data.name !== 'string')
      throw new Error('Invalid skill: missing required "name" field')
    if (typeof data.instructions !== 'string')
      throw new Error('Invalid skill: missing required "instructions" field')
    const {
      id: _i,
      createdAt: _c,
      updatedAt: _u,
      isBuiltin: _b,
      currentVersion: _v,
      ...rest
    } = data
    return db.createSkill({ ...rest, isBuiltin: false })
  })
  h(IPC.SKILLS_DUPLICATE, async (_e, a) => {
    const skill = db.getSkill(a.id)
    if (!skill) throw new Error(`Skill ${a.id} not found`)
    const {
      id: _i,
      createdAt: _c,
      updatedAt: _u,
      isBuiltin: _b,
      currentVersion: _v,
      ...rest
    } = skill
    return db.createSkill({ ...rest, name: `Copy of ${rest.name}`, isBuiltin: false })
  })
  h(IPC.SKILLS_GET_SESSION, async (_e, a) => db.getSessionSkill(a.sessionId))
  h(IPC.SKILLS_APPLY_SESSION, async (_e, a) => {
    db.applySkillToSession(a.sessionId, a.skillId)
    db.stampSkillLastUsed(a.skillId)
    // Stamp the session so the sidebar can show the right icon/colour
    const skill = db.getSkill(a.skillId)
    db.updateSession(a.sessionId, {
      sessionType: 'skill',
      skillName: skill?.name ?? undefined,
      workflowName: null,
    })
  })
  h(IPC.SKILLS_DETACH_SESSION, async (_e, a) => {
    db.detachSkillFromSession(a.sessionId)
    // Revert to plain chat (unless a workflow is still attached)
    const sw = db.getSessionWorkflow(a.sessionId)
    if (!sw) {
      db.updateSession(a.sessionId, { sessionType: 'chat', skillName: null })
    }
  })

  // ─── Workflows ────────────────────────────────────────────────────────────

  h(IPC.WORKFLOWS_LIST, async () => db.listWorkflows())
  h(IPC.WORKFLOWS_GET, async (_e, a) => db.getWorkflow(a.id))
  h(IPC.WORKFLOWS_CREATE, async (_e, a) => db.createWorkflow(a))
  h(IPC.WORKFLOWS_UPDATE, async (_e, a) => {
    const { id, forceVersion, ...u } = a
    return db.updateWorkflow(id, u, { forceVersion: forceVersion === true })
  })
  h(IPC.WORKFLOWS_DELETE, async (_e, a) => {
    const wf = db.getWorkflow(a.id)
    if (wf?.isBuiltin) throw new Error(`Cannot delete built-in workflow: "${wf.name}"`)
    db.deleteWorkflow(a.id)
  })
  h(IPC.WORKFLOWS_LIST_VERSIONS, async (_e, a) => db.listWorkflowVersions(a.workflowId))
  h(IPC.WORKFLOWS_RESTORE_VERSION, async (_e, a) =>
    db.restoreWorkflowVersion(a.workflowId, a.version)
  )
  h(IPC.WORKFLOWS_PRUNE_VERSIONS, async (_e, a: { workflowId: string; keepCount?: number }) => {
    db.pruneWorkflowVersions(a.workflowId, a.keepCount ?? 5)
  })
  h(IPC.WORKFLOWS_EXPORT, async (_e, a) => {
    const wf = db.getWorkflow(a.id)
    if (!wf) throw new Error(`Workflow ${a.id} not found`)
    return JSON.stringify(wf, null, 2)
  })
  h(IPC.WORKFLOWS_IMPORT, async (_e, a) => {
    let data: any
    try {
      data = JSON.parse(a.json)
    } catch {
      throw new Error('Invalid JSON — file is not valid JSON')
    }
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw new Error('Invalid format: expected a workflow object, not an array')
    if (!data.name || typeof data.name !== 'string')
      throw new Error('Invalid workflow: missing required "name" field')
    if (!Array.isArray(data.steps))
      throw new Error('Invalid workflow: missing required "steps" array')
    const { id: _i, createdAt: _c, updatedAt: _u, currentVersion: _v, steps, ...rest } = data
    const wf = db.createWorkflow({
      name: rest.name,
      description: rest.description ?? '',
      skillId: rest.skillId,
      trigger: rest.trigger,
    })
    for (const step of steps as Array<Record<string, unknown>>) {
      if (!step || typeof step !== 'object') continue
      if (!step.name || typeof step.name !== 'string') continue
      const { id: _si, workflowId: _wi, createdAt: _sc, stepOrder: _so, ...stepRest } = step as any
      db.addWorkflowStep({ workflowId: wf.id, ...stepRest })
    }
    return db.getWorkflow(wf.id)
  })
  h(IPC.WORKFLOWS_DUPLICATE, async (_e, a) => {
    const wf = db.getWorkflow(a.id)
    if (!wf) throw new Error(`Workflow ${a.id} not found`)
    const { id: _i, createdAt: _c, updatedAt: _u, currentVersion: _v, steps, ...rest } = wf
    const copy = db.createWorkflow({ ...rest, name: `Copy of ${rest.name}` })
    for (const step of steps ?? []) {
      const { id: _si, workflowId: _wi, stepOrder: _so, ...stepRest } = step
      db.addWorkflowStep({ workflowId: copy.id, ...stepRest })
    }
    return db.getWorkflow(copy.id)
  })
  h(IPC.WORKFLOWS_ADD_STEP, async (_e, a) => db.addWorkflowStep(a))
  h(IPC.WORKFLOWS_UPDATE_STEP, async (_e, a) => {
    const { stepId, ...u } = a
    return db.updateWorkflowStep(stepId, u)
  })
  h(IPC.WORKFLOWS_DELETE_STEP, async (_e, a) => {
    db.deleteWorkflowStep(a.stepId)
  })
  h(IPC.WORKFLOWS_REORDER_STEPS, async (_e, a) => {
    db.reorderWorkflowSteps(a.workflowId, a.orderedIds)
  })
  h(IPC.WORKFLOWS_GET_SESSION, async (_e, a) => db.getSessionWorkflow(a.sessionId))
  h(IPC.WORKFLOWS_APPLY_SESSION, async (_e, a) => {
    db.applyWorkflowToSession(a.sessionId, a.workflowId)
    // Stamp the session so the sidebar can show the right icon/colour
    const wf = db.getWorkflow(a.workflowId)
    db.updateSession(a.sessionId, {
      sessionType: 'workflow',
      workflowName: wf?.name ?? undefined,
      skillName: null,
    })
  })
  h(IPC.WORKFLOWS_DETACH_SESSION, async (_e, a) => {
    db.detachWorkflowFromSession(a.sessionId)
    // Revert to plain chat (unless a skill is still attached)
    const sk = db.getSessionSkill(a.sessionId)
    if (!sk) {
      db.updateSession(a.sessionId, { sessionType: 'chat', workflowName: null })
    }
  })
  h(IPC.WORKFLOWS_ADVANCE_STEP, async (_e, a) => db.advanceWorkflowStep(a.sessionId))

  // ─── File dialogs (3.9) ──────────────────────────────────────────────────

  h(IPC.SKILLS_OPEN_FILE_DIALOG, async () => {
    const result = await dialog.showOpenDialog({
      title: 'Import Skill',
      filters: [{ name: 'Skill JSON', extensions: ['json'] }],
      properties: ['openFile'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return readFileSync(result.filePaths[0], 'utf-8')
  })

  h(IPC.WORKFLOWS_OPEN_FILE_DIALOG, async () => {
    const result = await dialog.showOpenDialog({
      title: 'Import Workflow',
      filters: [{ name: 'Workflow JSON', extensions: ['json'] }],
      properties: ['openFile'],
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return readFileSync(result.filePaths[0], 'utf-8')
  })
}
