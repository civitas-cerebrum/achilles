// The baseline commands of achilles-spec-lint (test-baseline.md §Baseline and ratchet):
//
//   --init-baseline                 record tests/compliance-baseline.json from HEAD, pin the id pattern, install
//                                   the pre-commit check
//   --update-baseline               lower the recorded counts to what the content has (never raise them);
//     [--ruleset-upgrade]           and record the rules a newer ruleset added or promoted
//   --ratchet --base <ref> [--ci]   the change against the baseline at the merge-base: touched tests clean,
//                                   untouched counts not above the baseline, the change's copy of the baseline
//                                   only lowered; --ci also lists deleted test ids and waiver changes
//   --pre-commit                    the same on the index against HEAD's baseline; fails open when it cannot run
//   --install-hook                  install the pre-commit check alone (every other clone)
//   --retire-baseline               at zero blocking findings at HEAD: remove the baseline and record
//                                   tests/compliance-strict.json; from then on every blocking finding fails
//
// Each returns { code, report } and prints through the given `out` / `err` writers.
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { lintProject, factoryRules, PACKAGE_ROOT, RULEBOOK, DEFAULT_FILE_BUDGET_MS } from './engine.mjs';
import { stagedChange, baseChange, ChangeError } from './touched.mjs';
import { idPattern } from './ids.mjs';
import { BASELINE_FILE, STRICT_FILE, parseBaseline, serialize, recount, makeBaseline, remap, ratchet, checkCopy, updateBaseline, inferIdPattern, parseStrict, serializeStrict, zeroBaseline, blockingTotal } from './baseline.mjs';
import { CURRENT_RULESET, promotedBetween } from './rulesets.mjs';
import { headCommit, baselineAt, strictAt, baselineCommit, baselineInHistory, renamesSince, headView, indexView, contentKeyParts, prefixOf, isShallow, lastValidBaseline } from './views.mjs';
import { inputsAt, inputsOnDisk, compareInputs, inputPaths, unevaluatedConfigs, unevaluatedLine } from './inputs.mjs';
import { cacheKey, readCache, writeCache } from './cache.mjs';
import { installHook, HookError } from './hooks.mjs';
import { gitSync, catBlobs } from './git.mjs';
import { pinnedVersion, gitReader, diskReader, frameworkLink, workTreeTop, shippedVersions, resolveSurface, PACKAGE } from './surface.mjs';
import { parserFor } from './ast.mjs';
import * as semver from './semver.mjs';

const require = createRequire(import.meta.url);
const { DEFAULT_ID_RE } = require('../../../claude-code/lib/test-id-scan.js');

