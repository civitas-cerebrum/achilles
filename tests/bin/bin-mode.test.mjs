import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url).pathname;
const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

// A bin target committed as 100644 installs without the execute bit: a direct link to it fails with
// "Permission denied" (cli/watch-video.mjs, 2026-12-18). npm sets the bit on install, a checkout does not.
test('every package.json bin target is committed executable (100755) and starts with a node shebang', () => {
  for (const [name, file] of Object.entries(pkg.bin)) {
    const entry = spawnSync('git', ['ls-files', '-s', '--', file], { cwd: root, encoding: 'utf8' }).stdout.trim();
    assert.ok(entry, `${name}: ${file} is tracked`);
    assert.equal(entry.split(' ')[0], '100755', `${name}: ${file} is committed executable (git update-index --chmod=+x ${file})`);
    assert.match(readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8'), /^#!\/usr\/bin\/env node\n/, `${name}: ${file} has a node shebang`);
  }
});
