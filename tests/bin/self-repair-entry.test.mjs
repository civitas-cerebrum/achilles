// achilles-self-repair starts its pipeline only when run as the command, not when imported. npx runs a bin
// through a symlink in node_modules/.bin, so the entry check must compare real paths: compared as given, the
// symlinked command did nothing and exited 0.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = fileURLToPath(new URL('../../cli/self-repair.mjs', import.meta.url));

test('run through a symlink (as npx runs node_modules/.bin), --help prints the usage', () => {
  const d = mkdtempSync(join(tmpdir(), 'sr-link-'));
  const link = join(d, 'achilles-self-repair');
  try {
    symlinkSync(CLI, link);
    const r = spawnSync(process.execPath, [link, '--help'], { encoding: 'utf8', timeout: 30000 });
    assert.equal(r.status, 0);
    assert.match(r.stdout + r.stderr, /--baseline-runs/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('run directly, --help prints the usage', () => {
  const r = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0);
  assert.match(r.stdout + r.stderr, /--baseline-runs/);
});

test('imported, the module starts nothing', () => {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(CLI)}); console.log('imported')`], { encoding: 'utf8', timeout: 30000 });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim(), 'imported');
});