export const ANCHOR = `${RULEBOOK}#baseline-and-ratchet`;
const ENGINE = JSON.parse(readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')).version;

export class UsageError extends Error {}

const three = (tag, what, todo, why = ANCHOR) => `[${tag}] ${what}\n→ Do: ${todo}\n→ Why/how: ${why}`;

function lineOf(f) {
  const where = f.line ? `${f.file}:${f.line}` : f.file || 'project';
  const id = f.test && f.test.id ? ` ${f.test.id}` : '';
  return `[${f.rule}] ${where}${id}: ${f.message}\n→ Do: ${f.do}\n→ Why/how: ${f.why}`;
}

const cellName = (v) => `${v.file}${v.scope === 'test' ? ` test ${v.key}` : v.scope === 'describe' ? ` describe "${v.key}"` : v.scope === 'file scope' ? ' (file scope)' : ''}`;

function ratchetLine(v, where, strict = false) {
  if (strict) return three('ratchet', `${v.scope === 'totals' ? `${v.rule}: ${v.now} in the suite` : `${cellName(v)} ${v.rule}: ${v.now}`}, and the baseline is retired ${where}: no blocking finding is allowed, touched or not`, `fix ${v.scope === 'totals' ? 'the suite' : 'it'}: a change to a support module, a fixture or the framework version can add findings to tests it did not touch, so fix what raised it`);
  const what = v.scope === 'totals'
    ? `${v.rule}: ${v.now} in the suite, ${v.baseline} in the baseline ${where}`
    : `${cellName(v)} ${v.rule}: ${v.now} now, ${v.baseline} in the baseline ${where} (untouched code gained findings)`;
  return three('ratchet', what, `bring ${v.scope === 'totals' ? 'the suite' : 'it'} back to at most ${v.baseline}: a change to a support module, a fixture or the framework version can add findings to tests the change did not touch, so fix what raised it (or touch the test and clean it)`);
}

function copyLine(v, where) {
  const f = BASELINE_FILE;
  switch (v.kind) {
    case 'deleted': return three('baseline', `${f}: the change deletes the baseline ${where}`, `restore it (\`git checkout <base> -- ${f}\`): a baseline is never deleted; lower it with \`achilles-spec-lint --update-baseline\``);
    case 'invalid': return three('baseline', `${f}: ${v.detail}`, 'restore the file and change it only with `achilles-spec-lint --update-baseline`');
    case 'raised': if (!v.baseline && !v.content) return three('baseline', `${f}: ${cellName(v)} ${v.rule} is recorded as ${v.recorded}, but neither the baseline ${where} nor the code has any there (a key the code does not produce)`, 'restore the file: counts are only written by `achilles-spec-lint --update-baseline`, under the keys the code produces');
      return three('baseline', `${f}: ${cellName(v)} ${v.rule} is recorded as ${v.recorded}, above the ${v.baseline} in the baseline ${where}`, 'a baseline count only goes down: restore it, fix the findings, or run `achilles-spec-lint --update-baseline`');
    case 'lowered': return three('baseline', `${f}: ${cellName(v)} ${v.rule} is recorded as ${v.recorded}, but the code has ${v.content}`, 'counts are recomputed from the code: fix the findings first, then run `achilles-spec-lint --update-baseline`');
    case 'padded': return three('baseline', `${f}: ${cellName(v)} ${v.rule} is recorded as ${v.recorded}, but the code has ${v.content}`, 'a new baseline records exactly what the code has: write it with `achilles-spec-lint --init-baseline`');
    case 'recreated': return three('baseline', `${f}: the change records a new baseline, but ${v.at ? `commit ${v.at.slice(0, 12)}` : 'an ancestor'} held one that was deleted since`, `restore that baseline (\`git checkout ${v.at ? v.at.slice(0, 12) : '<commit>'}^ -- ${f}\` or the last commit that had it): recording a new one would forgive every finding it counted`);
    case 'retire-not-zero': return three('baseline', `${f}: the change retires the baseline with ${v.n} blocking finding(s) left in the suite (${v.files.slice(0, 5).join(', ')}${v.files.length > 5 ? ', …' : ''})`, 'restore the baseline (`git checkout <base> -- ' + f + '`) and remove ' + STRICT_FILE + ': a baseline is retired only when the suite has no blocking finding; pay the findings down first (the refactor-suite workflow)');
    case 'retire-mixed': return three('baseline', `${f}: the change that retires the baseline also changes ${v.files.slice(0, 5).join(', ')}${v.files.length > 5 ? ', …' : ''}`, 'retire the baseline in a change of its own that removes ' + f + ' and adds ' + STRICT_FILE + ' and nothing else (`achilles-spec-lint --retire-baseline` writes both)');
    case 'retire-record': return three('baseline', `${STRICT_FILE}: ${v.detail}`, 'write the record with `achilles-spec-lint --retire-baseline`, never by hand: it keeps the id pattern and the pre-commit check the baseline recorded');
    case 'strict-removed': return three('baseline', `${STRICT_FILE}: the change removes the record of the retired baseline ${where}`, `restore it (\`git checkout <base> -- ${STRICT_FILE}\`): once the baseline is retired every blocking finding fails; going back to a baseline is the repository owner's decision, made in a change of its own`);
    case 'strict-changed': return three('baseline', `${STRICT_FILE}: ${v.detail}`, `restore it (\`git checkout <base> -- ${STRICT_FILE}\`): the record of a retired baseline is written once by \`achilles-spec-lint --retire-baseline\``);
    case 'strict-rebaselined': return three('baseline', `${f}: the change records a baseline, but the baseline was retired ${where} (${STRICT_FILE})`, `remove ${f}: after the retirement every blocking finding is fixed, not counted; recording a baseline again is the repository owner's decision, made in a change of its own`);
    case 'strict-unearned': return three('baseline', `${STRICT_FILE}: the change adds the record of a retired baseline, but no baseline is recorded ${where}`, `remove ${STRICT_FILE}: a project goes strict by retiring a recorded baseline at zero (\`achilles-spec-lint --init-baseline\`, then \`--retire-baseline\` once the suite is clean)`);
    case 'upgrade-mixed': return three('baseline', `${f}: the ruleset upgrade (${v.detail}) comes with other changes: ${v.files.slice(0, 5).join(', ')}${v.files.length > 5 ? ', …' : ''}`, 'make the ruleset upgrade a change of its own that touches only the baseline file, then the other changes');
    default: return three('baseline', `${f}: ${v.detail}`, 'restore the field: only `achilles-spec-lint --update-baseline` changes the baseline, and the id pattern is a rule input that needs the person\'s decision');
  }
}

const PIN_FILES = ['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'];

/**
 * The framework surface as a protected input: the release the reference commit pins (its own lock file or
 * declaration, else its workspace root's) against the surface the lint resolves now. A pin that now comes from
 * another place (a linked or path dependency included) is a weakening change ([TB-G2]); a surface below an
 * exact pin is one too; a changed range weakens only when it admits a shipped release below the lowest the old
 * range admitted. A new release in the shipped table changes nothing for an unchanged range.
 */
export function surfaceChanges(root, refRev, { snapshotsDir } = {}) {
  const top = workTreeTop(root) || root;
  const baseReader = gitReader(root, refRev, top);
  const out = [];
  // the link to a linked build: introducing, removing or retargeting it, or a tarball whose content changed;
  // a workspace package's own source changes are not link changes (the surface follows the build)
  const lb = frameworkLink(root, { top, reader: baseReader });
  const ln = frameworkLink(root, { top, reader: diskReader(root, top) });
  const files = [lb, ln].filter((l) => l && !l.target.includes(':') && !l.target.startsWith('..')).map((l) => path.relative(root, path.join(top, l.target)).split(path.sep).join('/'));
  const linkChange = (detail) => out.push({ input: 'framework link', detail, weakens: true, files });
  if (!lb && ln) linkChange(`a link to a ${ln.kind} build is introduced (${ln.target})`);
  else if (lb && !ln) linkChange(`the link to the ${lb.kind} build ${lb.target} is removed`);
  else if (lb && ln) {
    if (lb.kind !== ln.kind || lb.target !== ln.target) linkChange(`the link moved from the ${lb.kind} ${lb.target} to the ${ln.kind} ${ln.target}`);
    else if (ln.kind === 'tarball') {
      const abs = path.join(top, ln.target);
      if ((lb.integrity || null) !== (ln.integrity || null)) linkChange(`the integrity of the tarball ${ln.target} changed`);
      else if (baseReader.blob(abs) !== diskReader(root, top).blob(abs)) linkChange(`the tarball ${ln.target} changed`);
    }
  }
  const base = pinnedVersion(root, { top, reader: baseReader });
  if (!base) return out;
  const nowPin = pinnedVersion(root, { top });
  if (!out.length && (!nowPin || nowPin.from !== base.from)) out.push({ input: 'framework pin', detail: `the ${PACKAGE} pin moved from ${base.from} to ${nowPin ? nowPin.from : 'nowhere'}`, weakens: true });
  // "below" is decided only against an exact pin (a lock entry or an exact declaration): a range names releases
  // the project may never have installed
  const exactBase = base.exact || (base.range && semver.valid(base.range) ? base.range : null);
  if (exactBase) {
    let surface = null;
    try { surface = resolveSurface(root, parserFor(root), snapshotsDir ? { snapshotsDir } : {}); } catch { /* the lint itself reports that it cannot run */ }
    if (surface && semver.valid(surface.version) && semver.compare(surface.version, exactBase) < 0) {
      out.push({ input: 'framework surface', detail: `the Steps surface is ${surface.version} (${surface.source}), below the ${exactBase} the reference pins (${base.from})`, weakens: true });
    }
  } else if (base.range && nowPin && nowPin.range && nowPin.range !== base.range && nowPin.from === base.from) {
    // a range changed: weakening when it now admits a shipped release below the lowest the old range admitted
    const versions = shippedVersions(snapshotsDir);
    const lowest = (r) => versions.find((v) => semver.satisfies(v, r)) || null;
    const was = lowest(base.range);
    const is = lowest(nowPin.range);
    const weakens = !is || !was || semver.compare(is, was) < 0;
    out.push({ input: 'framework pin', detail: `the ${PACKAGE} range changed from ${base.range} to ${nowPin.range}${weakens ? `, which admits ${is || 'no shipped release'} below the ${was || 'none'} the old range admitted` : ''}`, weakens });
  }
  return out;
}

/** Lints the whole suite of a view against a change, through the cache. */
function suiteLint(root, { view = null, change = null, baselineIdPattern, budgetMs = DEFAULT_FILE_BUDGET_MS, useCache = true, inputs = null }) {
  const parts = useCache ? (() => {
    try {
      return [ENGINE, CURRENT_RULESET, view ? view.from : 'the working tree', headCommit(root), change ? change.from : null, change ? [...change.files].map(([r, c]) => [r, c.status, c.lines ? [...c.lines] : null]) : null,
        baselineIdPattern === undefined ? '(file)' : baselineIdPattern, inputs ? JSON.stringify(inputs) : '(disk)', process.env.CIVITAS_TEST_ID_PATTERN || '', process.env.FACTORY_RULES || '', budgetMs, contentKeyParts(root)];
    } catch { return null; }
  })() : null;
  const key = parts ? cacheKey(parts) : null;
  if (key) {
    const hit = readCache(root, key);
    if (hit) return { report: hit, cache: 'hit' };
  }
  const report = lintProject({ root, budgetMs, change, suite: true, all: true, tracked: view ? view.tracked : null, contents: view ? view.contents : null, baselineIdPattern, inputs });
  if (key) writeCache(root, key, report);
  return { report, cache: key ? 'miss' : 'off' };
}

/** The last commit in HEAD's history whose tree holds the baseline file. */
function lastHolder(root) {
  let commits = [];
  try { commits = gitSync(root, ['log', '--format=%H', 'HEAD', '--', BASELINE_FILE]).split('\n').map((x) => x.trim()).filter(Boolean); } catch { return null; }
  return commits.find((c) => baselineAt(root, c) !== null) || null;
}

const readFile = (abs) => (existsSync(abs) ? readFileSync(abs, 'utf8') : null);
const lsIndex = (root, rel) => { try { return gitSync(root, ['ls-files', '--', rel]).trim() !== ''; } catch { return false; } };

// ── --init-baseline ───────────────────────────────────────────────────────

export function initBaseline(root, { out, err, budgetMs, activate = [] }) {
  const head = headCommit(root);
  if (!head) throw new UsageError('there is no commit yet: commit the suite first; the baseline is recorded from HEAD');
  if (existsSync(path.join(root, STRICT_FILE)) || lsIndex(root, STRICT_FILE)) throw new UsageError(`the baseline was retired (${STRICT_FILE}): every blocking finding is fixed, not counted; recording a baseline again is the repository owner's decision: the change that removes the record fails the ratchet and CI (strict-removed), so it lands only by an owner's admin merge`);
  if (existsSync(path.join(root, BASELINE_FILE)) || lsIndex(root, BASELINE_FILE)) throw new UsageError(`${BASELINE_FILE} exists already: a baseline is recorded once; lower it with --update-baseline`);
  if (baselineInHistory(root)) {
    const at = lastHolder(root) || baselineCommit(root, 'HEAD');
    throw new UsageError(`${BASELINE_FILE} existed in an ancestor commit (last held by commit ${at.slice(0, 12)}; see \`git log --diff-filter=D -- ${BASELINE_FILE}\`): restore that baseline instead of recording a new one, which would forgive every finding it counted`);
  }
  if (isShallow(root)) throw new UsageError('this is a shallow clone: whether an ancestor held a baseline cannot be checked; fetch the full history first (`git fetch --unshallow`)');
  const view = headView(root);
  const pinned = idPattern(root, factoryRules(root), process.env, null);
  let id;
  let inferred = null;
  if (pinned.pinned) id = pinned.re.source;
  else {
    const first = suiteLint(root, { view, baselineIdPattern: null, budgetMs, useCache: false }).report;
    inferred = inferIdPattern(first.files.flatMap((f) => f.tests.map((t) => t.title)), DEFAULT_ID_RE);
    id = inferred.pattern;
  }
  const { report } = suiteLint(root, { view, baselineIdPattern: id, budgetMs, useCache: false });
  let hook = null;
  let hookProblem = null;
  let hookTodo = null;
  let hookWritten = [];
  try { hook = installHook(root, { activate }); } catch (e) { if (e instanceof HookError) { hookProblem = e.message; hookTodo = e.todo; hookWritten = e.written || []; } else throw e; }
  const counts = recount(report);
  // only a check committed with the baseline is recorded (a local hooks directory is not part of the repository)
  const b = makeBaseline({ counts, engine: ENGINE, createdFrom: head, idPattern: id, ...(hook && hook.committed ? { hook: { mode: hook.mode, path: hook.path } } : {}) });
  const abs = path.join(root, BASELINE_FILE);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, serialize(b));
  const n = Object.values(counts.totals).reduce((a, x) => a + x, 0);
  const files = Object.keys(counts.files).length;
  const toCommit = [BASELINE_FILE, ...(hook && hook.mode === 'githooks' ? ['.githooks/'] : []), ...(hook && hook.committed && hook.mode !== 'githooks' ? [hook.path, ...hook.extra] : []), ...hookWritten];
  out(`spec-lint: recorded ${BASELINE_FILE} from HEAD ${head.slice(0, 12)}: ${n} blocking finding(s) in ${files} file(s) (ruleset ${CURRENT_RULESET}); id pattern ${id === 'house-default' ? 'the house default' : id}${pinned.pinned ? ` (from ${pinned.source})` : inferred && id !== 'house-default' ? ` (inferred from ${inferred.matched} of ${inferred.of} titles)` : ''}; pre-commit check ${hook ? `${hook.mode} (${hook.path})` : 'not installed'}`);
  if (report.stepsSurface && report.stepsSurface.linked) out(`  Steps surface ${report.stepsSurface.version} ${report.stepsSurface.linked}, unverified: the lint cannot prove a linked build matches a published release`);
  if (hookProblem) err(three('hook', `the pre-commit check was not installed: ${hookProblem}`, hookTodo || 'fix the hooks setup as the message says and run `achilles-spec-lint --install-hook`; CI still checks every change'));
  if (!pinned.pinned) out(`  to pin another before you commit it: delete ${BASELINE_FILE} and run \`CIVITAS_TEST_ID_PATTERN='<pattern with the id in group 1>' npx achilles-spec-lint --init-baseline\` (the counts depend on the pattern, so the file is not edited by hand)`);
  for (const x of hook ? hook.notes : []) out(`  ${x}`);
  out(`Commit these alone as \`chore(test): compliance baseline\`, then commit your change:\n  git add ${[...new Set(toCommit)].join(' ')}\n  git commit -m "chore(test): compliance baseline"`);
  return { code: 0, report: { tool: 'achilles-spec-lint', mode: 'init-baseline', ok: true, baseline: BASELINE_FILE, createdFrom: head, idPattern: id, totals: counts.totals, files, hook, ...(hookProblem ? { hookProblem } : {}) } };
}

