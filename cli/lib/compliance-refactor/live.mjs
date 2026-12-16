// The live half of the proof: run a spec and read each test's result, and the "does it still fail when it
// should" check. The second seeds one wrong expectation at a time into the spec (the literal a check compares
// with, changed in place), runs that one test, requires it to go red at that check, and restores the file.
// A check that stays green with a wrong expectation cannot fail and is reported.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TRANSIENT } from './extract.mjs';

export const DEFAULT_RUNNER = 'npx playwright test';
export const DEFAULT_RUN_TIMEOUT_MS = 540000;
export const DEFAULT_RUN_GRACE_MS = 120000;
const SUPERVISOR = fileURLToPath(new URL('./run-supervisor.mjs', import.meta.url));

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * Runs `<runner> <target> --reporter=json` in `root` and returns `{ exit, tests[], error, timedOut }`; each test is
 * `{ title, file, line, status: passed | failed | skipped, sentinel, errorLines[] }`. A run still going after
 * `timeoutMs` (once per pass: a run repeated n times gets n times as long) is stopped gracefully (run-supervisor.mjs: SIGINT to its process group, so its teardown runs, and SIGKILL
 * only after `graceMs`) and comes back `timedOut`, with no tests: whatever report it wrote on the way out is of an
 * interrupted run and says nothing about its tests. `killed` says the grace period ran out.
 */
export function runSpec({ root, runner = DEFAULT_RUNNER, target, repeat = 1, timeoutMs = DEFAULT_RUN_TIMEOUT_MS, graceMs = DEFAULT_RUN_GRACE_MS }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'achilles-refactor-run-'));
  const out = path.join(dir, 'report.json');
  const files = { status: path.join(dir, 'status.json'), stdout: path.join(dir, 'stdout.txt'), stderr: path.join(dir, 'stderr.txt') };
  const cmd = `${runner} ${shq(target)} --reporter=json${repeat > 1 ? ` --repeat-each=${repeat}` : ''}`;
  const limitMs = timeoutMs * Math.max(1, repeat);
  // the supervisor ends by itself after the timeout and the grace period; this bound only covers a supervisor that hangs
  const r = spawnSync(process.execPath, [SUPERVISOR, JSON.stringify({ cmd, cwd: root, timeoutMs: limitMs, graceMs, caller: process.pid, ...files })], { encoding: 'utf8', timeout: limitMs + graceMs + 60000, killSignal: 'SIGKILL', env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: out, PLAYWRIGHT_JSON_OUTPUT_FILE: out, FORCE_COLOR: '0' } });
  const read = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
  let st = null;
  try { st = JSON.parse(read(files.status)); } catch { /* reported below */ }
  const stdout = read(files.stdout); const stderr = read(files.stderr);
  let report = null;
  try { report = JSON.parse(existsSync(out) ? readFileSync(out, 'utf8') : stdout); } catch { /* reported below */ }
  rmSync(dir, { recursive: true, force: true });
  const secs = (ms) => `${Math.round(ms / 1000)} s`;
  if (!st) return { exit: null, command: cmd, tests: [], timedOut: false, stopped: true, error: `the run was cut off without an outcome (${r.error ? r.error.code || r.error.message : `exit ${r.status}`}${r.stderr ? `: ${String(r.stderr).trim().split('\n').slice(-3).join(' | ').slice(0, 400)}` : ''})` };
  if (st.timedOut) {
    return {
      exit: st.exit, command: cmd, tests: [], timedOut: true, killed: st.killed,
      error: `the run timed out after ${secs(limitMs)}${repeat > 1 ? ` (${secs(timeoutMs)} for each of ${repeat} passes)` : ''}: it was stopped with SIGINT and ${st.killed ? `was still running after the ${secs(graceMs)} grace period, so it was killed and its teardown may not have finished (look for data it left open)` : 'ended within the grace period'}`,
    };
  }
  if (st.stopped) return { exit: st.exit, command: cmd, tests: [], timedOut: false, stopped: true, killed: st.killed, error: 'the run was stopped by a signal before it finished' };
  if (!report) return { exit: st.exit, command: cmd, tests: [], timedOut: false, error: `the run printed no report (exit ${st.exit}): ${String(stderr || stdout || '').trim().split('\n').slice(-3).join(' | ').slice(0, 400)}` };
  const tests = [];
  const walk = (suite) => {
    for (const sp of suite.specs || []) {
      const results = (sp.tests || []).flatMap((t) => (t.results || []).map((x) => ({ status: x.status, expected: t.expectedStatus, errors: [x.error, ...(x.errors || [])].filter(Boolean) })));
      const sentinel = (sp.tests || []).some((t) => t.expectedStatus === 'failed');
      const ran = results.filter((x) => x.status !== 'skipped');
      const bad = ran.filter((x) => (sentinel ? x.status === 'passed' : x.status !== 'passed'));
      const status = !ran.length ? 'skipped' : sentinel ? (bad.length ? 'passed' : 'failed') : bad.length ? 'failed' : 'passed';
      const errorLines = [...new Set(results.flatMap((x) => x.errors.map((e) => e.location && e.location.line).filter(Boolean)))];
      // where each failure is: the reported location (a file and a line) and the frames of its stack
      const errorsAt = results.flatMap((x) => x.errors.map((e) => ({ file: e.location && e.location.file ? String(e.location.file) : null, line: e.location ? e.location.line ?? null : null, frames: framesOf(e.stack) })));
      tests.push({ title: sp.title, file: sp.file, line: sp.line, status, sentinel, runs: ran.length, errorLines, errorsAt });
    }
    for (const s of suite.suites || []) walk(s);
  };
  for (const s of report.suites || []) walk(s);
  const fatal = (report.errors || []).map((e) => e.message).filter(Boolean);
  return { exit: st.exit, command: cmd, tests, timedOut: false, error: !tests.length && fatal.length ? fatal[0].split('\n')[0].slice(0, 400) : null };
}

