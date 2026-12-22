#!/usr/bin/env node
/**
 * download-python.js
 *
 * Downloads a python-build-standalone interpreter for the current platform/arch
 * and extracts it to resources/python/.  Uses --strip-components=1 so the
 * final layout is:
 *
 *   resources/python/
 *     bin/python3      (macOS / Linux)
 *     python.exe       (Windows)
 *     lib/python3.11/
 *     ...
 *
 * The bundled interpreter is then used by:
 *   1. `npm run compile-engines` (scripts/compile-engines.js) — compiles .pyc with the exact Python version
 *   2. rlm-manager.ts         — creates the user venv from the same interpreter
 *
 * This guarantees the .pyc magic-number always matches the runtime Python.
 *
 * Usage: node scripts/download-python.js   (or `npm run download-python`)
 */

'use strict'

const { execSync } = require('child_process')
const { existsSync, mkdirSync, rmSync, createWriteStream } = require('fs')
const { join } = require('path')
const https = require('https')
const os = require('os')

// ─── Configuration ─────────────────────────────────────────────────────────────
// Update these constants when a new Python 3.11.x patch is released.
const PYTHON_VERSION = '3.11.12'
const RELEASE_DATE = '20250409'
const BASE_URL = `https://github.com/astral-sh/python-build-standalone/releases/download/${RELEASE_DATE}`

// ─── Paths ─────────────────────────────────────────────────────────────────────
const ROOT_DIR = join(__dirname, '..')
const DEST_DIR = join(ROOT_DIR, 'bundled-python')

// ─── Platform → tarball target string ─────────────────────────────────────────
function getPlatformTarget() {
  const { platform, arch } = process
  if (platform === 'darwin') {
    if (arch === 'arm64') return 'aarch64-apple-darwin'
    if (arch === 'x64') return 'x86_64-apple-darwin'
  }
  if (platform === 'win32') {
    if (arch === 'x64') return 'x86_64-pc-windows-msvc'
  }
  if (platform === 'linux') {
    if (arch === 'x64') return 'x86_64-unknown-linux-gnu'
    if (arch === 'arm64') return 'aarch64-unknown-linux-gnu'
  }
  throw new Error(`Unsupported platform: ${platform}/${arch}`)
}

function getBundledPythonBin() {
  return process.platform === 'win32'
    ? join(DEST_DIR, 'python.exe')
    : join(DEST_DIR, 'bin', 'python3')
}

// ─── HTTPS download with redirect following ────────────────────────────────────
function download(url, destPath) {
  return new Promise((resolve, reject) => {
    const file = createWriteStream(destPath)

    function get(currentUrl) {
      https
        .get(currentUrl, { headers: { 'User-Agent': 'mira-build/1.0' } }, (res) => {
          // Follow redirects (GitHub releases redirect to objects.githubusercontent.com)
          if ([301, 302, 307, 308].includes(res.statusCode)) {
            return get(res.headers.location)
          }
          if (res.statusCode !== 200) {
            file.close()
            return reject(new Error(`HTTP ${res.statusCode} — ${currentUrl}`))
          }
          const total = Number.parseInt(res.headers['content-length'] || '0', 10)
          let received = 0
          res.on('data', (chunk) => {
            received += chunk.length
            if (total > 0) {
              const pct = Math.round((received / total) * 100)
              process.stdout.write(
                `\r   ${pct}%  ${(received / 1e6).toFixed(1)} / ${(total / 1e6).toFixed(1)} MB`
              )
            }
          })
          res.pipe(file)
          file.on('finish', () => {
            process.stdout.write('\n')
            file.close(resolve)
          })
        })
        .on('error', (err) => {
          file.close()
          reject(err)
        })
    }

    get(url)
  })
}

// ─── Main ──────────────────────────────────────────────────────────────────────
async function main() {
  const pythonBin = getBundledPythonBin()

  if (existsSync(pythonBin)) {
    console.log('✅  Bundled Python already present — skipping download')
    console.log(`    ${pythonBin}`)
    return
  }

  const target = getPlatformTarget()
  const filename = `cpython-${PYTHON_VERSION}+${RELEASE_DATE}-${target}-install_only.tar.gz`
  const url = `${BASE_URL}/${filename}`
  const tmpFile = join(os.tmpdir(), filename)

  console.log(`🐍  Downloading Python ${PYTHON_VERSION} for ${target}`)
  console.log(`    ${url}`)

  // Clean and recreate destination directory
  if (existsSync(DEST_DIR)) rmSync(DEST_DIR, { recursive: true, force: true })
  mkdirSync(DEST_DIR, { recursive: true })

  await download(url, tmpFile)
  console.log('✅  Download complete')

  // --strip-components=1 removes the top-level "python/" dir in the tarball
  // so we get  resources/python/bin/python3  instead of  resources/python/python/bin/python3
  console.log(`📦  Extracting to ${DEST_DIR} …`)
  // GNU tar (e.g. from Git Bash on PATH) parses "C:\..." as a remote host; use Windows' bsdtar.
  const tarBin =
    process.platform === 'win32'
      ? `"${join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe')}"`
      : 'tar'
  execSync(`${tarBin} -xzf "${tmpFile}" -C "${DEST_DIR}" --strip-components=1`, {
    stdio: 'inherit',
  })
  console.log('✅  Extraction complete')

  // Cleanup temp tarball (best effort)
  try {
    rmSync(tmpFile)
  } catch {
    /* ignore */
  }

  if (!existsSync(pythonBin)) {
    throw new Error(`Python binary not found after extraction: ${pythonBin}`)
  }

  // Smoke-test the binary
  const ver = execSync(`"${pythonBin}" --version`, { encoding: 'utf-8' }).trim()
  console.log(`🎉  Bundled Python ready: ${ver}`)
  console.log(`    ${pythonBin}`)
}

main().catch((err) => {
  console.error(`\n❌  Failed to download Python: ${err.message}`)
  process.exit(1)
})
