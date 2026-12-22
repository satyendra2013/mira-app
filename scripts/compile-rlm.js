#!/usr/bin/env node
/**
 * compile-rlm.js  (invoked via `npm run compile-engines`)
 *
 * Compiles resources/rlm_context/ and scripts/rlm-bridge.py to .pyc bytecode,
 * AND resources/nae_context/ and scripts/nae-bridge.py, using the bundled
 * Python interpreter (resources/python/).
 *
 * Because the SAME interpreter is shipped inside the app and used to create
 * the user venv, the magic number in every .pyc file is guaranteed to match
 * the runtime Python — no more "Bad magic number" errors.
 *
 * Must run AFTER: npm run download-python
 * Usage:          npm run compile-engines   (or: node scripts/compile-rlm.js)
 */

'use strict'

const { execSync } = require('child_process')
const { existsSync } = require('fs')
const { join } = require('path')

const ROOT_DIR = join(__dirname, '..')
const PYTHON_BIN =
  process.platform === 'win32'
    ? join(ROOT_DIR, 'bundled-python', 'python.exe')
    : join(ROOT_DIR, 'bundled-python', 'bin', 'python3')

if (!existsSync(PYTHON_BIN)) {
  console.error(`❌  Bundled Python not found: ${PYTHON_BIN}`)
  console.error('    Run: npm run download-python')
  process.exit(1)
}

const RLM_CONTEXT_DIR = join(ROOT_DIR, 'resources', 'rlm_context')
const RLM_BRIDGE_SCRIPT = join(ROOT_DIR, 'scripts', 'rlm-bridge.py')
const NAE_CONTEXT_DIR = join(ROOT_DIR, 'resources', 'nae_context')
const NAE_BRIDGE_SCRIPT = join(ROOT_DIR, 'scripts', 'nae-bridge.py')

console.log('🔨  Compiling resources/rlm_context/ → .pyc')
execSync(`"${PYTHON_BIN}" -m compileall -b -q "${RLM_CONTEXT_DIR}"`, { stdio: 'inherit' })

console.log('🔨  Compiling scripts/rlm-bridge.py → .pyc')
execSync(`"${PYTHON_BIN}" -m compileall -b -q "${RLM_BRIDGE_SCRIPT}"`, { stdio: 'inherit' })

if (existsSync(NAE_CONTEXT_DIR)) {
  console.log('🔨  Compiling resources/nae_context/ → .pyc')
  execSync(`"${PYTHON_BIN}" -m compileall -b -q "${NAE_CONTEXT_DIR}"`, { stdio: 'inherit' })
} else {
  console.warn('⚠️   resources/nae_context/ not found — skipping NAE context compilation')
}

if (existsSync(NAE_BRIDGE_SCRIPT)) {
  console.log('🔨  Compiling scripts/nae-bridge.py → .pyc')
  execSync(`"${PYTHON_BIN}" -m compileall -b -q "${NAE_BRIDGE_SCRIPT}"`, { stdio: 'inherit' })
} else {
  console.warn('⚠️   scripts/nae-bridge.py not found — skipping NAE bridge compilation')
}

const ver = execSync(`"${PYTHON_BIN}" --version`, { encoding: 'utf-8' }).trim()
console.log(`✅  Done — bytecode compiled with ${ver}`)
