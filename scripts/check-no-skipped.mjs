#!/usr/bin/env node
// Fails when a `node --test` run skipped a test, or when its output has no summary to read. For the CI job that has every
// tool the tests need (ffmpeg, Chromium): there a skip means a tool is missing, and the tests it guards did not run.
//   node scripts/check-no-skipped.mjs <the run's output, spec reporter>
import { readFileSync } from 'node:fs';

const file = process.argv[2];
if (!file) { console.error('usage: check-no-skipped.mjs <output of node --test>'); process.exit(2); }
const lines = readFileSync(file, 'utf8').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').split('\n');
const count = (name) => { const l = lines.filter((x) => new RegExp(`^ℹ ${name} \\d+$`).test(x.trim())).at(-1); return l ? Number(l.trim().split(' ').at(-1)) : null; };
const [tests, skipped] = [count('tests'), count('skipped')];
if (!tests || skipped === null) { console.error(`${file}: no test summary found (tests, skipped): the run did not finish, or its reporter is not spec`); process.exit(1); }
if (skipped > 0) {
  console.error(`${skipped} of ${tests} tests were skipped; this job runs every one of them:`);
  for (const l of new Set(lines.filter((x) => /^\s*﹣/.test(x)).map((x) => x.trim()))) console.error(`  ${l}`);
  process.exit(1);
}
console.log(`${tests} tests, none skipped`);
