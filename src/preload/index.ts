/**
 * Preload script — the ONLY bridge between renderer and main process.
 * Exposes a strictly typed API to the renderer via contextBridge.
 *
 * Security principles:
 *   - contextIsolation: true
 *   - nodeIntegration: false
 *   - Only explicitly whitelisted channels are accessible
 *   - No raw Electron APIs exposed — only our typed wrappers
 */

import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { WindowApi, IpcInvokeChannel, IpcEventChannel } from '../shared/ipc-types'
import type { IpcResult } from '../shared/types'

// Allowlist of invoke channels
const ALLOWED_INVOKE_CHANNELS: IpcInvokeChannel[] = [
  // Native dialogs
  'dialog:confirm',
  // Sessions
  'sessions:list',
  'sessions:get',
  'sessions:create',
  'sessions:update',
  'sessions:delete',
  'messages:list',
  'messages:add',
  'messages:delete',
  'messages:update-metadata',
  'rlm:query',
  'rlm:cancel',
  'rlm:status',
  'rlm:restart',
  'documents:list',
  'documents:list-session',
  'documents:upload',
  'documents:remove',
  'documents:toggle-session',
  'documents:get-chunk',
  'credentials:aws-status',
  'credentials:save-aws',
  'credentials:clear-aws',
  'credentials:test-aws',
  'credentials:list-tokens',
  'credentials:save-token',
  'credentials:delete-token',
  'credentials:encryption-available',
  'settings:get',
  'settings:save',
  'app:open-logs',
  'app:get-version',
  'app:check-update',
  'app:reset-data',
  // MCP servers
  'mcp:list',
  'mcp:add',
  'mcp:update',
  'mcp:remove',
  'mcp:toggle',
  'mcp:test',
  'mcp:list-session',
  'mcp:toggle-session',
  'mcp:list-tools',
  'mcp:save-secrets',
  'mcp:delete-secrets',
  'mcp:list-secret-keys',
  // Skills
  'skills:list',
  'skills:get',
  'skills:create',
  'skills:update',
  'skills:delete',
  'skills:list-versions',
  'skills:restore-version',
  'skills:prune-versions',
  'skills:export',
  'skills:import',
  'skills:duplicate',
  'skills:get-session',
  'skills:apply-session',
  'skills:detach-session',
  'skills:open-file-dialog',
  // Workflows
  'workflows:list',
  'workflows:get',
  'workflows:create',
  'workflows:update',
  'workflows:delete',
  'workflows:add-step',
  'workflows:update-step',
  'workflows:delete-step',
  'workflows:reorder-steps',
  'workflows:list-versions',
  'workflows:restore-version',
  'workflows:prune-versions',
  'workflows:export',
  'workflows:import',
  'workflows:duplicate',
  'workflows:get-session',
  'workflows:apply-session',
  'workflows:detach-session',
  'workflows:advance-step',
  'workflows:reset-session',
  'workflows:update-session-status',
  'workflows:open-file-dialog',
  // Evals
  'eval:create',
  'eval:update',
  'eval:archive',
  'eval:list',
  'eval:get',
  'eval:test',
  'eval:results:query',
  'eval:results:run',
  'eval:results:export',
  'eval:results:human-review',
  'eval:scores:run',
  'eval:profiles:list',
  'eval:profiles:create',
  'eval:profiles:update',
  'eval:profiles:delete',
  'eval:settings:get',
  'eval:settings:save',
  'eval:cleanup:now',
  'eval:workers:pause',
  'eval:workers:resume',
  'eval:workers:status',
  'eval:runs:list',
  'eval:runs:summaries',
  'eval:runs:delete',
  'eval:ab:compare',
  // Structured run logging
  'logging:cleanup',
  'logging:clear',
  // ── Native Agent Engine (NAE) ─────────────────────────────────────────────
  'nae:query',
  'nae:send-signal',
  'nae:cancel',
  'nae:status',
  'nae:restart',
  'nae:set-mode',
  'nae:reset-session',
  // NAE document generation
  'nae:read-file',
  'nae:open-file',
  'nae:pptx-slides',
  'nae:xlsx-html',
  // Boards
  'boards:list',
  'boards:get',
  'boards:create',
  'boards:update',
  'boards:delete',
  'boards:export',
  'boards:import',
  'boards:duplicate',
  'boards:list-versions',
  'boards:restore-version',
  'boards:prune-versions',
  'board-sources:list',
  'board-sources:add',
  'board-sources:update',
  'board-sources:remove',
  'board-sources:test',
  'board-sources:discover-schema',
  'board-schedule:get',
  'board-schedule:set',
  'board-refresh:trigger',
  'board-refresh:status',
  'board-cache:query',
  'board-cache:schema',
  'board-qa:history',
  'board-qa:ask',
  'board:generate-spec',
  'board:apply-session',
  'board:detach-session',
  'board:get-session',
  'board:settings:get',
  'board:settings:save',
  // Usage tracking
  'usage:get-summary',
  'usage:get-daily-trend',
  'usage:get-by-feature',
  'usage:get-by-model',
  'usage:get-token-split',
  'usage:get-session-costs',
  'usage:get-session-detail',
  'usage:get-recent-events',
  'usage:get-session-cost',
  'usage:export-csv',
  'usage:list-model-pricing',
  'usage:upsert-model-pricing',
  'usage:delete-model-pricing',
  'usage:list-used-models',
]