/** The seeded results that fail the proof. */
export const SEED_FAILED = ['survives', 'red-elsewhere', 'no-result', 'timed-out'];

/** The `file:line` frames of a stack, in order. */
function framesOf(stack) {
  const out = [];
  for (const m of String(stack || '').matchAll(/^\s*at (?:.*? \()?(?:file:\/\/)?(.+?):(\d+):\d+\)?\s*$/gm)) out.push({ file: m[1], line: Number(m[2]) });
  return out;
}

/** Is `file` (absolute, or relative to the root or to the runner's test directory) the project file `rel`? */
function isFile(file, root, rel) {
  if (!file) return false;
  const f = file.split(path.sep).join('/');
  return path.resolve(root, file) === path.resolve(root, rel) || f === rel || f.endsWith(`/${rel}`) || rel.endsWith(`/${f}`);
}

/**
 * Did a seeded run fail at the seeded check? It did when a failure is located in the spec on the check's lines, or
 * when the location is elsewhere (a helper or a library the expectation goes through) and the failure's stack runs
 * through the spec on those lines. A line of another file is never the check's, whatever its number. A failure with
 * no location at all is taken as the check's (the runner had nothing better to say). Returns null when it did, else
 * the places it failed at, as `file:line`.
 */
export function failedElsewhere(res, { root, rel, from, to }) {
  const errs = res.errorsAt || (res.errorLines || []).map((line) => ({ file: rel, line, frames: [] }));
  const located = errs.filter((e) => e.line);
  if (!located.length) return null;
  const onCheck = (file, line) => isFile(file, root, rel) && line >= from && line <= to;
  if (located.some((e) => onCheck(e.file ?? rel, e.line) || e.frames.some((f) => onCheck(f.file, f.line)))) return null;
  return [...new Set(located.map((e) => `${e.file ? posixRel(root, e.file) : rel}:${e.line}`))];
}
const posixRel = (root, file) => { const r = path.relative(root, path.resolve(root, file)); return (r.startsWith('..') ? file : r).split(path.sep).join('/'); };

/** The standing of a test from its run: green, known-red, sentinel (expected to fail and failing) or skipped. */
export const standing = (t) => (!t ? 'not-run' : t.status === 'skipped' ? 'skipped' : t.sentinel ? (t.status === 'failed' ? 'sentinel' : 'sentinel-passed') : t.status === 'passed' ? 'green' : 'known-red');

const byTitle = (run, test) => run.tests.find((x) => x.title === test.title && x.line === test.line) || run.tests.find((x) => x.title === test.title);

/** The results of a run, per test of a record. */
export function standings(record, run) {
  return record.tests.map((t) => ({ key: t.key, title: t.title, standing: standing(byTitle(run, t)) }));
}

/**
 * Seeds one wrong expectation per check into `rel`, runs the owning test and restores the file.
 * `record` is the record of the file as it is on disk; `green` the keys of the tests that pass.
 */
