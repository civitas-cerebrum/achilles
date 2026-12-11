// The commands that read Playwright's json report keep working when the shell exports the report redirect
// variables (PLAYWRIGHT_JSON_OUTPUT_FILE wins over PLAYWRIGHT_JSON_OUTPUT_NAME and over --reporter=json's stdout):
// achilles-mutate reads stdout, so its runs carry none of them; achilles-self-repair reads its own file, so its runs
// name that file both ways. A fake `npx` on PATH stands in for Playwright and writes its report where Playwright would.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../cli');

// writes the report as Playwright does: to the file the variables name, else to stdout
const FAKE_NPX = `#!/usr/bin/env node
const fs = require('node:fs');
const e = process.env;
fs.appendFileSync(e.FAKE_NPX_LOG, JSON.stringify({ file: e.PLAYWRIGHT_JSON_OUTPUT_FILE ?? null, name: e.PLAYWRIGHT_JSON_OUTPUT_NAME ?? null, dir: e.PLAYWRIGHT_JSON_OUTPUT_DIR ?? null }) + '\\n');
const injected = Boolean(e.E2E_MUTATION_CSS || e.E2E_MUTATION_INIT);
const report = JSON.stringify({ suites: [{ title: 'a.spec.ts', specs: [{ title: 'TC_001 owner', file: 'a.spec.ts', line: 1, ok: !injected, tests: [{ expectedStatus: 'passed', results: [{ status: injected ? 'failed' : 'passed' }] }] }] }], errors: [] });
const to = e.PLAYWRIGHT_JSON_OUTPUT_FILE || e.PLAYWRIGHT_JSON_OUTPUT_NAME;
if (to) fs.writeFileSync(to, report); else process.stdout.write(report);
`;

const skip = process.platform === 'win32' && 'the fake npx is a POSIX script';

function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'achilles-redirect-'));
  const bin = path.join(root, 'fake-bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'npx'), FAKE_NPX, { mode: 0o755 });
  const outside = path.join(root, 'elsewhere');
  fs.mkdirSync(outside);
  const env = {
    ...process.env,
    PATH: `${bin}${path.delimiter}${process.env.PATH}`,
    FAKE_NPX_LOG: path.join(root, 'npx-calls.jsonl'),
    // what a team exports so no report lands in the checkout
    PLAYWRIGHT_JSON_OUTPUT_FILE: path.join(outside, 'results.json'),
    PLAYWRIGHT_JSON_OUTPUT_NAME: path.join(outside, 'results.json'),
    PLAYWRIGHT_JSON_OUTPUT_DIR: outside,
    PLAYWRIGHT_HTML_REPORT: path.join(outside, 'html'),
  };
  const calls = () => fs.readFileSync(env.FAKE_NPX_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return { root, env, calls, outside };
}

test('achilles-mutate reads its report from stdout whatever json redirect the shell exports', { skip }, () => {
  const p = project();
  try {
    fs.mkdirSync(path.join(p.root, '.achilles'));
    fs.writeFileSync(path.join(p.root, '.achilles', 'mutations.mjs'), "export const specs = ['a.spec.ts']\nexport const mutations = [\n  { id: 'noop', what: 'control' },\n  { id: 'hide', css: 'body{display:none}', expectedCatchers: ['TC_001'] },\n]\n");
    const r = spawnSync(process.execPath, [path.join(CLI, 'mutate.mjs')], { cwd: p.root, encoding: 'utf8', env: { ...p.env, PLAYWRIGHT_TEST_BASE_URL: 'http://127.0.0.1:1' } });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    for (const c of p.calls()) assert.deepEqual(c, { file: null, name: null, dir: null });
    assert.equal(fs.existsSync(path.join(p.outside, 'results.json')), false, 'no report went to the exported file');
    assert.match(r.stdout + r.stderr, /hide/);
  } finally { fs.rmSync(p.root, { recursive: true, force: true }); }
});

test('achilles-self-repair names its own report file both ways, so an exported PLAYWRIGHT_JSON_OUTPUT_FILE cannot take it', { skip }, () => {
  const p = project();
  try {
    const r = spawnSync(process.execPath, [path.join(CLI, 'self-repair.mjs'), '--baseline-runs', '1'], { cwd: p.root, encoding: 'utf8', env: p.env, timeout: 60000 });
    const calls = p.calls();
    assert.ok(calls.length > 0, r.stdout + r.stderr);
    for (const c of calls) {
      assert.equal(c.file, c.name, 'the file and the name are the same path');
      assert.ok(!c.file.startsWith(p.outside), `the report goes to the driver's own file, not ${c.file}`);
    }
    assert.doesNotMatch(r.stdout + r.stderr, /produced no JSON report/);
    assert.equal(fs.existsSync(path.join(p.outside, 'results.json')), false);
  } finally { fs.rmSync(p.root, { recursive: true, force: true }); }
});
