// The Steps surface the project's tests run against (TB-A10, TB-A2, TB-A13, TB-A14).
//
// Resolution chain, first hit wins:
//   1. worktree  <root>/node_modules/@civitas-cerebrum/element-interactions (the installed type definitions)
//   2. workspace the same under a directory above the project, up to the work tree's top level and never
//                above it (a package of an npm, yarn or pnpm workspace whose install is hoisted to the root);
//                skipped when the project's own package.json declares a range that install does not satisfy
//   3. checkout  the main checkout's node_modules (the parent of `git rev-parse --git-common-dir`), for a
//                linked worktree that has no node_modules of its own, with the same walk up
//   4. snapshot  cli/lib/spec-lint/surfaces/<version>.json shipped with this package, for the version the
//                project pins: its own package-lock.json, else its own package.json range (a workspace lock
//                file above it narrows that range to the installed release; the highest shipped match
//                otherwise); a project that declares nothing takes the lock file, else the declaring
//                package.json, of the nearest workspace directory above it
// When none resolves the lint cannot run, and says what it tried.
import { gitSync } from './git.mjs';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDts } from './ast.mjs';
import * as semver from './semver.mjs';
import { globToRegExp } from './config-scope.mjs';

export const PACKAGE = '@civitas-cerebrum/element-interactions';
const REPO_PACKAGE = '@civitas-cerebrum/element-repository';
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SURFACES_DIR = path.join(HERE, 'surfaces');

export class SurfaceError extends Error {}

/** Members of one declared class: public instance methods and properties, private/protected names. */
export function classMembers(ast, className) {
  const out = { found: false, methods: [], properties: [], privates: [], superClass: null, params: {} };
  const paramName = (q) => (q.type === 'TSParameterProperty' ? paramName(q.parameter) : q.type === 'AssignmentPattern' ? paramName(q.left) : q.type === 'RestElement' ? paramName(q.argument) : q.type === 'Identifier' ? q.name : '');
  const visit = (body) => {
    for (const st of body) {
      const d = st.type === 'ExportNamedDeclaration' || st.type === 'ExportDefaultDeclaration' ? st.declaration : st;
      if (!d || d.type !== 'ClassDeclaration' || !d.id || d.id.name !== className) continue;
      out.found = true;
      if (d.superClass && d.superClass.type === 'Identifier') out.superClass = d.superClass.name;
      for (const m of d.body.body) {
        const key = m.key && (m.key.type === 'Identifier' ? m.key.name : m.key.type === 'StringLiteral' ? m.key.value : null);
        if (!key || key === 'constructor' || m.static) continue;
        if (m.accessibility === 'private' || m.accessibility === 'protected' || m.type === 'ClassPrivateProperty' || m.type === 'ClassPrivateMethod') { out.privates.push(key); continue; }
        const isMethod = m.type === 'TSDeclareMethod' || m.type === 'ClassMethod';
        if (isMethod && (m.kind === 'get' || m.kind === 'set')) out.properties.push(key);
        else if (isMethod) {
          out.methods.push(key);
          const names = (m.params || []).map(paramName);
          const prev = out.params[key];
          if (!prev || names.length > prev.length) out.params[key] = names;
        }
        else out.properties.push(key);
      }
    }
  };
  visit(ast.program.body);
  for (const k of ['methods', 'properties', 'privates']) out[k] = [...new Set(out[k])].sort();
  return out;
}

/** The import specifier a declaration file uses for `name` (`import { Base } from './Base'`), or null. */
function importOf(ast, name) {
  for (const st of ast.program.body) {
    if (st.type !== 'ImportDeclaration') continue;
    for (const s of st.specifiers) if (s.local.name === name) return st.source.value;
  }
  return null;
}

