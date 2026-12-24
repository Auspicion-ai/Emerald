#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import path from 'node:path'

const root = process.cwd()
const tsx = path.join(root, 'node_modules', '.bin', 'tsx')
const cli = path.join(root, 'tests', 'harness', 'cli.ts')
const result = spawnSync(tsx, [cli, 'live-electron', ...process.argv.slice(2)], { cwd: root, stdio: 'inherit' })
process.exit(result.status ?? 1)
