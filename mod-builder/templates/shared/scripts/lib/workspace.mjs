import { readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
// The test project checkout: a Playwright project (a playwright.config.* next to a package.json that depends on
// @playwright/test or @civitas-cerebrum/achilles) in a child directory, two levels at most, of the given roots.
// A folder named `prefer` (the team's usual name for it) comes first, then projects that depend on Achilles, then
// the shortest path.
export function findWorkspaces(roots, prefer = null) {
  const kind = (dir) => {
    try {
      const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if (!readdirSync(dir).some((f) => /^playwright\.config\./.test(f))) return 0;
      return deps['@civitas-cerebrum/achilles'] ? 2 : deps['@playwright/test'] ? 1 : 0;
    } catch { return 0; }
  };
  const found = new Map();
  const walk = (dir, depth) => {
    const k = kind(dir);
    if (k) found.set(dir, k);
    if (depth === 0) return;
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') walk(join(dir, e.name), depth - 1);
  };
  for (const r of new Set(roots.map((x) => resolve(x)))) walk(r, 2);
  const named = (d) => Number(Boolean(prefer) && basename(d) === prefer);
  return [...found.keys()].sort((a, b) => named(b) - named(a) || found.get(b) - found.get(a) || a.length - b.length);
}