// Allowlist of event channels
const ALLOWED_EVENT_CHANNELS: IpcEventChannel[] = [
  'rlm:iteration',
  'rlm:final',
  'rlm:error',
  'rlm:warning',
  'rlm:status-change',
  'rlm:active-queries',
  'console:log',
  'document:parse-progress',
  'app:update-available',
  'app:deep-link',
  'mcp:status-change',
  'workflow:step-complete',
  'workflow:step-start',
  'workflow:complete',
  'workflow:failed',
  'workflow:human-review',
  // Evals
  'eval:worker:status',
  'eval:complete',
  'eval:throttle:status',
  // ── Native Agent Engine (NAE) — push events ────────────────────────────
  'nae:chunk',
  'nae:final',
  'nae:error',
  'nae:warning',
  'nae:status-change',
  'nae:active-queries',
  'nae:status-update',
  'nae:tool-call',
  'nae:tool-result',
  'nae:sub-agent',
  'nae:agent-plan',
  'nae:agent-state',
  'nae:token-budget',
  'nae:plot',
  'nae:file-ready',
  'nae:citation-verification',
  // Boards
  'board:refresh-complete',
  'board:refresh-progress',
  'board:spec-generated',
  'board-qa:chunk',
  'board-qa:final',
]

const api: WindowApi = {
  getPathForFile(file: File): string {
    return webUtils.getPathForFile(file)
  },

  invoke(channel, args) {
    if (!ALLOWED_INVOKE_CHANNELS.includes(channel)) {
      return Promise.resolve({
        ok: false,
        error: `Channel not allowed: ${channel}`,
      } as IpcResult<never>)
    }
    return ipcRenderer.invoke(channel, args)
  },

  on(channel, handler) {
    if (!ALLOWED_EVENT_CHANNELS.includes(channel)) {
      console.warn(`Event channel not allowed: ${channel}`)
      return () => {}
    }
    const listener = (_event: Electron.IpcRendererEvent, payload: unknown) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      handler(payload as any)
    }
    ipcRenderer.on(channel, listener)
    return () => ipcRenderer.removeListener(channel, listener)
  },

  off(channel, _handler) {
    ipcRenderer.removeAllListeners(channel)
  },
}

contextBridge.exposeInMainWorld('api', api)

// Type augmentation for the renderer
declare global {
  interface Window {
    api: WindowApi
  }
}
