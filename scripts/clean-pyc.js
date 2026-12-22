#!/usr/bin/env node
/**
 * clean-pyc.js
 *
 * Removes all .pyc files and __pycache__ directories from the project,
 * excluding node_modules. Cross-platform (macOS, Windows, Linux).
 *
 * Called by: npm run clean
 */

'use strict'

const { rmSync, readdirSync, statSync } = require('fs')
const { join } = require('path')

const ROOT = join(__dirname, '..')
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git'])

let removedFiles = 0
let removedDirs = 0

function walk(dir) {
  let entries
  try {
    entries = readdirSync(dir)
  } catch {
    return
  }

  for (const entry of entries) {
    if (SKIP_DIRS.has(entry)) continue

    const fullPath = join(dir, entry)
    let stat
    try {
      stat = statSync(fullPath)
    } catch {
      continue
    }

    if (stat.isDirectory()) {
      if (entry === '__pycache__') {
        try {
          rmSync(fullPath, { recursive: true, force: true })
          removedDirs++
        } catch (e) {
          console.warn(`  ⚠️  Could not remove ${fullPath}: ${e.message}`)
        }
      } else {
        walk(fullPath)
      }
    } else if (entry.endsWith('.pyc') || entry.endsWith('.pyo')) {
      try {
        rmSync(fullPath, { force: true })
        removedFiles++
      } catch (e) {
        console.warn(`  ⚠️  Could not remove ${fullPath}: ${e.message}`)
      }
    }
  }
}

console.log('🧹  Cleaning .pyc / __pycache__…')
walk(ROOT)
console.log(`✅  Removed ${removedFiles} .pyc file(s) and ${removedDirs} __pycache__ dir(s)`)
