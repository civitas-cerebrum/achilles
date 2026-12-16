#!/usr/bin/env node
// A stand-in for `npx playwright test` that can run too long, for the run-timeout tests: no browser.
//   <runner> <spec>[:<line>] --reporter=json
// Every test of the spec passes, unless the run hangs. A hanging run leaves its teardown to a process of its own
// (a grandchild of the shell, as Playwright's workers are): on SIGINT it takes a moment, then writes "teardown" to
// FAKE_MARK. The runner itself ends at once on SIGINT, so only a signal to the whole process group reaches the
// teardown, and only waiting for the whole group sees it finish.
// FAKE_HANG          full | single | all: hang on whole-spec runs, on single-test runs (`<spec>:<line>`), or on both
// FAKE_MARK          the file the teardown writes to (its pid is written to <FAKE_MARK>.pid)
// FAKE_STUBBORN      1: the teardown process ignores SIGINT (only SIGKILL ends it)
// FAKE_REPORT_ON_STOP 1: on SIGINT the runner writes a report of a failed test first (as Playwright writes one of
//                    an interrupted run)
// FAKE_RUNS          a file each run appends its target to
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const target = process.argv.slice(2).find((a) => !a.startsWith('-'));
const [file, lineArg] = target.split(/:(?=\d+$)/);
if (process.env.FAKE_RUNS) appendFileSync(process.env.FAKE_RUNS, `${target}\n`);
const lines = readFileSync(file, 'utf8').split('\n');
const tests = [];
lines.forEach((l, i) => { const m = /^\s*test\(\s*(['"`])(.*?)\1/.exec(l); if (m) tests.push({ title: m[2], line: i + 1 }); });
const report = (status) => ({ suites: [{ title: file, specs: tests.filter((t) => !lineArg || Number(lineArg) === t.line).map((t) => ({ title: t.title, file, line: t.line, tests: [{ expectedStatus: 'passed', results: [{ status, ...(status === 'failed' ? { error: { message: 'interrupted' }, errors: [{ message: 'interrupted' }] } : {}) }] }] })), suites: [] }], errors: [] });

const hang = process.env.FAKE_HANG || '';
if (hang === 'all' || (hang === 'full' && !lineArg) || (hang === 'single' && lineArg)) {
  const mark = process.env.FAKE_MARK;
  const teardown = `
    const fs = require('node:fs');
    process.on('SIGINT', () => { if (${process.env.FAKE_STUBBORN === '1'}) return; setTimeout(() => { fs.appendFileSync(${JSON.stringify(mark)}, 'teardown\\n'); process.exit(0); }, 400); });
    fs.writeFileSync(${JSON.stringify(`${mark}.pid`)}, String(process.pid));
    setInterval(() => {}, 1000);`;
  // the handlers are in place before the teardown process starts, and that one's before it writes its pid
  process.on('SIGINT', () => {
    if (process.env.FAKE_REPORT_ON_STOP === '1') writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME, JSON.stringify(report('failed')));
    process.exit(130);
  });
  spawn(process.execPath, ['-e', teardown], { stdio: 'ignore' });
  setInterval(() => {}, 1000);
} else {
  writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME, JSON.stringify(report('passed')));
}
