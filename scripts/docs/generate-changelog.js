#!/usr/bin/env node
/**
 * generate-changelog.js
 *
 * Reads CHANGELOG.md from the mira-app root and converts it to an MDX page
 * at docs/_auto/changelog.mdx. Run on every push to main that touches CHANGELOG.md.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
// scripts/docs/ → mira-app root
const repoRoot = join(__dirname, '..', '..')

const changelogPath = join(repoRoot, 'CHANGELOG.md')
const outputPath = join(repoRoot, 'docs', '_auto', 'changelog.mdx')

// Read source
const raw = readFileSync(changelogPath, 'utf8')

// Strip the top-level H1 (we'll add frontmatter instead)
const body = raw.replace(/^# .+\n/, '').trim()

const mdx = `---
title: "Changelog"
description: "Auto-generated from CHANGELOG.md on every release."
icon: "history"
sidebarTitle: "Changelog"
---

<Info>
  This page is generated automatically from
  [CHANGELOG.md](https://github.com/satyendra2013/mira-app/blob/main/CHANGELOG.md).
  Do not edit it directly.
</Info>

${body}
`

mkdirSync(dirname(outputPath), { recursive: true })
writeFileSync(outputPath, mdx, 'utf8')
console.log(`✅ Generated ${outputPath}`)
