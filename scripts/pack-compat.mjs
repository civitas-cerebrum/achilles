#!/usr/bin/env node
// pack-compat.mjs: the one file the published tarball still carries under bin/.
//
// The commands live in cli/ (a plugin with files in bin/ is refused by the plugin directory). A project that
// installed the pre-commit check with 0.2.1 or earlier has a committed hook that runs
// node_modules/@civitas-cerebrum/achilles/bin/spec-lint.mjs by that path, and a hook that does not find it
// lets every commit through. So the tarball, and only the tarball, holds a forwarder at that path:
//   node scripts/pack-compat.mjs write   before packing (prepack, and the publish workflow)
//   node scripts/pack-compat.mjs clean   after it (postpack)
//   node scripts/pack-compat.mjs check   exit 1 unless the forwarder is in place and current
// The repository itself keeps no bin/ folder (it is ignored), so `claude plugin validate` sees none.
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FORWARDER = path.join(ROOT, 'bin', 'spec-lint.mjs');
export const FORWARDER_TEXT = `#!/usr/bin/env node
// Kept for pre-commit hooks installed by 0.2.1 and earlier, which run this file by its path. The lint is
// cli/spec-lint.mjs; \`npx --no-install achilles-spec-lint --install-hook\` rewrites an old hook to call it directly.
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const lint = fileURLToPath(new URL('../cli/spec-lint.mjs', import.meta.url));
const r = spawnSync(process.execPath, [lint, ...process.argv.slice(2)], { stdio: 'inherit' });
if (r.error) { console.error(\`achilles-spec-lint: \${r.error.message}\`); process.exit(2); }
process.exit(r.status ?? 2);
`;

export function write() {
  mkdirSync(path.dirname(FORWARDER), { recursive: true });
  writeFileSync(FORWARDER, FORWARDER_TEXT, { mode: 0o755 });
}
export function clean() {
  rmSync(path.join(ROOT, 'bin'), { recursive: true, force: true });
}
export const current = () => existsSync(FORWARDER) && readFileSync(FORWARDER, 'utf8') === FORWARDER_TEXT;

// compared by real path: reached through a symbolic link this is still the script being run, and a silent
// no-op here would publish a tarball without the forwarder
const real = (p) => { try { return realpathSync(p); } catch { return path.resolve(p); } };
const isMain = !!process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url));
if (isMain) {
  const mode = process.argv[2];
  if (mode === 'write') write();
  else if (mode === 'clean') clean();
  else if (mode === 'check') { if (!current()) { console.error('pack-compat: bin/spec-lint.mjs is missing or stale: run `node scripts/pack-compat.mjs write` before packing'); process.exit(1); } }
  else { console.error('usage: node scripts/pack-compat.mjs write|clean|check'); process.exit(2); }
}
