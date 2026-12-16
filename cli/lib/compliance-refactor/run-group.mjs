// The leader of a spec run's process group (started by run-supervisor.mjs, detached): it starts the command in its
// own group and stays there until the command ends, as a watchdog. The supervisor lives in the caller's group, so a
// SIGKILL to that whole group (a tool timeout, a task stopped) ends the supervisor with its timer; the leader is then
// orphaned, notices, and stops the run as the supervisor would have: SIGINT to the group, so the teardown runs, and
// SIGKILL after the grace period. It ignores the group's SIGINT itself and is ended by the group's SIGKILL.
// Called as: node run-group.mjs <json { cmd, cwd, graceMs, stdout, stderr, parent }>
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, openSync } from 'node:fs';
import os from 'node:os';

const { cmd, cwd, graceMs, stdout, stderr, parent } = JSON.parse(process.argv[2]);
const POSIX = process.platform !== 'win32';
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => { /* the group's signal is for the command */ });
const child = spawn(cmd, { cwd, shell: true, stdio: ['ignore', openSync(stdout, 'a'), openSync(stderr, 'a')], env: process.env });

// the parent is the pid the supervisor gave, not the ppid read here: a supervisor that died before this line ran
// would already have left this process with another parent
let orphaned = false;
/** Is any process but the leader left in its group? (`ps` runs in the group too and is not counted) */
const othersInGroup = () => {
  const r = spawnSync('ps', ['-A', '-o', 'pid=,pgid='], { encoding: 'utf8' });
  if (r.status !== 0) return true;
  return r.stdout.split('\n').some((l) => { const [pid, pgid] = l.trim().split(/\s+/).map(Number); return pgid === process.pid && pid !== process.pid && pid !== r.pid; });
};
const group = (sig) => { try { process.kill(-process.pid, sig); } catch { /* gone */ } };
if (POSIX) {
  setInterval(() => {
    if (orphaned || process.ppid === parent) return;
    orphaned = true;
    group('SIGINT');
    setTimeout(() => group('SIGKILL'), graceMs);
  }, 500);
}
child.on('error', (e) => { appendFileSync(stderr, String(e && e.message)); process.exit(127); });
child.on('exit', (code, signal) => {
  // orphaned, nobody else watches what the command left behind (a worker still in its teardown): the leader stays
  // until the group holds nothing but itself, or the grace period is over and the group's SIGKILL ends it with them
  if (orphaned) { setInterval(() => { if (!othersInGroup()) process.exit(0); }, 200); return; }
  process.exit(code ?? (signal ? 128 + (os.constants.signals[signal] || 0) : 1));
});