/** Reads one class from a declaration file, following `extends` through relative imports. */
function readClass(parser, file, className, depth = 0) {
  if (!existsSync(file) || depth > 4) return null;
  const ast = parseDts(parser, readFileSync(file, 'utf8'));
  const own = classMembers(ast, className);
  if (!own.found) return null;
  if (own.superClass) {
    const spec = importOf(ast, own.superClass);
    const base = spec && spec.startsWith('.') ? path.resolve(path.dirname(file), `${spec}.d.ts`) : file;
    const sup = readClass(parser, base, own.superClass, depth + 1);
    if (sup) {
      for (const k of ['methods', 'properties', 'privates']) own[k] = [...new Set([...own[k], ...sup[k]])].sort();
      own.params = { ...sup.params, ...own.params };
    }
  }
  return own;
}

/** The Steps surface of an unpacked element-interactions package directory. */
export function readPackageSurface(parser, pkgDir) {
  const pkg = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  const stepsFile = path.join(pkgDir, 'dist', 'steps', 'CommonSteps.d.ts');
  const steps = readClass(parser, stepsFile, 'Steps');
  if (!steps) return null;
  const facade = readClass(parser, path.join(pkgDir, 'dist', 'interactions', 'facade', 'ElementInteractions.d.ts'), 'ElementInteractions');
  return {
    package: PACKAGE,
    version: pkg.version,
    methods: steps.methods,
    properties: steps.properties,
    params: Object.fromEntries(Object.entries(steps.params).sort(([a], [b]) => (a < b ? -1 : 1))),
    privates: { steps: steps.privates, interactions: facade ? facade.privates : [] },
  };
}

/** Private names of ElementRepository and WebElement in an unpacked element-repository package directory. */
export function repositoryPrivatesAt(parser, dir) {
  const repo = readClass(parser, path.join(dir, 'dist', 'repo', 'ElementRepository.d.ts'), 'ElementRepository');
  const el = readClass(parser, path.join(dir, 'dist', 'types', 'WebElement.d.ts'), 'WebElement');
  return { repo: repo ? repo.privates : [], element: el ? el.privates : [] };
}

/** Private names of the repository classes, read from an installed element-repository next to the framework. */
function repositoryPrivates(parser, pkgDir) {
  const candidates = [path.join(pkgDir, 'node_modules', ...REPO_PACKAGE.split('/')), path.join(pkgDir, '..', '..', ...REPO_PACKAGE.split('/'))];
  const dir = candidates.find((d) => existsSync(path.join(d, 'package.json')));
  if (!dir) return { repo: [], element: [] };
  return repositoryPrivatesAt(parser, dir);
}

/** Every shipped snapshot version, ascending. */
export function shippedVersions(dir = SURFACES_DIR) {
  if (!existsSync(dir)) return [];
  return semver.sort(readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).filter(semver.valid));
}

export function readSnapshot(version, dir = SURFACES_DIR) {
  return JSON.parse(readFileSync(path.join(dir, `${version}.json`), 'utf8'));
}

/** How the pin readers reach files: the disk by default, or a git revision (`gitReader`). */
const DISK = { read: (abs) => { try { return existsSync(abs) && statSync(abs).isFile() ? readFileSync(abs, 'utf8') : null; } catch { return null; } } };

/** A reader of the files of revision `rev` (paths inside the work tree `top`; '' reads the index). */
export function gitReader(root, rev, top) {
  const cache = new Map();
  return {
    read: (abs) => {
      const rel = path.relative(top, abs).split(path.sep).join('/');
      if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
      if (!cache.has(rel)) {
        let t = null;
        try { t = gitSync(root, ['show', `${rev}:${rel}`], { stderr: 'ignore' }); } catch { /* not there */ }
        cache.set(rel, t);
      }
      return cache.get(rel);
    },
    // the tracked files of the revision (paths from the top level), and one file's object id
    files: () => { try { return gitSync(root, ['ls-tree', '-r', '--name-only', '--full-tree', rev]).split('\n').filter(Boolean); } catch { return []; } },
    blob: (abs) => { const rel = path.relative(top, abs).split(path.sep).join('/'); try { return gitSync(root, ['rev-parse', '-q', '--verify', `${rev}:${rel}`], { stderr: 'ignore' }).trim() || null; } catch { return null; } },
  };
}