// ── --install-hook ────────────────────────────────────────────────────────

/** Exit 0 when the check is installed (also the committed script of a shared hooks path); a HookError (exit 2) otherwise. */
export function installHookCmd(root, { out, activate = [] }) {
  const hook = installHook(root, { activate });
  out(`spec-lint: pre-commit check ${hook.changed ? 'installed' : 'already installed'} (${hook.mode}: ${hook.path})`);
  for (const x of hook.notes) out(`  ${x}`);
  return { code: 0, report: { tool: 'achilles-spec-lint', mode: 'install-hook', ok: true, hook } };
}

// ── --update-baseline ─────────────────────────────────────────────────────

export function updateBaselineCmd(root, { out, err, upgrade, budgetMs }) {
  const text = readFile(path.join(root, BASELINE_FILE));
  if (text === null && existsSync(path.join(root, STRICT_FILE))) throw new UsageError(`${BASELINE_FILE} was retired (${STRICT_FILE}): there is no count to lower; every blocking finding fails`);
  if (text === null) throw new UsageError(`${BASELINE_FILE} does not exist: record one with --init-baseline`);
  const parsed = parseBaseline(text);
  if (parsed.problems) throw new UsageError(`${BASELINE_FILE} is not a valid baseline: ${parsed.problems.join('; ')}`);
  const renames = renamesSince(root, baselineCommit(root, 'HEAD'));
  const ref = remap(parsed.baseline, renames);
  const { report, cache } = suiteLint(root, { baselineIdPattern: ref.idPattern, budgetMs });
  const content = recount(report);
  const { next, lowered, increases } = updateBaseline(ref, content, { upgrade, engine: ENGINE });
  const after = serialize(next);
  const changed = after !== text;
  if (changed) writeFileSync(path.join(root, BASELINE_FILE), after);
  for (const v of increases) err(ratchetLine(v, 'file'));
  const moved = [...renames].filter(([a]) => parsed.baseline.files[a]).length;
  out(`spec-lint: ${changed ? 'updated' : 'left'} ${BASELINE_FILE}: ${lowered.length} count(s) lowered${moved ? `, ${moved} renamed file(s) carried` : ''}${upgrade ? `, ruleset ${next.ruleset}` : ''}${increases.length ? `; ${increases.length} count(s) above the baseline were not raised` : ''}; cache ${cache}; ${report.timing.ms} ms`);
  return { code: increases.length ? 1 : 0, report: { tool: 'achilles-spec-lint', mode: 'update-baseline', ok: !increases.length, changed, lowered, increases, ruleset: next.ruleset } };
}

