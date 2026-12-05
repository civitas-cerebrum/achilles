#!/usr/bin/env node
// Starts the headless QA session detached, so it outlives the developer's session, and prints its pid.
// Usage: launch.mjs <QA workspace> <run dir> <session id> new|resume   (the prompt is <run dir>/prompt.md)
import { spawn } from 'node:child_process'
import { openSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const [cwd, dir, session, mode] = process.argv.slice(2)
if (!cwd || !dir || !session || !['new', 'resume'].includes(mode)) {
  console.error('usage: launch.mjs <QA workspace> <run dir> <session id> new|resume')
  process.exit(2)
}
const prompt = readFileSync(join(dir, 'prompt.md'), 'utf8')
// Only the workspace's own settings, plus Achilles: a developer's user-level hooks (a SessionStart watcher, say)
// can hold a print-mode session before its first turn.
const settings = JSON.stringify({ enabledPlugins: { 'achilles@achilles': true } })
const args = ['-p', prompt, '--permission-mode', 'auto', '--model', 'opus', '--output-format', 'json',
  '--setting-sources', 'project,local', '--settings', settings,
  ...(mode === 'resume' ? ['--resume', session] : ['--session-id', session])]
const out = openSync(join(dir, mode === 'resume' ? 'out-resume.json' : 'out.json'), 'w')
const err = openSync(join(dir, 'err.log'), 'a')
// Without this variable print mode stops the background orchestrator ten minutes after the first turn.
const env = { ...process.env, CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: '0', __DEV_MOD_ENV___CHILD: '1' }
const child = spawn('claude', args, { cwd, detached: true, stdio: ['ignore', out, err], env })
child.on('error', e => { console.error(`claude did not start: ${e.message}`); process.exit(1) })
child.unref()
writeFileSync(join(dir, 'pid'), String(child.pid))
console.log(child.pid)
