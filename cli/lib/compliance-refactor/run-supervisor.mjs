// Runs one spec command for runSpec (live.mjs) and stops it gracefully when it runs too long. The command runs in a
// process group of its own; at the timeout the whole group gets SIGINT (what Ctrl+C sends: Playwright stops its
// tests, runs their teardown and fixture cleanup and writes its report), and only a group still alive after the
// grace period gets SIGKILL. A signal to this process (the caller stopped) is passed on to the group the same way.
// The group is led by run-group.mjs, a watchdog that stops the run the same way if this process is killed (it is in
// the caller's process group, the run is not); and this process stops the run if its own caller goes away.
// The outcome goes to a status file, so the command's own exit code is never mistaken for it:
//   { exit, signal, timedOut, stopped, killed, graceMs }
// Called as: node run-supervisor.mjs <json { cmd, cwd, timeoutMs, graceMs, status, stdout, stderr, caller }>
import { spawn } from 'node:child_process';
import { openSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const { cmd, cwd, timeoutMs, graceMs, status, stdout, stderr, caller } = JSON.parse(process.argv[2]);
const POSIX = process.platform !== 'win32';
const LEADER = fileURLToPath(new URL('./run-group.mjs', import.meta.url));
// the command's output goes to files: a process left behind holding a pipe could never keep the caller waiting
writeFileSync(stdout, ''); writeFileSync(stderr, '');
// (on Windows, which has no process groups, the command runs as before: the shell itself, ended at the limit)
const child = POSIX
  ? spawn(process.execPath, [LEADER, JSON.stringify({ cmd, cwd, graceMs, stdout, stderr, parent: process.pid })], { detached: true, stdio: 'ignore', env: process.env })
  : spawn(cmd, { cwd, shell: true, stdio: ['ignore', openSync(stdout, 'a'), openSync(stderr, 'a')], env: process.env });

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
  killTimer = setTimeout(() => { if (groupAlive()) { killed = true; signalGroup('SIGKILL'); } setTimeout(finish, 200); }, graceMs);
};
const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, stop);
// the caller is gone (killed, or ended without waiting): nobody reads the run any more, stop it
const watch = setInterval(() => { if (process.ppid !== caller) stop(); }, 500);

child.on('error', (e) => { exited = { code: null, signal: null }; writeFileSync(stderr, String(e && e.message)); clearTimeout(timer); clearInterval(watch); finish(); });
child.on('exit', (code, signal) => {
  exited = { code, signal };
  clearTimeout(timer); clearInterval(watch);
  if (!stopped) return finish();
  // the shell can end before the runner it started: wait for the whole group (its teardown) within the grace period
  const poll = setInterval(() => {
    if (groupAlive()) return;
    clearInterval(poll); clearTimeout(killTimer); finish();
  }, 100);
});