// ── --retire-baseline ─────────────────────────────────────────────────────

/**
 * Retires the baseline once the suite at HEAD has no blocking finding: removes the baseline file and writes
 * the strict record (the id pattern and the pre-commit check the baseline pinned, the ruleset, the commit).
 * Exit 1 with the files that still have findings when the suite is not at zero.
 */
export function retireBaselineCmd(root, { out, err, budgetMs }) {
  const head = headCommit(root);
  if (!head) throw new UsageError('there is no commit yet: the baseline is retired from HEAD');
  if (existsSync(path.join(root, STRICT_FILE)) || lsIndex(root, STRICT_FILE)) throw new UsageError(`${STRICT_FILE} exists already: the baseline is retired`);
  const text = baselineAt(root, 'HEAD');
  if (text === null) throw new UsageError(`HEAD holds no ${BASELINE_FILE}: a baseline is retired from a recorded one (record it with --init-baseline first)`);
  if (readFile(path.join(root, BASELINE_FILE)) !== text) throw new UsageError(`${BASELINE_FILE} differs from HEAD: commit or restore it first; the retirement is read from HEAD`);
  const parsed = parseBaseline(text);
  if (parsed.problems) throw new UsageError(`${BASELINE_FILE} at HEAD is not valid: ${parsed.problems.join('; ')}`);
  const b = parsed.baseline;
  const { report } = suiteLint(root, { view: headView(root), baselineIdPattern: b.idPattern, budgetMs, useCache: false });
  const counts = recount(report);
  const n = blockingTotal(counts);
  if (n > 0) {
    const files = Object.entries(counts.files).filter(([, f]) => Object.keys(f.counts).length).map(([rel, f]) => `${rel} (${Object.values(f.counts).reduce((a, x) => a + x, 0)})`).sort();
    err(three('baseline', `HEAD ${head.slice(0, 12)} has ${n} blocking finding(s) in ${files.length} file(s): ${files.slice(0, 8).join(', ')}${files.length > 8 ? ', …' : ''}`, 'pay them down first (the refactor-suite workflow lowers the baseline spec by spec), then retire it: a baseline is retired at zero only'));
    out(`spec-lint: retire-baseline: not retired; ${n} blocking finding(s) left at HEAD`);
    return { code: 1, report: { tool: 'achilles-spec-lint', mode: 'retire-baseline', ok: false, retired: false, blocking: n, files } };
  }
  const record = { version: 1, strict: true, ruleset: CURRENT_RULESET, engine: ENGINE, retiredFrom: head, idPattern: b.idPattern, ...(b.hook ? { hook: b.hook } : {}) };
  const abs = path.join(root, STRICT_FILE);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, serializeStrict(record));
  rmSync(path.join(root, BASELINE_FILE), { force: true });
  out(`spec-lint: retired ${BASELINE_FILE} at HEAD ${head.slice(0, 12)} (no blocking finding in ${report.summary.files} file(s)); wrote ${STRICT_FILE}: from that commit on every blocking finding fails the pre-commit check and CI, touched or not; id pattern ${b.idPattern === 'house-default' ? 'the house default' : b.idPattern} kept`);
  out(`Commit the two files alone; CI names the change "protected input changed: needs the owner's review":\n  git add ${BASELINE_FILE} ${STRICT_FILE}\n  git commit -m "chore(test): retire compliance baseline at zero"`);
  return { code: 0, report: { tool: 'achilles-spec-lint', mode: 'retire-baseline', ok: true, retired: true, strict: STRICT_FILE, retiredFrom: head, idPattern: b.idPattern } };
}

