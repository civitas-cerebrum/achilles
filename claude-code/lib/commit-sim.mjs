#!/usr/bin/env node
// commit-sim.mjs — what an Achilles agent's `git commit` would record, checked against the test baseline.
// The adapter's Bash judge calls this as a child before the commit runs (it cannot import the lint).
//
// stdin: { cwd, git, steps, commit, root, lint, budgetMs }
//   cwd      the directory the commit runs in
//   git      the commit's own directory options (-C <dir>, --git-dir …), passed to every git call here
//   steps    the staging commands that precede the commit on the same line, in order: [{ cwd, args }]
//            (args is the git argv after `git`); they are replayed on a temporary index
//   commit   { all, include, paths, cwd }: -a, -i and the pathspecs of the commit
//   root     the session directory (the project the lint runs in when the repository holds it)
//   lint     the path of cli/spec-lint.mjs
//   timeoutMs  the wait for the lint (default 120 s)
//
// The index is copied to a temporary file inside the git directory and every command here runs with
// GIT_INDEX_FILE pointing at it, so the real index and the working tree are never changed. The lint runs as
// `--pre-commit --json`: touched tests against HEAD, the ratchet against HEAD's baseline, the rule inputs of
// HEAD. Prints one JSON object and exits 0:
//   { ran: false, reason }                      not a repository, or the check could not run
//   { ran: true, top, root, merge, findings, baseline, inputs, hooks, staged, summary }
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';

const GIT_TIMEOUT = 30000;
const LINT_TIMEOUT = 120000; // the default; a caller may pass timeoutMs
const HOOK_PATHS = /^(\.githooks\/|\.husky\/|lefthook(-local)?\.ya?ml$|\.lefthook(-local)?\.ya?ml$)/;

const out = (o) => { process.stdout.write(JSON.stringify(o)); };
const first = (s) => String(s || '').split('\n').find((l) => l.trim() !== '')?.trim().slice(0, 300) ?? '';

