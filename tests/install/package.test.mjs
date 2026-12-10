// The plugin's own package.json, as Claude Code reads it when it installs the plugin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

// Claude Code installs none of a plugin's packages when its package.json sets overrides, so the plugin's CLIs and
// gates (validate, spec-lint, the commit gate's lint) would fail with ERR_MODULE_NOT_FOUND. Fix an advisory by
// bumping the dependency that pins it instead (.github/workflows/audit.yml).
test('package.json sets no overrides', () => {
  assert.equal(pkg.overrides, undefined);
});