// ── --ratchet / --pre-commit ──────────────────────────────────────────────

function check(root, { change, view, refRev, copyText, strictText = null, renames, where, budgetMs, ci = false, strictInputs, inputsNow }) {
  // a retired baseline at the reference: the project is held to zero, whatever a baseline file says
  const strictRefText = refRev ? strictAt(root, refRev) : null;
  const strictRef = strictRefText === null ? null : parseStrict(strictRefText);
  if (strictRef && strictRef.problems) throw new UsageError(`the record of the retired baseline ${where} (${STRICT_FILE}) is not valid: ${strictRef.problems.join('; ')}`);
  const strict = strictRef ? strictRef.record : null;
  // the reference: the baseline at the reference commit, or the last valid one before it when that copy is corrupt
  const refFound = refRev && !strict ? lastValidBaseline(root, refRev, (t) => parseBaseline(t)) : null;
  const ref = refFound ? parseBaseline(refFound.text) : null;
  if (ref && ref.problems) throw new UsageError(`the baseline ${where} is not valid, nor is any earlier copy: ${ref.problems.join('; ')}`);
  const parsedCopy = copyText === null ? null : parseBaseline(copyText);
  // the change's copy follows the same renames: a file moved without an update keeps its entry
  const copy = parsedCopy && parsedCopy.baseline ? { baseline: remap(parsedCopy.baseline, renames) } : parsedCopy;
  const strictCopy = strictText === null ? null : parseStrict(strictText);
  // strict counts every rule this Achilles blocks on: a rule a later release adds or promotes blocks at once
  const refB = strict ? zeroBaseline({ ...strict, ruleset: CURRENT_RULESET }) : ref ? remap(ref.baseline, renames) : null;
  // the change that retires the baseline: removes the file and records the retirement, nothing else
  const retiring = !strict && !!refB && !copy && !!strictCopy;
  const opted = !!(refB || copy || strictCopy);
  const pattern = refB ? refB.idPattern : copy && copy.baseline ? copy.baseline.idPattern : strictCopy && strictCopy.record ? strictCopy.record.idPattern : undefined;
  // the rule inputs come from the reference commit, never from the change being checked
  const inputs = refRev ? inputsAt(root, refRev) : null;
  const now = inputs ? inputsNow() : null;
  const inputChanges = inputs ? compareInputs(inputs, now) : [];
  // the Steps surface the change is judged against may not fall below, or move away from, the reference's pin
  const linkFiles = [];
  if (inputs && strictInputs) inputChanges.push(...surfaceChanges(root, refRev).map(({ files, ...c }) => { linkFiles.push(...(files || [])); return c; }));
  const unevaluated = inputs ? unevaluatedConfigs(now, inputs) : [];
  // a change of protected inputs alone passes, reported for the owner's review; mixed with test code it is refused
  if (retiring) inputChanges.push({ input: STRICT_FILE, detail: 'the compliance baseline is retired at zero blocking findings: from here every blocking finding fails, touched or not', weakens: false });
  const paths = inputs ? new Set([...inputPaths(inputs, now), ...PIN_FILES, ...linkFiles]) : new Set();
  const inputsOnly = inputChanges.length > 0 && [...change.files.keys()].every((f) => paths.has(f) || f === BASELINE_FILE || f === STRICT_FILE);
  const { report, cache } = suiteLint(root, { view, change, baselineIdPattern: opted ? pattern : undefined, budgetMs, useCache: !ci, inputs });
  const touched = report.findings.filter((f) => f.severity === 'blocking' && !f.waived && f.touched !== false);
  const copyRuleset = copy && copy.baseline ? copy.baseline.ruleset : null;
  const needRefContent = refB && (promotedBetween(refB.ruleset, CURRENT_RULESET).size > 0 || (copyRuleset && copyRuleset !== refB.ruleset));
  // rules newer than the reference's ruleset are held to the reference commit's own content, counted by this engine
  const refContent = needRefContent ? recount(suiteLint(root, { view: headView(root, refRev), baselineIdPattern: refB.idPattern, budgetMs, useCache: !ci, inputs }).report) : null;
  const r = refB ? ratchet(refB, recount(report, { filter: (f) => f.touched === false }), { refContent }) : { violations: [], notes: [] };
  const copyProblems = !opted ? [] : strict ? strictProblems(strict, copy, strictCopy) : retiring ? retireProblems(refB, strictCopy, recount(report), change) : strictCopy ? [{ kind: 'strict-unearned' }] : checkCopy(refB, copy, recount(report), { refContent });
  if (!strict && refB && copyRuleset && copyRuleset !== refB.ruleset) {
    const others = [...change.files.keys()].filter((f) => f !== BASELINE_FILE);
    if (others.length) copyProblems.push({ kind: 'upgrade-mixed', detail: `${refB.ruleset} to ${copyRuleset}`, files: others });
  }
  if (!refB && copy && refRev) {
    // a new baseline where an ancestor held one: a re-created baseline forgives what the old one counted
    if (isShallow(root)) throw new UsageError('this is a shallow clone and the change records a baseline: whether an ancestor held one cannot be checked; fetch the full history (`git fetch --unshallow`, or `fetch-depth: 0` in CI)');
    const at = baselineCommit(root, refRev);
    if (at) copyProblems.push({ kind: 'recreated', at });
  }
  const protectedFail = strictInputs && !inputsOnly ? inputChanges.filter((c) => c.weakens) : [];
  return { report, cache, touched, ratchet: r, copyProblems, opted, strict: !!strict, retiring, ref: refB, refAt: refFound ? refFound.at : null, refRev, inputChanges, unevaluated, protectedFail, review: strictInputs && inputsOnly };
}

