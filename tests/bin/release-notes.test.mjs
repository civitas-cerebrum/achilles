import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { notes } from '../../scripts/release-notes.mjs';

const log = '# Changelog\n\n## Unreleased\n\n## 1.2.0 — 2026-01-02\n\n### Added\n\n- One.\n- Two.\n\n## 1.1.0 — 2026-01-01\n\n- Old.\n\n## 1.0.0 — empty\n\n## 0.9.0\n- First.\n';

test('release notes are the changelog section of that version, and only that one', () => {
  assert.equal(notes(log, '1.2.0'), '### Added\n\n- One.\n- Two.');
  assert.equal(notes(log, '1.1.0'), '- Old.');
  assert.equal(notes(log, '0.9.0'), '- First.');
});

test('a version without a section, or with an empty one, has no notes', () => {
  assert.equal(notes(log, '1.3.0'), null);
  assert.equal(notes(log, '1.0.0'), null);
  assert.equal(notes(log, '1.2'), null);
  assert.equal(notes(log, 'Unreleased'), null);
});

test('the version in package.json, when it has been released, matches the plugin manifest and has notes', () => {
  const root = new URL('../../', import.meta.url);
  const version = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')).version;
  assert.equal(JSON.parse(readFileSync(new URL('.claude-plugin/plugin.json', root), 'utf8')).version, version, 'package.json and .claude-plugin/plugin.json carry the same version');
  assert.ok(notes(readFileSync(new URL('CHANGELOG.md', root), 'utf8'), version), `CHANGELOG.md has a section for ${version}`);
});
