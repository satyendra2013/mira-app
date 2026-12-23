/**
 * Packaged-app smoke test. When MIRA_SMOKE_TEST=<result-file> is set (CI only),
 * the app boots normally, verifies the renderer and bundled runtime, writes a JSON
 * result to that file and exits (0 = pass, 1 = fail).
 */

import { app, type BrowserWindow } from 'electron'
import { spawnSync } from 'child_process'
import { existsSync, writeFileSync } from 'fs'
import { join } from 'path'
import log from 'electron-log'

export const SMOKE_RESULT_PATH = process.env['MIRA_SMOKE_TEST'] || ''
export const isSmokeTest = SMOKE_RESULT_PATH !== ''

// The app must stay alive this long after the renderer loads to count as "started".
const STAY_ALIVE_MS = 10_000

let reported = false
const loadFailures: string[] = []

// Registered at import so windows created before runSmokeChecks (e.g. splash) are covered.
if (isSmokeTest) {
  app.on('web-contents-created', (_e, contents) => {
    contents.on('did-fail-load', (_ev, code, desc, url) =>
      loadFailures.push(`failed to load ${url}: ${code} ${desc}`)
    )
  })
}

export function reportSmokeResult(
  ok: boolean,
  failures: string[],
  info: Record<string, unknown> = {}
): void {
  if (!isSmokeTest || reported) return
  reported = true
  const result = { ok, failures, platform: process.platform, arch: process.arch, ...info }
  log.info('[smoke] result:', JSON.stringify(result))
  try {
    writeFileSync(SMOKE_RESULT_PATH, JSON.stringify(result, null, 2), 'utf-8')
  } catch (err) {
    log.error('[smoke] could not write result file:', err)
  }
  app.exit(ok ? 0 : 1)
}

function checkBundledRuntime(failures: string[]): string {
  const res = process.resourcesPath
  const python =
    process.platform === 'win32'
      ? join(res, 'python', 'python.exe')
      : join(res, 'python', 'bin', 'python3')

  const required = [
    python,
    join(res, 'scripts', 'rlm-bridge.pyc'),
    join(res, 'scripts', 'nae-bridge.pyc'),
    join(res, 'rlm_context'),
    join(res, 'nae_context'),
    join(res, 'requirements.txt'),
  ]
  for (const p of required) if (!existsSync(p)) failures.push(`missing resource: ${p}`)

  // venv + ensurepip are needed for first-run engine bootstrap; ssl for pip/LLM APIs.
  const py = spawnSync(
    python,
    ['-c', 'import sys, venv, ensurepip, ssl, sqlite3; print(sys.version)'],
    {
      encoding: 'utf8',
      timeout: 60_000,
    }
  )
  if (py.status !== 0) {
    failures.push(
      `bundled python failed: ${py.error?.message ?? py.stderr?.trim() ?? `exit ${py.status}`}`
    )
  }
  return py.stdout?.trim() ?? ''
}

export function runSmokeChecks(window: BrowserWindow): void {
  if (!isSmokeTest) return
  log.info('[smoke] smoke test mode enabled')

  window.webContents.once('did-fail-load', (_e, code, desc) =>
    reportSmokeResult(false, [`renderer failed to load: ${code} ${desc}`])
  )
  window.webContents.on('render-process-gone', (_e, details) =>
    reportSmokeResult(false, [`renderer process gone: ${details.reason}`])
  )

  window.webContents.once('did-finish-load', () => {
    setTimeout(async () => {
      const failures: string[] = [...loadFailures]
      let rootChildren = 0
      try {
        rootChildren = await window.webContents.executeJavaScript(
          'document.getElementById("root")?.childElementCount ?? 0'
        )
      } catch (err) {
        failures.push(`renderer script error: ${String(err)}`)
      }
      if (rootChildren === 0) failures.push('renderer did not mount React root')

      const python = checkBundledRuntime(failures)
      reportSmokeResult(failures.length === 0, failures, { python, rootChildren })
    }, STAY_ALIVE_MS)
  })
}