/** A strict reference: the change keeps the record as it is and records no baseline. */
function strictProblems(strict, copy, strictCopy) {
  const out = [];
  if (copy) out.push({ kind: 'strict-rebaselined' });
  if (!strictCopy) out.push({ kind: 'strict-removed' });
  else if (strictCopy.problems) out.push(...strictCopy.problems.map((p) => ({ kind: 'strict-changed', detail: p })));
  else if (serializeStrict(strictCopy.record) !== serializeStrict(strict)) out.push({ kind: 'strict-changed', detail: 'the record of the retired baseline was changed' });
  return out;
}

/**
 * The change that retires the baseline: the suite it records has no blocking finding (touched or not), it
 * touches only the two files, and the record keeps the baseline's id pattern and pre-commit check under the
 * current ruleset.
 */
function retireProblems(refB, strictCopy, content, change) {
  if (strictCopy.problems) return strictCopy.problems.map((p) => ({ kind: 'retire-record', detail: p }));
  const out = [];
  const rec = strictCopy.record;
  const n = blockingTotal(content);
  if (n > 0) out.push({ kind: 'retire-not-zero', n, files: Object.keys(content.files).filter((f) => Object.keys(content.files[f].counts).length).sort() });
  const others = [...change.files.keys()].filter((f) => f !== BASELINE_FILE && f !== STRICT_FILE);
  if (others.length) out.push({ kind: 'retire-mixed', files: others });
  if (rec.idPattern !== refB.idPattern) out.push({ kind: 'retire-record', detail: `idPattern ${JSON.stringify(rec.idPattern)} is not the baseline's ${JSON.stringify(refB.idPattern)}` });
  if (JSON.stringify(rec.hook || null) !== JSON.stringify(refB.hook || null)) out.push({ kind: 'retire-record', detail: `the recorded pre-commit check ${JSON.stringify(rec.hook || null)} is not the baseline's ${JSON.stringify(refB.hook || null)}` });
  if (rec.ruleset !== CURRENT_RULESET) out.push({ kind: 'retire-record', detail: `a baseline is retired under the current ruleset ${CURRENT_RULESET}, not ${rec.ruleset}` });
  return out;
}

