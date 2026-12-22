/**
 * Keeps board data-source secrets (passwords, tokens) out of mira.db.
 * Secrets live in the encrypted credential store, keyed by source id.
 */

import type { BoardSource } from '../shared/board-types'
import type { DatabaseManager } from './db'
import { CredentialStore } from './credential-store'
import { log } from './logger'

const SECRET_KEYS = new Set(['password', 'token', 'connectionString'])

export function splitSecrets(config: Record<string, unknown> = {}): {
  publicConfig: Record<string, unknown>
  secrets: Record<string, string>
} {
  const publicConfig: Record<string, unknown> = {}
  const secrets: Record<string, string> = {}
  for (const [k, v] of Object.entries(config)) {
    if (SECRET_KEYS.has(k)) secrets[k] = String(v ?? '')
    else publicConfig[k] = v
  }
  return { publicConfig, secrets }
}

/** Full connector config: public fields from the DB plus decrypted secrets. */
export function configWithSecrets(source: BoardSource): Record<string, unknown> {
  return { ...source.config, ...CredentialStore.getBoardSecrets(source.id) }
}

/** One-time move of secrets saved by older versions from mira.db into the credential store. */
export function migrateBoardSecrets(db: DatabaseManager): void {
  try {
    for (const board of db.listBoards()) {
      for (const source of db.listBoardSources(board.id)) {
        const { publicConfig, secrets } = splitSecrets(source.config)
        if (Object.keys(secrets).length === 0) continue
        CredentialStore.saveBoardSecrets(source.id, secrets)
        db.updateBoardSource(source.id, { config: publicConfig })
        log.info(`Moved secrets for board source ${source.id} to credential store`)
      }
    }
  } catch (e) {
    log.error('Board secret migration failed:', e)
  }
}
