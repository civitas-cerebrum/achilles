#!/usr/bin/env node
// A stand-in for `npx playwright test` in the replay: no browser, no application. It answers the two
// questions the proof asks of a run, from the file alone, and writes a report in the JSON reporter's shape.
//   <runner> <spec>                 every test of the spec passes (the content is remembered as the reference)
//   <runner> <spec>:<line>          the test at that line fails at the first line that differs from the reference
// FAKE_RUNNER_DIR      where the references are kept (required)
// FAKE_RUNNER_RED      comma-separated title fragments of tests that fail in every run
// FAKE_RUNNER_VACUOUS  a fragment: a changed line containing it does not fail (a check that cannot fail)
// FAKE_RUNNER_STUMBLE  once | always: the first (or every) single-test run fails on the line after the title,
//                      before any check (an application that was slow to answer); any other value is a fragment:
//                      the first single-test run with a changed line containing it stumbles
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const target = process.argv.slice(2).find((a) => !a.startsWith('-'));
const [file, lineArg] = target.split(/:(?=\d+$)/);
const dir = process.env.FAKE_RUNNER_DIR;
const red = (process.env.FAKE_RUNNER_RED || '').split(',').filter(Boolean);
const vacuous = process.env.FAKE_RUNNER_VACUOUS || null;
const lines = readFileSync(file, 'utf8').split('\n');
const ref = path.join(dir, `${file.replace(/[\\/]/g, '__')}.ref`);
mkdirSync(dir, { recursive: true });
if (!lineArg) writeFileSync(ref, lines.join('\n'));
const reference = existsSync(ref) ? readFileSync(ref, 'utf8').split('\n') : lines;

const tests = [];
lines.forEach((l, i) => {
  const m = /^\s*test(\.(skip|fixme|fail|only))?\(\s*(['"`])(.*?)\3/.exec(l);
  if (m) tests.push({ title: m[4], line: i + 1, mod: m[2] || null });
});
tests.forEach((t, i) => { t.end = i + 1 < tests.length ? tests[i + 1].line - 1 : lines.length; });

const stumbled = path.join(dir, 'stumbled');
const how = process.env.FAKE_RUNNER_STUMBLE || '';
const aimed = how && !['once', 'always'].includes(how) ? lines.some((l, i) => l !== reference[i] && l.includes(how)) : how === 'once';
const stumble = lineArg && (how === 'always' || (aimed && !existsSync(stumbled)));
if (stumble) writeFileSync(stumbled, '');

const specs = [];
for (const t of tests) {
  if (lineArg && Number(lineArg) !== t.line) continue;
  let status = 'passed'; let location;
  if (t.mod === 'skip' || t.mod === 'fixme') status = 'skipped';
  else if (red.some((r) => t.title.includes(r))) { status = 'failed'; location = { file, line: t.line + 1, column: 1 }; }
  else if (stumble) { status = 'failed'; location = { file, line: t.line + 1, column: 1 }; }
  else if (lineArg) {
    for (let n = t.line; n <= t.end; n++) {
      if (lines[n - 1] !== reference[n - 1] && !(vacuous && lines[n - 1].includes(vacuous))) { status = 'failed'; location = { file, line: n, column: 1 }; break; }
    }
  }
  specs.push({ title: t.title, file, line: t.line, tests: [{ expectedStatus: t.mod === 'fail' ? 'failed' : status === 'skipped' ? 'skipped' : 'passed', results: [{ status, ...(location ? { error: { message: 'seeded', location }, errors: [{ message: 'seeded', location }] } : {}) }] }] });
}
writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME, JSON.stringify({ suites: [{ title: file, specs, suites: [] }], errors: [] }));
process.exit(specs.some((s) => s.tests[0].results[0].status === 'failed') ? 1 : 0);