function printCheck(res, { out, err, mode, where, tag }) {
  for (const f of res.touched) err(lineOf(f));
  for (const v of res.ratchet.violations) err(ratchetLine(v, where, res.strict));
  for (const v of res.copyProblems) err(copyLine(v, where));
  for (const n of res.ratchet.notes) err(`[ratchet] note: ${n}`);
  for (const u of res.unevaluated) err(`[${tag}] note: ${unevaluatedLine(u)}`);
  if (res.ref && res.refAt && res.refAt !== res.refRev) err(`[baseline] note: compared with the last valid copy (${res.refAt})`);
  if (res.review) err(three(tag, `protected input changed: needs the owner's review: the change touches only rule inputs (${res.inputChanges.map((c) => `${c.input}: ${c.detail}, ${c.weakens ? 'weakens' : 'tightens'}`).join('; ')})`, 'the repository owner reviews and merges it deliberately (an admin merge until rulings exist); a change that mixes rule inputs with test code is refused', `${RULEBOOK}#tb-g2`));
  else for (const c of res.inputChanges) err(c.weakens && res.protectedFail.includes(c)
    ? three(tag, `protected input changed: ${c.input}: ${c.detail} (weakens)`, 'move the rule-input change into a change of its own, with no test code, for the repository owner to review and merge deliberately; the check reads the inputs of the base', `${RULEBOOK}#tb-g2`)
    : `[${tag}] protected input changed: ${c.input}: ${c.detail} (${c.weakens ? 'weakens' : 'tightens'})${c.weakens && tag === 'pre-commit' ? '; this commit is checked with the inputs of HEAD, and CI refuses it mixed with test code' : ''}`);
  const s = res.report.summary;
  const ss = res.report.stepsSurface;
  out(`spec-lint: ${mode}: ${ss && ss.linked ? `Steps surface ${ss.version} ${ss.linked}, unverified; ` : ""}${s.files} file(s), ${res.touched.length} blocking in touched code, ${s.legacy ?? 0} legacy; ${res.strict ? `strict (the baseline is retired ${where}): ${res.ratchet.violations.length} finding count(s) above zero in untouched code, ${res.copyProblems.length} record problem(s)` : res.opted ? `${res.ratchet.violations.length} ratchet violation(s), ${res.copyProblems.length} baseline-file problem(s) against the baseline ${where}${res.retiring ? '; the change retires the baseline' : ''}` : 'no compliance baseline (the ratchet starts with `achilles-spec-lint --init-baseline`)'}; ${res.inputChanges.length} protected input change(s) (${res.inputChanges.filter((c) => c.weakens).length} weakening, ${res.protectedFail.length} refused); cache ${res.cache}${res.cache === 'hit' ? '' : `; ${res.report.timing.ms} ms`}`);
}

const okOf = (res) => !res.touched.length && !res.ratchet.violations.length && !res.copyProblems.length && !res.protectedFail.length;

