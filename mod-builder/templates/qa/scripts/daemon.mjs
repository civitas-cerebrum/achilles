#!/usr/bin/env node
// The watcher as a background process of its own, so it keeps reading the tracker and PRs between Claude sessions.
// Usage: daemon.mjs start|stop|status   (prints JSON: running, pid, log, workspace)
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, pluginRoot } from './lib/config.mjs';

const action = process.argv[2];
if (!['start', 'stop', 'status'].includes(action)) {
  console.error('usage: daemon.mjs start|stop|status');
  process.exit(2);
}
let cfg;
try { cfg = loadConfig(); } catch (err) { console.error(err.message); process.exit(1); }
mkdirSync(cfg.dir, { recursive: true });
const pidFile = join(cfg.dir, 'watch.pid');
const log = join(cfg.dir, 'watch.log');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0;
const running = pid > 0 && alive(pid);
const report = (extra) => console.log(JSON.stringify({ workspace: cfg.workspace, log, ...extra }));

if (action === 'status') report({ running, pid: running ? pid : null });
else if (action === 'stop') {
  if (running) process.kill(pid, 'SIGTERM');
  rmSync(pidFile, { force: true });
  report({ running: false, stopped: running });
} else if (running) report({ running: true, pid, started: false });
else {
  const out = openSync(log, 'a');
  const child = spawn(process.execPath, [join(pluginRoot, 'scripts', 'qa.mjs'), 'watch'], { cwd: cfg.workspace, detached: true, stdio: ['ignore', out, out] });
  child.on('error', (err) => { console.error(`the watcher did not start: ${err.message}`); process.exit(1); });
  child.unref();
  writeFileSync(pidFile, String(child.pid));
  report({ running: true, pid: child.pid, started: true });
}