function main(input) {
  const cwd = String(input.cwd || process.cwd());
  const lintTimeout = Number(input.timeoutMs) > 0 ? Number(input.timeoutMs) : LINT_TIMEOUT;
  const dirOpts = Array.isArray(input.git) ? input.git.map(String) : [];
  const baseEnv = { ...process.env };
  delete baseEnv.GIT_INDEX_FILE;
  const git = (args, { dir = cwd, env = baseEnv, opts = dirOpts, input: stdin } = {}) =>
    execFileSync('git', ['--no-pager', ...opts, ...args], { cwd: dir, env, encoding: 'utf8', timeout: GIT_TIMEOUT, stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, ...(stdin === undefined ? {} : { input: stdin }) });
  const quiet = (args, o) => { try { return git(args, o); } catch { return null; } };

  const where = quiet(['rev-parse', '--path-format=absolute', '--show-toplevel', '--absolute-git-dir', '--git-path', 'index']);
  if (where === null) return out({ ran: false, reason: 'not-a-repository' });
  const [top, gitDir, indexPath] = where.split('\n').map((l) => l.trim());
  if (!top || !gitDir || !indexPath) return out({ ran: false, reason: 'not-a-repository' });

  const tmp = path.join(gitDir, `achilles-gate-${process.pid}-${Date.now()}.index`);
  const env = { ...baseEnv, GIT_INDEX_FILE: tmp };
  const cleanup = () => { for (const f of [tmp, `${tmp}.lock`]) rmSync(f, { force: true }); };
  try {
    if (existsSync(indexPath)) copyFileSync(indexPath, tmp);
    const hasHead = quiet(['rev-parse', '--verify', '-q', 'HEAD']) !== null;
    // the staging commands of the line, in order; one that fails here fails on the line too
    for (const s of Array.isArray(input.steps) ? input.steps : []) {
      if (!s || !Array.isArray(s.args)) continue;
      quiet(s.args.map(String), { dir: String(s.cwd || cwd), env, opts: [] });
    }
    const c = input.commit || {};
    const paths = Array.isArray(c.paths) ? c.paths.map(String) : [];
    const commitDir = String(c.cwd || cwd);
    if (paths.length > 0) {
      // `git commit <paths>` records HEAD plus those paths; with -i, the index plus those paths
      if (!c.include) {
        if (hasHead) quiet(['read-tree', 'HEAD'], { env });
        else rmSync(tmp, { force: true });
      }
      quiet(['add', '-A', '--', ...paths], { dir: commitDir, env });
    } else if (c.all) quiet(['add', '-u'], { dir: top, env, opts: [] });

    const names = quiet(['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMRT', ...(hasHead ? ['HEAD'] : [emptyTree(git)])], { dir: top, env, opts: [] });
    const staged = (names || '').split('\0').filter(Boolean);
    const deleted = (quiet(['diff', '--cached', '--name-only', '-z', '--diff-filter=D', ...(hasHead ? ['HEAD'] : [emptyTree(git)])], { dir: top, env, opts: [] }) || '').split('\0').filter(Boolean);
    const hooks = [...staged, ...deleted].filter((f) => HOOK_PATHS.test(f));
    // the hooks git will run at this commit: when the active hooks directory lies in the work tree, a file in it
    // that differs from HEAD (staged or not, tracked or not) runs unreviewed code inside the commit
    const hooksPath = (quiet(['config', '--get', 'core.hooksPath'], { dir: top, opts: [] }) || '').trim();
    if (hooksPath) {
      let abs = path.resolve(top, hooksPath);
      try { abs = realpathSync(abs); } catch { /* not there: nothing runs */ }
      const relHooks = path.relative(top, abs).split(path.sep).join('/');
      if (relHooks && !relHooks.startsWith('..') && !path.isAbsolute(relHooks)) {
        const dirty = (quiet(['status', '--porcelain', '-z', '--untracked-files=all', '--', relHooks], { dir: top, opts: [] }) || '').split('\0').filter(Boolean).map((l) => l.slice(3));
        for (const f of dirty) if (!hooks.includes(f)) hooks.push(f);
      }
    }
    if (staged.length === 0 && deleted.length === 0) return out({ ran: true, top, root: top, merge: false, findings: [], baseline: [], inputs: [], hooks, staged: [], summary: 'nothing staged' });

    // the session directory as git names it (a path through a symbolic link is the same project)
    const given = input.root ? String(input.root) : '';
    let session = given;
    try { if (given) session = realpathSync(given); } catch { session = given; }
    const inside = !!session && (session === top || session.startsWith(`${top}/`));
    const root = inside ? session : top;
    // paths are reported under the directory the caller named, so its records and these match
    const shown = inside ? given : top;
    const lintArgs = [String(input.lint), '--pre-commit', '--quiet', '--budget-ms', String(Number(input.budgetMs) || 5000)];
    const lintEnv = { ...env, CLAUDE_PROJECT_DIR: root };
    const r = spawnSync(process.execPath, [...lintArgs, '--json'], { cwd: root, env: lintEnv, encoding: 'utf8', timeout: lintTimeout, maxBuffer: 256 * 1024 * 1024 });
    // when the lint cannot run: did the tree move the files that decide its Steps surface away from HEAD?
    const pin = () => {
      const names = ['package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock'];
      const rels = [...new Set([root, top].flatMap((d) => names.map((n) => path.relative(top, path.join(d, n)).split(path.sep).join('/'))))];
      const changed = new Set();
      for (const e of [env, baseEnv]) for (const f of (quiet(['status', '--porcelain', '-z', '--', ...rels], { dir: top, env: e, opts: [] }) || '').split('\0').filter(Boolean)) changed.add(f.slice(3));
      return changed.size ? { pinChanged: [...changed] } : {};
    };
    if (r.error) return out({ ran: false, reason: r.error.code === 'ETIMEDOUT' ? `the lint did not finish within ${lintTimeout / 1000} s` : first(r.error.message) });
    if (r.status !== 0 && r.status !== 1) return out({ ran: false, reason: first(r.stderr).replace(/^\[spec-lint\]\s*/, '') || `the lint ended with exit ${r.status}`, ...pin() });
    let report;
    try { report = JSON.parse(r.stdout); } catch { return out({ ran: false, reason: first(r.stderr) || 'the lint printed no report' }); }
    if (!report || report.mode !== 'pre-commit') return out({ ran: false, reason: 'the lint printed no pre-commit report' });
    if (report.ranAs === 'fail-open' || !report.lint) return out({ ran: false, reason: first(report.why) || 'the lint could not run', ...pin() });

    const rel = (file) => path.relative(top, path.join(root, file)).split(path.sep).join('/');
    const blobs = new Map();
    const ls = quiet(['ls-files', '-s', '-z', '--', ...staged], { dir: top, env, opts: [] }) || '';
    for (const row of ls.split('\0').filter(Boolean)) {
      const m = /^\d+ ([0-9a-f]{40,64}) \d+\t(.*)$/.exec(row);
      if (m) blobs.set(m[2], m[1]);
    }
    // in a merge, content that is the merged branch's own is not this commit's to answer for
    const mergeHead = existsSync(path.join(gitDir, 'MERGE_HEAD')) ? first(readFileSync(path.join(gitDir, 'MERGE_HEAD'), 'utf8')) : '';
    const theirs = new Set();
    if (mergeHead) for (const f of staged) {
      const b = quiet(['rev-parse', '--verify', '-q', `${mergeHead}:${f}`], { dir: top, opts: [] });
      if (b !== null && b.trim() === blobs.get(f)) theirs.add(f);
    }
    const stagedSet = new Set(staged);
    const findings = (report.lint.findings || [])
      .filter((f) => f.severity === 'blocking' && !f.waived && f.touched !== false && !theirs.has(rel(f.file)))
      .map((f) => ({ rule: f.rule, file: f.file, line: f.line, test: f.test && f.test.id ? f.test.id : undefined, message: f.message, do: f.do, why: f.why, ...(f.followedFrom ? { followedFrom: f.followedFrom } : {}) }));
    const stagedFiles = (report.lint.files || [])
      .filter((f) => f.kind && f.kind !== 'none' && stagedSet.has(rel(f.path)) && !theirs.has(rel(f.path)))
      .map((f) => ({ abs: path.join(shown, f.path), rel: f.path, kind: f.kind, blob: blobs.get(rel(f.path)) || f.blob }));
    const b = report.baseline;
    let baseline = [];
    if (b && ((b.violations || []).length > 0 || (b.problems || []).length > 0)) {
      // the lint's own wording of the ratchet and baseline-file lines
      const t = spawnSync(process.execPath, lintArgs, { cwd: root, env: lintEnv, encoding: 'utf8', timeout: lintTimeout, maxBuffer: 64 * 1024 * 1024 });
      baseline = String(t.stderr || '').split(/\n(?=\[)/).filter((l) => /^\[(ratchet|baseline)\]/.test(l) && !/^\[(ratchet|baseline)\] note:/.test(l)).map((l) => l.trim()).slice(0, 12);
      if (baseline.length === 0) baseline = [`${(b.violations || []).length} ratchet violation(s) and ${(b.problems || []).length} baseline-file problem(s): run \`npx achilles-spec-lint --pre-commit\` for the lines`];
    }
    const inputs = ((report.protectedInputs && report.protectedInputs.changes) || []).filter((x) => x.weakens).map((x) => `${x.input}: ${x.detail}`);
    const s = report.lint.summary || {};
    return out({ ran: true, top, root, merge: !!mergeHead, findings, baseline, inputs, hooks, staged: stagedFiles, summary: `${s.files ?? 0} file(s) linted, ${findings.length} blocking in touched code` });
  } catch (e) {
    return out({ ran: false, reason: first(e && e.message ? e.message : e) });
  } finally {
    cleanup();
  }
}

function emptyTree(git) {
  return git(['hash-object', '-t', 'tree', '--stdin'], { input: '' }).trim();
}

let text = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => { text += c; });
process.stdin.on('end', () => {
  let input;
  try { input = JSON.parse(text); } catch (e) { return out({ ran: false, reason: `the commit description was not JSON (${first(e.message)})` }); }
  main(input || {});
});
