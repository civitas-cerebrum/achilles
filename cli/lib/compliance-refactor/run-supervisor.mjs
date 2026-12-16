// Runs one spec command for runSpec (live.mjs) and stops it gracefully when it runs too long. The command runs in a
// process group of its own; at the timeout the whole group gets SIGINT (what Ctrl+C sends: Playwright stops its
// tests, runs their teardown and fixture cleanup and writes its report), and only a group still alive after the
// grace period gets SIGKILL. A signal to this process (the caller stopped) is passed on to the group the same way.
// The outcome goes to a status file, so the command's own exit code is never mistaken for it:
//   { exit, signal, timedOut, stopped, killed, graceMs }
// Called as: node run-supervisor.mjs <json { cmd, cwd, timeoutMs, graceMs, status, stdout, stderr }>
import { spawn } from 'node:child_process';
import { openSync, writeFileSync } from 'node:fs';

const { cmd, cwd, timeoutMs, graceMs, status, stdout, stderr } = JSON.parse(process.argv[2]);
const POSIX = process.platform !== 'win32';
// the command's output goes to files: a process left behind holding a pipe could never keep the caller waiting
const child = spawn(cmd, { cwd, shell: true, detached: POSIX, stdio: ['ignore', openSync(stdout, 'w'), openSync(stderr, 'w')], env: process.env });

let timedOut = false; let stopped = false; let killed = false; let exited = null;
let killTimer = null;
const signalGroup = (sig) => {
  try { if (POSIX) process.kill(-child.pid, sig); else child.kill(sig); } catch { /* the group is gone */ }
};
const groupAlive = () => {
  if (!POSIX) return exited === null;
  try { process.kill(-child.pid, 0); return true; } catch { return false; }
};
const finish = () => {
  writeFileSync(status, JSON.stringify({ exit: exited ? exited.code : null, signal: exited ? exited.signal : null, timedOut, stopped, killed, graceMs }));
  process.exit(0);
};
// stop gracefully: SIGINT to the group, and SIGKILL only once the grace period is over
const stop = () => {
  if (stopped) return;
  stopped = true;
  signalGroup('SIGINT');
  killTimer = setTimeout(() => { killed = true; signalGroup('SIGKILL'); setTimeout(finish, 200); }, graceMs);
};
const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, stop);

child.on('error', (e) => { exited = { code: null, signal: null }; writeFileSync(stderr, String(e && e.message)); clearTimeout(timer); finish(); });
child.on('exit', (code, signal) => {
  exited = { code, signal };
  clearTimeout(timer);
  if (!stopped) return finish();
  // the shell can end before the runner it started: wait for the whole group (its teardown) within the grace period
  const poll = setInterval(() => {
    if (groupAlive()) return;
    clearInterval(poll); clearTimeout(killTimer); finish();
  }, 100);
});
