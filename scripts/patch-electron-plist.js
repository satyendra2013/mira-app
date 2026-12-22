/**
 * Patches the local Electron binary's Info.plist so macOS shows "MIRA"
 * in the menu bar (instead of "Electron") during development.
 *
 * Runs automatically via the "postinstall" npm script.
 */

const { execSync } = require('child_process')
const path = require('path')
const fs = require('fs')

const plist = path.join(__dirname, '../node_modules/electron/dist/Electron.app/Contents/Info.plist')

if (!fs.existsSync(plist)) {
  console.log('[patch-electron-plist] Info.plist not found — skipping.')
  process.exit(0)
}

try {
  execSync(`/usr/libexec/PlistBuddy -c "Set :CFBundleName MIRA" "${plist}"`)
  execSync(`/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName MIRA" "${plist}"`)
  console.log('[patch-electron-plist] ✓ Patched CFBundleName and CFBundleDisplayName → MIRA')
} catch (err) {
  console.warn(
    '[patch-electron-plist] Could not patch plist (non-macOS or permissions):',
    err.message
  )
}