/** The disk as a reader with the tracked files of the index (for the link checks), or none outside git. */
export function diskReader(root, top) {
  return {
    read: DISK.read,
    files: () => { if (!top) return []; try { return gitSync(root, ['ls-files', '--full-name', '--', top]).split('\n').filter(Boolean); } catch { return []; } },
    blob: (abs) => { try { return existsSync(abs) ? gitSync(root, ['hash-object', '--', abs], { stderr: 'ignore' }).trim() : null; } catch { return null; } },
  };
}

const jsonAt = (rd, abs) => { const t = rd.read(abs); if (typeof t !== 'string') return null; try { return JSON.parse(t); } catch { return null; } };

/** The range a package.json in `dir` declares for the framework, or null. */
function declaredRange(dir, rd = DISK) {
  const p = jsonAt(rd, path.join(dir, 'package.json'));
  return (p && (p.dependencies?.[PACKAGE] || p.devDependencies?.[PACKAGE] || p.peerDependencies?.[PACKAGE] || p.optionalDependencies?.[PACKAGE])) || null;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

/** pnpm-lock.yaml: the release the importer at `rel` ('.' for the root) resolved, else a single package entry. */
function pnpmVersion(text, rel) {
  const lines = text.split(/\r?\n/);
  const name = new RegExp(`^ {6}(['"]?)${escapeRe(PACKAGE)}\\1:\\s*(.*)$`);
  let inImporters = false;
  let inProject = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^importers:\s*$/.test(l)) { inImporters = true; continue; }
    if (inImporters && /^\S/.test(l)) break;
    const imp = /^ {2}(?! )(['"]?)(.+?)\1:\s*$/.exec(l);
    if (inImporters && imp) { inProject = imp[2] === rel; continue; }
    const m = inProject ? name.exec(l) : null;
    if (!m) continue;
    if (/^['"]?(?:link|file):/.test(m[2])) return { linked: true };
    const inline = /^['"]?(\d+\.\d+\.\d+)/.exec(m[2]);
    if (inline) return inline[1];
    for (let j = i + 1; j < lines.length && /^ {8}/.test(lines[j]); j++) {
      if (/^ {8}version:\s*['"]?(?:link|file):/.test(lines[j])) return { linked: true };
      const v = /^ {8}version:\s*['"]?(\d+\.\d+\.\d+)/.exec(lines[j]);
      if (v) return v[1];
    }
  }
  const found = new Set([...text.matchAll(new RegExp(`^ {2}['"]?/?${escapeRe(PACKAGE)}[@/](\\d+\\.\\d+\\.\\d+)`, 'gm'))].map((m) => m[1]));
  return found.size === 1 ? [...found][0] : null;
}

/** yarn.lock: the release it resolved the framework to, when it resolved exactly one. */
function yarnVersion(text) {
  const found = new Set();
  let inEntry = false;
  let linked = false;
  for (const l of text.split(/\r?\n/)) {
    if (/^\S/.test(l)) { inEntry = l.replace(/^"/, '').startsWith(`${PACKAGE}@`); if (inEntry && /@(?:file|link|portal|workspace):/.test(l)) linked = true; continue; }
    const r = inEntry ? /^\s+resolved:?\s+"?([^"\s]+)/.exec(l) : null;
    if (r && !/^https?:/.test(r[1])) linked = true;
    const m = inEntry ? /^\s+version:?\s+"?(\d+\.\d+\.\d+)/.exec(l) : null;
    if (m) found.add(m[1]);
  }
  if (linked) return { linked: true };
  return found.size === 1 ? [...found][0] : null;
}

/** A declared range that names a path or a repository instead of registry releases (`file:`, `link:`, a git URL, …). */
export const notSemverRange = (range) => typeof range === 'string' && (/^(?:file|link|portal|workspace|git|git\+\w+|github|npm|https?):/.test(range) || /[/\\]/.test(range));

/**
 * The framework release a lock file in `dir` records for the project at `rel` (its posix path from `dir`, ''
 * for `dir` itself): package-lock.json (the project's nested entry, else the hoisted one), pnpm-lock.yaml (the
 * project's importer) or yarn.lock. Returns { exact, file } or null.
 */
function lockedVersion(dir, rel, rd = DISK) {
  const npmLock = path.join(dir, 'package-lock.json');
  const l = jsonAt(rd, npmLock);
  // an entry linked to a path (`npm ci` for a `file:` dependency) or resolved outside the registry is no pin
  const linkedEntry = (e) => !!e && (e.link === true || (typeof e.resolved === 'string' && !/^https?:/.test(e.resolved)) || (typeof e.version === 'string' && !semver.valid(e.version)));
  if (l) {
    const e = (rel && l.packages?.[`${rel}/node_modules/${PACKAGE}`]) || l.packages?.[`node_modules/${PACKAGE}`] || (!rel && l.dependencies?.[PACKAGE]) || null;
    if (linkedEntry(e)) return { linked: true, file: npmLock };
    if (e && e.version) return { exact: e.version, file: npmLock };
  }
  const pnpm = path.join(dir, 'pnpm-lock.yaml');
  const pt = rd.read(pnpm);
  if (typeof pt === 'string') {
    const v = pnpmVersion(pt, rel || '.');
    if (v && v.linked) return { linked: true, file: pnpm };
    if (v) return { exact: v, file: pnpm };
  }
  const yarn = path.join(dir, 'yarn.lock');
  const yt = rd.read(yarn);
  if (typeof yt === 'string') {
    const v = yarnVersion(yt);
    if (v && v.linked) return { linked: true, file: yarn };
    if (v) return { exact: v, file: yarn };
  }
  return null;
}

/** The workspace globs a directory declares: package.json `workspaces` (array or `{ packages }`), else pnpm-workspace.yaml `packages`. */
function workspaceGlobs(dir, rd = DISK) {
  const p = jsonAt(rd, path.join(dir, 'package.json'));
  const w = p && (Array.isArray(p.workspaces) ? p.workspaces : p.workspaces && Array.isArray(p.workspaces.packages) ? p.workspaces.packages : null);
  if (w) return w.filter((g) => typeof g === 'string');
  const y = rd.read(path.join(dir, 'pnpm-workspace.yaml'));
  if (typeof y !== 'string') return [];
  const out = [];
  let inPackages = false;
  for (const line of y.split(/\r?\n/)) {
    if (/^packages:\s*$/.test(line)) { inPackages = true; continue; }
    if (inPackages && /^\S/.test(line)) break;
    const m = inPackages ? /^\s+-\s*['"]?([^'"#]+?)['"]?\s*(?:#.*)?$/.exec(line) : null;
    if (m) out.push(m[1]);
  }
  return out;
}

/** True when `dir` is a workspace root whose globs cover the project at `root` (negated globs exclude). */
function coversProject(dir, root, rd = DISK) {
  const rel = relPosixOf(dir, root);
  const globs = workspaceGlobs(dir, rd).map((g) => g.replace(/^\.\//, '').replace(/\/+$/, ''));
  const hit = (g) => globToRegExp(g).test(rel);
  return globs.some((g) => !g.startsWith('!') && hit(g)) && !globs.some((g) => g.startsWith('!') && hit(g.slice(1)));
}

/**
 * The workspace roots above `root` up to and including `top` whose workspaces cover it, nearest first; none
 * when `top` does not hold `root`. A directory above the project that declares no workspace covering it is not
 * the project's root, so its install and pins are not the project's.
 */
function workspaceDirs(root, top, rd = DISK) {
  if (!top) return [];
  const rel = path.relative(top, root);
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return [];
  const out = [];
  for (let d = path.dirname(root); ; d = path.dirname(d)) {
    if (coversProject(d, root, rd)) out.push(d);
    if (d === top || path.dirname(d) === d) break;
  }
  return out;
}

const realOf = (p) => { try { return realpathSync(p); } catch { return p; } };
const relPosixOf = (from, to) => path.relative(from, to).split(path.sep).join('/');

/** The top level of the work tree that holds `root` (its real path), or null (no git, not in a work tree). */
export function workTreeTop(root) {
  try {
    const t = gitSync(root, ['rev-parse', '--show-toplevel'], { stderr: 'ignore', timeoutMs: 10000 }).trim();
    return t ? realOf(t) : null;
  } catch { return null; }
}

/** The files above the project the resolved surface may come from (a workspace root's install and lock files), for a cache key. */
export function workspaceInputs(root) {
  const dts = (d) => path.join(d, 'node_modules', ...PACKAGE.split('/'), 'dist', 'steps', 'CommonSteps.d.ts');
  // a linked build's type definitions (read through the link) decide its surface too
  return [dts(realOf(root)), ...workspaceDirs(realOf(root), workTreeTop(root)).flatMap((d) => [path.join(d, 'node_modules', ...PACKAGE.split('/'), 'package.json'), dts(d), ...['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'].map((f) => path.join(d, f))])];
}

/**
 * The version the project pins: its own lock file's installed version, else its own package.json range (a
 * workspace lock file above it, up to `top`, narrows that range to the release installed for it). A project
 * that declares nothing takes the nearest workspace directory's lock file, else its declaring package.json.
 */
export function pinnedVersion(root, { top = null, reader = DISK } = {}) {
  const rd = reader;
  const real = realOf(root);
  // a pin that names a path or a link instead of a registry release pins nothing: `linked` (no surface from it)
  const linked = (from) => ({ linked: true, from: `${from} (a linked or path dependency, not a registry release)` });
  const own = lockedVersion(real, '', rd);
  if (own && own.linked) return linked(path.basename(own.file));
  if (own) return { exact: own.exact, from: path.basename(own.file) };
  const above = workspaceDirs(real, top, rd);
  const range = declaredRange(real, rd);
  if (notSemverRange(range)) return linked('package.json');
  for (const d of above) {
    const l = lockedVersion(d, relPosixOf(d, real), rd);
    const lf = l ? `${relPosixOf(real, l.file)} (workspace lock file)` : null;
    if (l && l.linked) return linked(lf);
    if (l && (!range || semver.satisfies(l.exact, range))) return { exact: l.exact, from: lf };
    if (range) continue;
    const r = declaredRange(d, rd);
    if (notSemverRange(r)) return linked(`${relPosixOf(real, path.join(d, 'package.json'))} (workspace root)`);
    if (r) return { range: r, from: `${relPosixOf(real, path.join(d, 'package.json'))} (workspace root)` };
  }
  return range ? { range, from: 'package.json' } : null;
}

/** The main checkout's directory for this project: the parent of the common git dir, plus the project's prefix in the repository. */
function mainCheckout(root) {
  try {
    const git = (...a) => gitSync(root, a, { stderr: 'ignore', timeoutMs: 10000 }).trim();
    const out = git('rev-parse', '--path-format=absolute', '--git-common-dir');
    if (!out) return null;
    const top = path.dirname(out);
    const prefix = git('rev-parse', '--show-prefix');
    const dir = path.join(top, prefix);
    return existsSync(dir) && realpathSync(dir) === realpathSync(root) ? null : dir;
  } catch { return null; }
}

/** True when git tracks any file under `dir` (run from `cwd`, inside the same work tree). */
function trackedIn(cwd, dir) {
  try { return gitSync(cwd, ['ls-files', '--', dir], { stderr: 'ignore', timeoutMs: 10000 }).trim() !== ''; } catch { return false; }
}

/** The main checkout's top level (the parent of the common git directory), or null. */
function mainTop(root) {
  try {
    const out = gitSync(root, ['rev-parse', '--path-format=absolute', '--git-common-dir'], { stderr: 'ignore', timeoutMs: 10000 }).trim();
    return out ? realOf(path.dirname(out)) : null;
  } catch { return null; }
}

// ── linked framework builds (workspace:, file:, link:, a tarball) ─────────

/** The nearest shipped release at or below `version` (for equivalences on a linked build), or null. */
function shippedAtOrBelow(version, dir) {
  if (!semver.valid(version)) return null;
  return shippedVersions(dir).filter((v) => semver.compare(v, version) <= 0).at(-1) || null;
}

/** The framework package directories the work tree tracks (a tracked package.json named after the package): top-relative paths. */
function trackedFrameworkPackages(rd, top) {
  return rd.files().filter((f) => /(^|\/)package\.json$/.test(f) && !/(^|\/)node_modules\//.test(f)).map((f) => path.posix.dirname(f)).filter((d) => {
    const p = jsonAt(rd, path.join(top, d, 'package.json'));
    return p && p.name === PACKAGE;
  });
}

/** True when `abs` (a package directory in the work tree) is covered by the workspace globs of a directory above it. */
function workspaceMember(abs, top, rd) {
  for (let d = path.dirname(abs); ; d = path.dirname(d)) {
    if (coversProject(d, abs, rd)) return true;
    if (d === top || path.dirname(d) === d || !d.startsWith(top)) return false;
  }
}

/**
 * How the project depends on the framework when not through a registry release, or null:
 * { kind: 'workspace' | 'path' | 'tarball', target (top-relative path, or the spec when unresolved), integrity,
 * from }. Read through `reader` (the disk, or a revision for --ci). A `workspace:` spec, or a path or link to a
 * tracked package named after the framework that the workspace globs cover, is a workspace package.
 */
export function frameworkLink(root, { top, reader }) {
  if (!top) return null;
  const rd = reader;
  const real = realOf(root);
  const dirs = [real, ...workspaceDirs(real, top, rd)];
  const topRel = (abs) => path.relative(top, abs).split(path.sep).join('/');
  const refine = (link) => {
    if (link.kind !== 'path' || link.target.startsWith('..')) return link;
    const p = jsonAt(rd, path.join(top, link.target, 'package.json'));
    return p && p.name === PACKAGE && workspaceMember(path.join(top, link.target), top, rd) ? { ...link, kind: 'workspace' } : link;
  };
  for (const d of dirs) {
    const l = jsonAt(rd, path.join(d, 'package-lock.json'));
    const rel = relPosixOf(d, real);
    const e = l && ((rel && l.packages?.[`${rel}/node_modules/${PACKAGE}`]) || l.packages?.[`node_modules/${PACKAGE}`]);
    if (!e) continue;
    const resolved = typeof e.resolved === 'string' ? e.resolved : null;
    if (!e.link && (!resolved || /^https?:/.test(resolved))) break;
    const spec = (resolved || '').replace(/^file:/, '');
    const abs = path.resolve(d, spec);
    const tarball = /\.(?:tgz|tar\.gz|tar)$/.test(spec);
    return refine({ kind: tarball ? 'tarball' : 'path', target: topRel(abs), integrity: e.integrity || null, from: topRel(path.join(d, 'package-lock.json')) });
  }
  for (const d of dirs) {
    const range = declaredRange(d, rd);
    if (!range) continue;
    if (!notSemverRange(range)) return null;
    const from = topRel(path.join(d, 'package.json'));
    if (/^workspace:/.test(range)) {
      const pkgs = trackedFrameworkPackages(rd, top).filter((p) => workspaceMember(path.join(top, p), top, rd));
      return { kind: 'workspace', target: pkgs.length === 1 ? pkgs[0] : range, integrity: null, from };
    }
    const m = /^(?:file|link|portal):(.*)$/.exec(range);
    if (!m) return { kind: 'path', target: range, integrity: null, from };
    const abs = path.resolve(d, m[1]);
    return refine({ kind: /\.(?:tgz|tar\.gz|tar)$/.test(m[1]) ? 'tarball' : 'path', target: topRel(abs), integrity: null, from });
  }
  return null;
}

function finish(s, source, where, dir, linked = null) {
  const versions = shippedVersions(dir);
  const newest = versions.at(-1);
  const notes = [];
  if (!linked && newest && semver.valid(s.version) && semver.compare(s.version, newest) > 0) {
    notes.push(`the installed ${s.version} is newer than every release in the shipped surface table (newest ${newest}); its own type definitions are used for the method checks`);
  }
  if (!linked && s.unverified && !notes.length) notes.push(`the installed ${s.version} has no shipped surface in this package, so its own installed type definitions are used for the method checks, unverified: anything written into node_modules changes what the lint accepts`);
  let equivalence = null;
  if (linked) {
    const eq = shippedAtOrBelow(s.version, dir);
    if (eq) { const snap = readSnapshot(eq, dir); equivalence = { version: eq, methods: new Set([...snap.methods, ...(snap.properties || [])]) }; }
    notes.push(`the Steps surface is ${linked.label}, unverified: the lint cannot prove a linked build matches a published release; equivalences and upgrade findings use ${eq ? `the published ${eq}` : 'the build itself (no published release at or below it ships)'}`);
  }
  return {
    package: PACKAGE, version: s.version, source, where,
    methods: new Set(s.methods), properties: new Set(s.properties || []), params: s.params || {},
    privates: { steps: new Set(s.privates?.steps || []), interactions: new Set(s.privates?.interactions || []), repo: new Set(s.privates?.repo || []), element: new Set(s.privates?.element || []) },
    notes,
    ...(linked ? { linked: { kind: linked.kind, path: linked.path || null, label: linked.label, verified: false } } : {}),
    ...(equivalence ? { equivalence } : {}),
  };
}

export const LINKED_TODO = 'build the linked framework package before linting (e.g. `pnpm -r build` / `npm run build -w <pkg>`), or depend on a published release';

/** Resolves the surface for the project at `root`. Throws SurfaceError naming every place tried. */
export function resolveSurface(root, parser, { snapshotsDir = SURFACES_DIR, useGit = true } = {}) {
  const tried = [];
  const range = declaredRange(root);
  const top = useGit ? workTreeTop(root) : null;
  let link;
  const linkOf = () => (link === undefined ? (link = top ? frameworkLink(root, { top, reader: diskReader(root, top) }) : null) : link);
  let linkedSeen = false;
  /** A linked build's own surface, else the shipped snapshot of its declared version, else null. */
  const linkedSurface = (pkgDir, kind, rel) => {
    linkedSeen = true;
    let version = null;
    try { version = JSON.parse(readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).version || null; } catch { /* no version */ }
    const what = kind === 'workspace' ? `workspace package ${rel}` : kind;
    const s = readPackageSurface(parser, pkgDir);
    if (s) {
      s.privates = { ...s.privates, ...repositoryPrivates(parser, pkgDir) };
      return finish(s, 'linked', pkgDir, snapshotsDir, { kind, path: rel, label: `linked (${what})` });
    }
    if (version && shippedVersions(snapshotsDir).includes(version)) {
      return finish(readSnapshot(version, snapshotsDir), 'linked', path.join(snapshotsDir, `${version}.json`), snapshotsDir, { kind: 'declared', path: rel, label: `linked (declared ${version}, not verified)` });
    }
    tried[tried.length - 1] += ` (a linked ${what} with no built type definitions${version ? ` and no shipped surface for ${version}` : ''})`;
    return null;
  };
  const fromNodeModules = (base, source, { hoisted = false } = {}) => {
    const dir = path.join(base, 'node_modules', ...PACKAGE.split('/'));
    if (!existsSync(path.join(dir, 'package.json'))) { if (!hoisted) tried.push(`${source}: ${dir}`); return null; }
    tried.push(`${source}: ${dir}`);
    // an install committed to the repository is content of the change, not the project's install: never trusted
    if (useGit && trackedIn(base, path.join(base, 'node_modules'))) { tried[tried.length - 1] += ' (tracked in the repository, ignored)'; return null; }
    const real = realOf(dir);
    const nm = realOf(path.join(base, 'node_modules'));
    if (!real.startsWith(`${nm}${path.sep}`)) {
      // a link out of node_modules: only a workspace package of this work tree named after the framework, with a
      // tracked package.json, is used (its own build); any other link is refused
      const rel = top ? path.relative(top, real).split(path.sep).join('/') : null;
      let name = null;
      try { name = JSON.parse(readFileSync(path.join(real, 'package.json'), 'utf8')).name; } catch { /* none */ }
      const ws = !!rel && !rel.startsWith('..') && name === PACKAGE && trackedIn(base, path.join(real, 'package.json')) && workspaceMember(real, top, DISK);
      if (!ws) { tried[tried.length - 1] += ' (a link out of node_modules that is not a workspace package of this work tree, ignored)'; linkedSeen = true; return null; }
      return linkedSurface(real, 'workspace', rel);
    }
    if (useGit && trackedIn(base, real)) { tried[tried.length - 1] += ' (tracked in the repository, ignored)'; return null; }
    // a copy installed from a tarball or a path (`file:`): its own build, named as linked
    const l = linkOf();
    if (l && (l.kind === 'tarball' || l.kind === 'path')) return linkedSurface(real, l.kind, l.target);
    const installed = readPackageSurface(parser, dir);
    if (!installed) return null;
    // An install is files in the working tree that git does not track: whoever can write there can declare any
    // method. For a published release the shipped surface of that version is the surface; the installed
    // declarations are used only for a version this package ships no surface for (named `unverified`).
    const shipped = semver.valid(installed.version) && shippedVersions(snapshotsDir).includes(installed.version);
    // An install whose version is no version at all, or lies outside the range the project itself declares, is
    // not the project's install: it is passed over, and the declared version's shipped surface is used.
    if (!semver.valid(installed.version) || !/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(String(installed.version))) { tried[tried.length - 1] += ` (its version ${JSON.stringify(installed.version)} is not a release version, ignored)`; return null; }
    if (!hoisted && range && !notSemverRange(range) && !semver.satisfies(installed.version, range)) { tried[tried.length - 1] += ` (${installed.version}, outside the project's ${range}, ignored)`; return null; }
    const s = shipped ? { ...readSnapshot(installed.version, snapshotsDir), version: installed.version } : { ...installed, unverified: true };
    // a hoisted install another package of the workspace uses is not the project's when its own range excludes it
    if (hoisted && range && semver.valid(s.version) && !semver.satisfies(s.version, range)) { tried[tried.length - 1] += ` (${s.version}, outside the project's ${range})`; return null; }
    // the private names of a shipped release come from its shipped surface too
    if (!shipped) s.privates = { ...s.privates, ...repositoryPrivates(parser, dir) };
    return finish(s, source, dir, snapshotsDir);
  };
  // the project's own directory, then each workspace directory above it up to the work tree's top level
  const walk = (base, source, wtop, hoistedAs) => fromNodeModules(base, source)
    || workspaceDirs(base, wtop).reduce((hit, d) => hit || fromNodeModules(d, hoistedAs, { hoisted: true }), null);
  const wt = walk(realOf(root), 'worktree', top, 'workspace');
  if (wt) return wt;
  if (useGit) {
    const main = mainCheckout(root);
    if (main) {
      const co = walk(realOf(main), 'checkout', mainTop(root), 'checkout');
      if (co) return co;
    } else tried.push('checkout: not a linked worktree');
  }
  const pin = pinnedVersion(root, { top });
  const versions = shippedVersions(snapshotsDir);
  if (!pin) tried.push(`snapshot: no ${PACKAGE} dependency in package.json${top ? ', nor in a workspace directory above it' : ''}`);
  else {
    if (pin.linked) linkedSeen = true;
    const v = pin.linked ? null : pin.exact ? (versions.includes(pin.exact) ? pin.exact : null) : semver.maxSatisfying(versions, pin.range);
    tried.push(`snapshot: ${pin.linked ? 'no registry release' : pin.exact || pin.range} (${pin.from}) against shipped ${versions[0] || '-'}..${versions.at(-1) || '-'}`);
    if (v) return finish(readSnapshot(v, snapshotsDir), 'snapshot', path.join(snapshotsDir, `${v}.json`), snapshotsDir);
  }
  const e = new SurfaceError(`no Steps surface for ${PACKAGE} resolved (${tried.join('; ')})`);
  if (linkedSeen) e.todo = LINKED_TODO;
  throw e;
}
