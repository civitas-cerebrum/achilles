// The live half of the proof: run a spec and read each test's result, and the "does it still fail when it
// should" check. The second seeds one wrong expectation at a time into the spec (the literal a check compares
// with, changed in place), runs that one test, requires it to go red at that check, and restores the file.
// A check that stays green with a wrong expectation cannot fail and is reported.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_RUNNER = 'npx playwright test';
export const DEFAULT_RUN_TIMEOUT_MS = 540000;

const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/**
 * Runs `<runner> <target> --reporter=json` in `root` and returns `{ exit, tests[], error }`; each test is
 * `{ title, file, line, status: passed | failed | skipped, sentinel, errorLines[] }`.
 */
export function runSpec({ root, runner = DEFAULT_RUNNER, target, repeat = 1, timeoutMs = DEFAULT_RUN_TIMEOUT_MS }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'achilles-refactor-run-'));
  const out = path.join(dir, 'report.json');
  const cmd = `${runner} ${shq(target)} --reporter=json${repeat > 1 ? ` --repeat-each=${repeat}` : ''}`;
  const r = spawnSync(cmd, { cwd: root, shell: true, encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 * 1024, env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: out, PLAYWRIGHT_JSON_OUTPUT_FILE: out, FORCE_COLOR: '0' } });
  let report = null;
  try { report = JSON.parse(existsSync(out) ? readFileSync(out, 'utf8') : r.stdout); } catch { /* reported below */ }
  rmSync(dir, { recursive: true, force: true });
  if (!report) return { exit: r.status, command: cmd, tests: [], error: r.error && r.error.code === 'ETIMEDOUT' ? `the run did not finish in ${Math.round(timeoutMs / 1000)} s` : `the run printed no report (exit ${r.status}): ${String(r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' | ').slice(0, 400)}` };
  const tests = [];
  const walk = (suite) => {
    for (const sp of suite.specs || []) {
      const results = (sp.tests || []).flatMap((t) => (t.results || []).map((x) => ({ status: x.status, expected: t.expectedStatus, errors: [x.error, ...(x.errors || [])].filter(Boolean) })));
      const sentinel = (sp.tests || []).some((t) => t.expectedStatus === 'failed');
      const ran = results.filter((x) => x.status !== 'skipped');
      const bad = ran.filter((x) => (sentinel ? x.status === 'passed' : x.status !== 'passed'));
      const status = !ran.length ? 'skipped' : sentinel ? (bad.length ? 'passed' : 'failed') : bad.length ? 'failed' : 'passed';
      const errorLines = [...new Set(results.flatMap((x) => x.errors.map((e) => e.location && e.location.line).filter(Boolean)))];
      tests.push({ title: sp.title, file: sp.file, line: sp.line, status, sentinel, runs: ran.length, errorLines });
    }
    for (const s of suite.suites || []) walk(s);
  };
  for (const s of report.suites || []) walk(s);
  const fatal = (report.errors || []).map((e) => e.message).filter(Boolean);
  return { exit: r.status, command: cmd, tests, error: !tests.length && fatal.length ? fatal[0].split('\n')[0].slice(0, 400) : null };
}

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
export function biteCheck({ root, rel, record, green, runner = DEFAULT_RUNNER, backupDir, max = 0, timeoutMs = DEFAULT_RUN_TIMEOUT_MS }) {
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
      for (const c of checks.filter((x) => !x.bite)) row.checks.push({ text: c.text, line: c.line, result: 'not-seeded', what: c.via.length ? `the check is in ${c.via.join(' → ')}` : c.guards.length ? `the check runs under ${c.guards.join(', ')}` : 'the expectation is not a literal in the test body' });
      if (!seedable.length) { row.reason = checks.length ? 'no check of the test compares with a literal written in the test body' : 'the test has no check'; continue; }
      for (const c of max > 0 ? seedable.slice(-max) : seedable) {
        const seedOnce = () => {
          writeFileSync(abs, original.slice(0, c.bite.start) + c.bite.text + original.slice(c.bite.end));
          let run;
          try { run = runSpec({ root, runner, target: `${rel}:${t.line}`, timeoutMs }); } finally { restore(); }
          const res = run.tests.find((x) => x.title === t.title && x.line === t.line) || run.tests.find((x) => x.title === t.title) || run.tests[0];
          if (!res) return { result: 'no-result', detail: run.error || 'the run reported no test' };
          if (res.status === 'passed') return { result: 'survives', detail: null };
          if (res.status === 'skipped') return { result: 'no-result', detail: 'the test was skipped' };
          if (!res.errorLines.length || res.errorLines.some((l) => l >= c.line && l <= (c.endLine || c.line))) return { result: 'bites', detail: null };
          return { result: 'red-elsewhere', detail: `the run failed at line ${res.errorLines.join(', ')}, not at the seeded check on line ${c.line}` };
        };
        let { result, detail } = seedOnce();
        // a run that failed before it reached the seeded check, or reported nothing, says nothing about the
        // check: it is run once more, and the second result stands (a check that survives is never run again)
        let retried = false;
        if (result === 'red-elsewhere' || result === 'no-result') { retried = true; ({ result, detail } = seedOnce()); }
        row.checks.push({ text: c.text, line: c.line, result, what: c.bite.what, ...(detail ? { detail } : {}), ...(retried ? { retried: true } : {}) });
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
    summary: { seeded: all.filter((c) => c.result !== 'not-seeded').length, bites: all.filter((c) => c.result === 'bites').length, survives: all.filter((c) => c.result === 'survives').length, elsewhere: all.filter((c) => c.result === 'red-elsewhere').length, noResult: all.filter((c) => c.result === 'no-result').length, notShown: out.filter((r) => !r.shown).map((r) => r.key) },
    ok: !all.some((c) => c.result === 'survives' || c.result === 'red-elsewhere' || c.result === 'no-result'),
  };
}
