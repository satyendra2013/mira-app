/**
 * Memory promotion bridge.
 *
 * Spawns the Python MemoryPromoter in a one-shot subprocess to move durable
 * facts from a session's conversation summary + episodic memory into global
 * user_memory.json and reflection_lessons.json.
 *
 * This runs on session delete and graceful app shutdown. It is async but does
 * NOT block the renderer; failures are logged and swallowed.
 */
import { spawn } from 'node:child_process'
import { app } from 'electron'
import log from 'electron-log'
import { is } from '@electron-toolkit/utils'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import type { DatabaseManager } from './db'

const PROMOTION_TIMEOUT_MS = 15_000

export interface PromotionInput {
  sessionId: string
  rollingSummary: string
  recentTurnsJson: string
  episodes: Array<{
    entity: string
    predicate: string
    value: string
    confidence: number
    turn_index: number
  }>
  signals?: Array<{
    type: 'user_correction' | 'artifact_regenerated' | 'tool_failure'
    text?: string
    reason?: string
    tool?: string
    context?: string
  }>
  userDataDir: string
}

export interface PromotionResult {
  preferences_added: number
  workflows_added: number
  lessons_added: number
  episodes_compacted: number
  errors: string[]
}

async function resolvePython(): Promise<string> {
  const venvPath = join(app.getPath('userData'), 'mira-venv')
  const venvPython =
    process.platform === 'win32'
      ? join(venvPath, 'Scripts', 'python.exe')
      : join(venvPath, 'bin', 'python3')
  if (existsSync(venvPython)) return venvPython

  const bundledPath = join(app.getAppPath(), 'bundled-python', 'bin', 'python3')
  if (existsSync(bundledPath)) return bundledPath

  return 'python3'
}

function resolveNaeContextDir(): string {
  return is.dev ? join(app.getAppPath(), 'resources') : process.resourcesPath
}

/**
 * Promote session memory to global memory stores.
 *
 * @returns PromotionResult, or null if promotion could not run.
 */
export async function promoteSessionMemory(
  input: PromotionInput,
  _db: DatabaseManager
): Promise<PromotionResult | null> {
  const python = await resolvePython()
  const naeContextDir = resolveNaeContextDir()

  const code = [
    'import sys, json',
    `sys.path.insert(0, ${JSON.stringify(naeContextDir)})`,
    'from nae_context.memory_promoter import MemoryPromoter, _episodes_from_dicts',
    'from nae_context.user_memory import UserMemory',
    'from nae_context.reflection_memory import ReflectionMemory',
    'from nae_context.nae_types import NAEConfig',
    `cfg = NAEConfig(user_data_dir=${JSON.stringify(input.userDataDir)})`,
    `user_memory = UserMemory(${JSON.stringify(input.userDataDir)})`,
    'reflection_memory = ReflectionMemory(cfg)',
    'promoter = MemoryPromoter(user_memory, reflection_memory)',
    'episodes = _episodes_from_dicts(' + JSON.stringify(input.episodes) + ')',
    'result = promoter.promote_session(',
    '    ' + JSON.stringify(input.sessionId) + ',',
    '    ' + JSON.stringify(input.rollingSummary) + ',',
    '    ' + JSON.stringify(input.recentTurnsJson) + ',',
    '    episodes,',
    '    ' + JSON.stringify(input.signals ?? []) + ',',
    ')',
    'print("PROMOTION_RESULT:" + json.dumps(result.as_dict()))',
  ].join('\n')

  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    const proc = spawn(python, ['-c', code], {
      env: {
        ...process.env,
        NAE_CONTEXT_PATH: naeContextDir,
      },
      timeout: PROMOTION_TIMEOUT_MS,
    })

    const timer = setTimeout(() => {
      log.warn(`[memory-promoter] Promotion timed out for session ${input.sessionId}`)
      proc.kill()
      resolve(null)
    }, PROMOTION_TIMEOUT_MS)

    proc.stdout.on('data', (d: Buffer) => {
      stdout += d.toString()
    })
    proc.stderr.on('data', (d: Buffer) => {
      stderr += d.toString()
    })

    proc.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) {
        log.warn(`[memory-promoter] Promotion exited ${code}: ${stderr.slice(0, 400)}`)
        resolve(null)
        return
      }

      const marker = 'PROMOTION_RESULT:'
      const idx = stdout.lastIndexOf(marker)
      if (idx === -1) {
        log.warn('[memory-promoter] No result marker in stdout')
        resolve(null)
        return
      }

      try {
        const result = JSON.parse(stdout.slice(idx + marker.length).trim()) as PromotionResult
        resolve(result)
      } catch (e) {
        log.warn('[memory-promoter] Failed to parse promotion result:', e)
        resolve(null)
      }
    })

    proc.on('error', (err) => {
      clearTimeout(timer)
      log.warn('[memory-promoter] Failed to spawn promoter:', err)
      resolve(null)
    })
  })
}

/**
 * Load a session's conversation summary and episodic memory, then promote.
 *
 * Safe to call even when the session has no summary or episodes.
 */
export async function promoteSessionById(
  sessionId: string,
  db: DatabaseManager
): Promise<PromotionResult | null> {
  const summary = db.getConversationSummary(sessionId)
  if (!summary) {
    log.debug(`[memory-promoter] No conversation summary for session ${sessionId}; skipping`)
    return null
  }

  // Episodic file path mirrors MemoryManager._episodes_path().
  const safeId = sessionId.replaceAll(/[^a-zA-Z0-9\-_]/g, '_')
  const episodesPath = join(app.getPath('userData'), 'memory', `mira_nae_episodes_${safeId}.json`)

  let episodes: PromotionInput['episodes'] = []
  try {
    if (existsSync(episodesPath)) {
      const { readFileSync } = await import('node:fs')
      const raw = JSON.parse(readFileSync(episodesPath, 'utf-8'))
      episodes = Array.isArray(raw.episodes) ? raw.episodes : []
    }
  } catch (e) {
    log.warn(`[memory-promoter] Failed to load episodes for ${sessionId}:`, e)
  }

  return promoteSessionMemory(
    {
      sessionId,
      rollingSummary: summary.rollingSummary,
      recentTurnsJson: summary.recentTurnsJson,
      episodes,
      userDataDir: app.getPath('userData'),
    },
    db
  )
}
