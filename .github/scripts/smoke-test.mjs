// Launches an installed MIRA build in smoke-test mode and fails if it does not boot.
// Usage: node .github/scripts/smoke-test.mjs <path-to-executable> [extra electron args...]
import { spawn } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

const [exe, ...args] = process.argv.slice(2)
const TIMEOUT_MS = 180_000

if (!exe || !existsSync(exe)) {
  console.error(`Executable not found: ${exe}`)
  process.exit(1)
}

const resultFile = join(tmpdir(), `mira-smoke-${Date.now()}.json`)
console.log(`Launching ${exe} ${args.join(' ')}`)

const child = spawn(exe, args, {
  env: { ...process.env, MIRA_SMOKE_TEST: resultFile, ELECTRON_ENABLE_LOGGING: '1' },
  stdio: ['ignore', 'inherit', 'inherit'],
})

const timer = setTimeout(() => {
  console.error(`Timed out after ${TIMEOUT_MS / 1000}s — app hung or never finished loading`)
  child.kill('SIGKILL')
}, TIMEOUT_MS)

child.on('error', (err) => {
  clearTimeout(timer)
  console.error('Failed to launch:', err)
  process.exit(1)
})

child.on('exit', (code, signal) => {
  clearTimeout(timer)
  console.log(`App exited: code=${code} signal=${signal}`)

  let result = null
  if (existsSync(resultFile)) result = JSON.parse(readFileSync(resultFile, 'utf-8'))
  console.log('Smoke result:', JSON.stringify(result, null, 2))

  // The result file is authoritative: wrappers like the Windows portable launcher may not forward exit codes.
  if (result?.ok) {
    console.log('SMOKE TEST PASSED')
    process.exit(0)
  }
  if (!result)
    console.error('No result written — the app exited or crashed before it finished starting.')
  printAppLogs()
  console.error('SMOKE TEST FAILED')
  process.exit(1)
})

function printAppLogs() {
  const home = homedir()
  const bases =
    {
      darwin: [join(home, 'Library', 'Logs')],
      win32: [process.env.APPDATA ?? ''],
      linux: [join(home, '.config')],
    }[process.platform] ?? []
  const seen = new Set()
  for (const base of bases) {
    for (const name of ['MIRA', 'mira']) {
      const dir = process.platform === 'darwin' ? join(base, name) : join(base, name, 'logs')
      if (!existsSync(dir) || seen.has(dir.toLowerCase())) continue
      seen.add(dir.toLowerCase())
      for (const f of readdirSync(dir).filter((n) => n.endsWith('.log'))) {
        const lines = readFileSync(join(dir, f), 'utf-8').split('\n').slice(-80).join('\n')
        console.log(`\n----- ${join(dir, f)} (last 80 lines) -----\n${lines}`)
      }
    }
  }
}
