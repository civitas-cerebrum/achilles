// achilles-mutate sets E2E_MUTATION_RUN=1 on every child run that injects a payload, and leaves it
// unset on the noop control. A fake `npx` on PATH stands in for Playwright: it records the mutation
// variables it was started with and fails one test whenever a payload is present, so each real
// mutation is CAUGHT and no browser is launched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const MUTATE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../cli/mutate.mjs');

const FAKE_NPX = `#!/usr/bin/env node
const fs = require('node:fs');
const e = process.env;
fs.appendFileSync(e.FAKE_NPX_LOG, JSON.stringify({
  css: e.E2E_MUTATION_CSS ?? null, init: e.E2E_MUTATION_INIT ?? null, run: e.E2E_MUTATION_RUN ?? null,
}) + '\\n');
const injected = Boolean(e.E2E_MUTATION_CSS || e.E2E_MUTATION_INIT);
process.stdout.write(JSON.stringify({ suites: [{ specs: [{ title: 'TC_001 owner', ok: !injected }] }] }));
`;

const CONFIG = `export const specs = ['tests/example.spec.ts']
export const mutations = [
  { id: 'noop', what: 'control' },
  { id: 'css-only', css: 'body{display:none}', expectedCatchers: ['TC_001'] },
  { id: 'init-only', init: 'window.x = 1', expectedCatchers: ['TC_001'] },
]
`;

test('payload runs carry E2E_MUTATION_RUN=1; the noop control runs without it', { skip: process.platform === 'win32' && 'the fake npx is a POSIX script' }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'achilles-mutate-env-'));
  try {
    const binDir = path.join(root, 'fake-bin');
    fs.mkdirSync(binDir);
    fs.writeFileSync(path.join(binDir, 'npx'), FAKE_NPX, { mode: 0o755 });
    fs.mkdirSync(path.join(root, '.achilles'));
    fs.writeFileSync(path.join(root, '.achilles', 'mutations.mjs'), CONFIG);
    const log = path.join(root, 'npx-calls.jsonl');

    const r = spawnSync(process.execPath, [MUTATE], {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${binDir}${path.delimiter}${process.env.PATH}`,
        PLAYWRIGHT_TEST_BASE_URL: 'http://127.0.0.1:1',
        FAKE_NPX_LOG: log,
        // Inherited from the shell: must not reach the noop control.
        E2E_MUTATION_RUN: '1',
      },
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);

    const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(calls, [
      { css: '', init: '', run: null },
      { css: 'body{display:none}', init: '', run: '1' },
      { css: '', init: 'window.x = 1', run: '1' },
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
