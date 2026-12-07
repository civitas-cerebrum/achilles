#!/usr/bin/env node
// The CHANGELOG.md section of one version, as the body of its GitHub release.
//   node scripts/release-notes.mjs <version>          prints the section; exits 1 when there is none or it is empty
// The publish workflow runs it before publishing, so a tag without a changelog section never reaches npm.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function notes(changelog, version) {
  const lines = changelog.split('\n');
  const start = lines.findIndex((l) => l.startsWith('## ') && l.slice(3).trim().split(/\s/)[0] === version);
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith('## '));
  return (end === -1 ? rest : rest.slice(0, end)).join('\n').trim() || null;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const version = process.argv[2];
  const root = join(dirname(fileURLToPath(import.meta.url)), '..');
  const body = version ? notes(readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), version) : null;
  if (!body) { console.error(`release-notes: CHANGELOG.md has no "## ${version ?? '<version>'} — <date>" section with entries. Move the entries out of Unreleased under that heading first.`); process.exit(1); }
  console.log(body);
}