export function biteCheck({ root, rel, record, green, runner = DEFAULT_RUNNER, backupDir, max = 0, timeoutMs = DEFAULT_RUN_TIMEOUT_MS, graceMs = DEFAULT_RUN_GRACE_MS }) {
  const abs = path.join(root, rel);
  const original = readFileSync(abs, 'utf8');
  mkdirSync(backupDir, { recursive: true });
  const backup = path.join(backupDir, `${rel.replace(/[\\/]/g, '__')}.before-seeding`);
  writeFileSync(backup, original);
  const restore = () => { try { writeFileSync(abs, original); } catch { /* the backup names the content */ } };
  const onSignal = () => { restore(); process.exit(130); };
  process.once('SIGINT', onSignal); process.once('SIGTERM', onSignal);
  const out = [];
  try {
    for (const t of record.tests) {
      const row = { key: t.key, title: t.title, checks: [], shown: false, reason: null };
      out.push(row);
      const checks = t.entries.filter((e) => e.type === 'check');
      if (!green.has(t.key)) { row.reason = 'the test does not pass, so a seeded failure would show nothing'; continue; }
      const seedable = checks.filter((c) => c.bite);
      for (const c of checks.filter((x) => !x.bite)) row.checks.push({ text: c.text, line: c.line, result: 'not-seeded', what: c.via.length ? `the check is in ${c.via.join(' → ')}` : c.guards.length ? `the check runs under ${c.guards.join(', ')}` : c.noSeed || 'the expectation is not a literal in the test body' });
      if (!seedable.length) { row.reason = checks.length ? 'no check of the test compares with a literal written in the test body' : 'the test has no check'; continue; }
      for (const c of max > 0 ? seedable.slice(-max) : seedable) {
        const seedOnce = () => {
          writeFileSync(abs, original.slice(0, c.bite.start) + c.bite.text + original.slice(c.bite.end));
          let run;
          try { run = runSpec({ root, runner, target: `${rel}:${t.line}`, timeoutMs, graceMs }); } finally { restore(); }
          if (run.timedOut) return { result: 'timed-out', detail: run.error };
          // stopped by a signal: running it again would send what it sends once more
          if (run.stopped) return { result: 'no-result', detail: run.error, final: true };
          const res = run.tests.find((x) => x.title === t.title && x.line === t.line) || run.tests.find((x) => x.title === t.title) || run.tests[0];
          if (!res) return { result: 'no-result', detail: run.error || 'the run reported no test' };
          if (res.status === 'passed') return { result: 'survives', detail: null };
          if (res.status === 'skipped') return { result: 'no-result', detail: 'the test was skipped' };
          const from = c.bite.line ?? c.line; const to = c.bite.endLine ?? c.endLine ?? from;
          const where = failedElsewhere(res, { root, rel, from, to });
          if (!where) return { result: 'bites', detail: null };
          return { result: 'red-elsewhere', detail: `the run failed at ${where.join(', ')}, not at the seeded check at ${rel}:${from}` };
        };
        let { result, detail, final } = seedOnce();
        // a run that failed before it reached the seeded check, or reported nothing, says nothing about the
        // check: it is run once more, and the second result stands (a check that survives is never run again; nor is
        // one whose run timed out, which would only take as long again and send what it sends once more)
        let retried = false;
        if (!final && (result === 'red-elsewhere' || result === 'no-result')) { retried = true; ({ result, detail } = seedOnce()); }
        // (after the retry) a presence check swapped for its opposite that passes too: the element came and went, which proves nothing
        if (result === 'survives' && c.bite.transient) { row.checks.push({ text: c.text, line: c.bite.line ?? c.line, result: 'not-seeded', what: TRANSIENT, transient: true, ...(retried ? { retried: true } : {}) }); continue; }
        row.checks.push({ text: c.text, line: c.bite.line ?? c.line, result, what: c.bite.what, ...(detail ? { detail } : {}), ...(retried ? { retried: true } : {}) });
      }
      row.shown = row.checks.some((c) => c.result === 'bites');
      if (!row.shown) row.reason = 'no seeded wrong expectation turned the test red';
    }
  } finally {
    restore();
    process.removeListener('SIGINT', onSignal); process.removeListener('SIGTERM', onSignal);
    if (readFileSync(abs, 'utf8') === original) rmSync(backup, { force: true });
  }
  const all = out.flatMap((r) => r.checks);
  return {
    tests: out,
    summary: { seeded: all.filter((c) => c.result !== 'not-seeded').length, bites: all.filter((c) => c.result === 'bites').length, survives: all.filter((c) => c.result === 'survives').length, elsewhere: all.filter((c) => c.result === 'red-elsewhere').length, noResult: all.filter((c) => c.result === 'no-result').length, timedOut: all.filter((c) => c.result === 'timed-out').length, notShown: out.filter((r) => !r.shown).map((r) => r.key) },
    ok: !all.some((c) => SEED_FAILED.includes(c.result)),
  };
}

/**
 * The presence checks whose seeded absence passed too (transient): the element showed and then went away, as a toast
 * that closes itself does, or the check read the page before the action took the element away. Only the test's
 * author can tell, so each one needs its own claim (`unseeded` with the test and the check's line, and a reason),
 * whatever else turned the test red; without one the proof fails.
 */
export function transientClaims(seeded, green, claims) {
  const out = { failures: [], notes: [], waived: [] };
  for (const t of seeded.tests) for (const c of t.checks.filter((x) => x.transient)) {
    if (!green.has(t.key)) continue;
    const waived = ((claims && claims.unseeded) || []).find((u) => u.test === t.key && Number(u.line) === c.line && String(u.reason || '').length >= 15);
    if (waived) {
      out.waived.push({ test: t.key, line: c.line, reason: waived.reason });
      out.notes.push(`the presence check at line ${c.line} of ${t.key} passed its seeded absence too: ${waived.reason} (the reviewer decides whether that holds)`);
    } else out.failures.push(`the presence check at line ${c.line} of ${t.key} passed its seeded absence too: the element showed and then went away, as a toast that closes itself does, or the check read the page before the action took it away. If it is a message the action brings up and that closes itself, find it by its text in the check itself ({ strategy: 'text', text }, or .byText(…) in the check's own chain with no later first/nth/random/byAttribute), so the seed waits for a text that never shows, or state in the claims (unseeded, with "test" and the "line" this proof names) why it goes away by itself; if the action takes it away, the check reads the page before the action and is to be rewritten`);
  }
  return out;
}