const jsonOf = (res, mode, extra = {}) => ({
  tool: 'achilles-spec-lint', mode, ok: okOf(res), baseline: res.opted ? { ruleset: res.ref ? res.ref.ruleset : null, ...(res.strict ? { strict: true } : {}), ...(res.retiring ? { retiring: true } : {}), violations: res.ratchet.violations, problems: res.copyProblems, notes: res.ratchet.notes } : null,
  protectedInputs: { changes: res.inputChanges, unevaluated: res.unevaluated }, ...(res.review ? { review: 'protected input changed: needs the owner\'s review' } : {}), cache: res.cache, lint: res.report, ...extra,
});

export function ratchetCmd(root, { out, err, base, ci, budgetMs }) {
  const change = baseChange(root, base);
  const mb = change.base;
  const where = `at the merge-base ${mb.slice(0, 12)}`;
  const res = check(root, {
    change, view: null, refRev: mb, copyText: readFile(path.join(root, BASELINE_FILE)), strictText: readFile(path.join(root, STRICT_FILE)),
    renames: renamesSince(root, baselineCommit(root, mb)), where, budgetMs, ci, strictInputs: true, inputsNow: () => inputsOnDisk(root),
  });
  printCheck(res, { out, err, mode: ci ? 'ci' : 'ratchet', where, tag: ci ? 'ci' : 'ratchet' });
  let extra = {};
  if (ci) {
    const d = ciDeltas(root, change, res, budgetMs);
    for (const t of d.deletedTests) err(`[ci] deleted test: ${t}`);
    for (const w of d.waiverDeltas) err(`[ci] waivers: ${w.file} ${w.rule} ${w.before} → ${w.after}`);
    out(`spec-lint: ci: ${d.deletedTests.length} deleted test(s), ${d.waiverDeltas.length} waiver change(s)`);
    extra = d;
  }
  return { code: okOf(res) ? 0 : 1, report: jsonOf(res, ci ? 'ci' : 'ratchet', extra) };
}

/** --ci: the tests the change deletes (ids, else file and title) and the waived findings per file and rule before and after. */
function ciDeltas(root, change, res, budgetMs) {
  const mb = change.base;
  const back = new Map([...renamesSince(root, mb)].map(([a, b]) => [b, a]));
  const old = [...change.files].filter(([, c]) => c.status !== 'A').map(([rel]) => ({ rel, was: back.get(rel) || rel }));
  if (!old.length) return { deletedTests: [], waiverDeltas: [] };
  const prefix = prefixOf(root);
  const blobs = catBlobs(root, old.map((o) => `${mb}:${prefix}${o.was}`));
  const contents = new Map(old.map((o) => [o.was, blobs.get(`${mb}:${prefix}${o.was}`)]).filter(([, t]) => typeof t === 'string'));
  if (!contents.size) return { deletedTests: [], waiverDeltas: [] };
  const then = lintProject({ root, paths: [...contents.keys()], contents, budgetMs, baselineIdPattern: res.ref ? res.ref.idPattern : undefined });
  const forward = new Map(old.map((o) => [o.was, o.rel]));
  const key = (rel, t) => t.id || `${rel} › ${t.title}`;
  const now = new Set([...res.report.facts].flatMap(([rel, f]) => f.tests.map((t) => key(rel, t))));
  const deletedTests = [...new Set(then.files.flatMap((f) => f.tests.map((t) => key(forward.get(f.path) || f.path, t))))].filter((k) => !now.has(k)).sort();
  const count = (findings, map) => { const m = new Map(); for (const f of findings) if (f.waived) { const k = `${map(f.file)}\0${f.rule}`; m.set(k, (m.get(k) || 0) + 1); } return m; };
  const before = count(then.findings, (p) => forward.get(p) || p);
  const rels = new Set(old.map((o) => o.rel));
  const after = count(res.report.findings.filter((f) => rels.has(f.file)), (p) => p);
  const waiverDeltas = [...new Set([...before.keys(), ...after.keys()])].sort().map((k) => { const [file, rule] = k.split('\0'); return { file, rule, before: before.get(k) || 0, after: after.get(k) || 0 }; }).filter((w) => w.before !== w.after);
  return { deletedTests, waiverDeltas };
}

export function preCommit(root, { out, err, budgetMs }) {
  try {
    const change = stagedChange(root);
    const head = headCommit(root);
    const res = check(root, {
      change, view: indexView(root), refRev: head ? 'HEAD' : null, copyText: baselineAt(root, ''), strictText: strictAt(root, ''),
      renames: head ? renamesSince(root, baselineCommit(root, 'HEAD'), { cached: true }) : new Map(), where: 'at HEAD', budgetMs,
      strictInputs: false, inputsNow: () => inputsAt(root, ''),
    });
    printCheck(res, { out, err, mode: 'pre-commit', where: 'at HEAD', tag: 'pre-commit' });
    return { code: okOf(res) ? 0 : 1, report: jsonOf(res, 'pre-commit') };
  } catch (e) {
    err(`achilles-pre-commit: warning: the test-baseline check could not run (${String(e && e.message ? e.message : e).split('\n')[0].slice(0, 300)}). The commit goes ahead; CI still checks it.\n→ Why/how: ${ANCHOR}`);
    return { code: 0, report: { tool: 'achilles-spec-lint', mode: 'pre-commit', ok: true, ranAs: 'fail-open', why: String(e && e.message ? e.message : e).split('\n')[0] } };
  }
}

export { ChangeError, HookError };
