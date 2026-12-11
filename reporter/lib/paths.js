'use strict';
// paths.js — project root and artifact-path resolution.
//
// The reporter receives the RESOLVED config, so `outputDir` and the reporter
// output paths are read rather than guessed. `config.rootDir` is the common
// root of the test directories, NOT the project root, so it is deliberately
// not used as an anchor: the anchor is the config file's directory, then the
// nearest enclosing git work tree.

const fs = require('node:fs');
const path = require('node:path');

/** Project root: nearest git work tree above the config, else the config dir. */
function projectRoot(config, cwd) {
  const start = (config && config.configFile) ? path.dirname(config.configFile) : (cwd || process.cwd());
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return path.resolve(start);
    dir = up;
  }
}

/** Relative POSIX path under `root`, or null when the path escapes the root. */
function relToRoot(root, target) {
  const rel = path.relative(root, path.resolve(root, target));
  if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

function reporterEntries(config) {
  const list = (config && config.reporter) || [];
  return Array.isArray(list) ? list : [];
}

function reporterOptions(config, name) {
  for (const entry of reporterEntries(config)) {
    const id = Array.isArray(entry) ? entry[0] : entry;
    const opts = Array.isArray(entry) ? entry[1] : undefined;
    if (typeof id === 'string' && (id === name || id.endsWith(`/${name}`))) return opts || {};
  }
  return null;
}

/**
 * The set of paths a run writes, in the same shape the archiver hook derives by
 * grepping the config — but resolved rather than grepped, so a computed
 * `outputDir` lands here too. Non-existent paths, paths outside the project
 * root, and paths nested inside another candidate are dropped, mirroring the
 * hook's candidate rules so the two agree on what "this run's artifacts" means.
 */
function resolveCandidates(config, root, env) {
  const e = env || process.env;
  const anchor = (config && config.configFile) ? path.dirname(config.configFile) : root;
  const out = [];

  const add = (abs, kind, resolvedFrom) => {
    if (!abs) return;
    const rel = relToRoot(root, abs);
    if (!rel) return;
    if (!fs.existsSync(path.join(root, rel))) return;
    for (const existing of out) {
      if (existing.path === rel) return;
      if (rel.startsWith(`${existing.path}/`)) return;
    }
    out.push({ path: rel, kind, resolvedFrom });
  };

  for (const project of (config && config.projects) || []) {
    if (project && project.outputDir) {
      add(project.outputDir, 'outputDir', `config:projects[${project.name || ''}].outputDir`);
    }
  }

  // Report locations as Playwright resolves them: an environment variable before the config's option, so a run
  // that redirects its reports is never charged with a report an earlier run left in the checkout.
  const html = reporterOptions(config, 'html');
  if (html) {
    const where = htmlReportFolder(html, anchor, e);
    add(where.path, 'htmlReport', where.from);
  }

  for (const name of ['json', 'junit']) {
    const opts = reporterOptions(config, name);
    const where = opts && reportFile(name, opts, anchor, e);
    if (where) add(where.path, `${name}Report`, where.from);
  }

  return out;
}

/** An environment variable naming a path, resolved against the working directory as Playwright does. */
function fromEnv(e, name) {
  return e[name] ? { path: path.resolve(process.cwd(), e[name]), from: `env:${name}` } : null;
}

/**
 * The html report's folder: PLAYWRIGHT_HTML_OUTPUT_DIR or PLAYWRIGHT_HTML_REPORT, else the reporter's
 * `outputFolder` (from the config's directory), else `playwright-report` beside the nearest package.json.
 */
function htmlReportFolder(opts, anchor, e) {
  const env = fromEnv(e, 'PLAYWRIGHT_HTML_OUTPUT_DIR') || fromEnv(e, 'PLAYWRIGHT_HTML_REPORT');
  if (env) return env;
  if (opts.outputFolder) return { path: path.resolve(anchor, opts.outputFolder), from: 'config:reporter.html.outputFolder' };
  let dir = path.resolve(anchor);
  for (;;) {
    if (fs.existsSync(path.join(dir, 'package.json'))) break;
    const up = path.dirname(dir);
    if (up === dir) { dir = process.cwd(); break; }
    dir = up;
  }
  return { path: path.join(dir, 'playwright-report'), from: 'default' };
}

/**
 * The file a json or junit reporter writes: PLAYWRIGHT_<NAME>_OUTPUT_FILE, else the reporter's `outputFile`, else
 * PLAYWRIGHT_<NAME>_OUTPUT_NAME in PLAYWRIGHT_<NAME>_OUTPUT_DIR (or the reporter's `outputDir`, or the config's
 * directory). Null when the reporter writes to the console.
 */
function reportFile(name, opts, anchor, e) {
  const N = name.toUpperCase();
  const file = fromEnv(e, `PLAYWRIGHT_${N}_OUTPUT_FILE`);
  if (file) return file;
  if (opts.outputFile) return { path: path.resolve(anchor, opts.outputFile), from: `config:reporter.${name}.outputFile` };
  const fileName = e[`PLAYWRIGHT_${N}_OUTPUT_NAME`] || opts.fileName;
  if (!fileName) return null;
  const dir = fromEnv(e, `PLAYWRIGHT_${N}_OUTPUT_DIR`) || (opts.outputDir ? { path: path.resolve(anchor, opts.outputDir) } : { path: anchor });
  return { path: path.resolve(dir.path, fileName), from: e[`PLAYWRIGHT_${N}_OUTPUT_NAME`] ? `env:PLAYWRIGHT_${N}_OUTPUT_NAME` : `config:reporter.${name}.fileName` };
}

/** Size/count/newest-mtime for one path (mtime in whole seconds, like stat(1)). */
function statPath(root, rel) {
  let files = 0;
  let bytes = 0;
  let newest = 0;
  const visit = (abs) => {
    let st;
    try { st = fs.lstatSync(abs); } catch { return; }
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      let entries = [];
      try { entries = fs.readdirSync(abs); } catch { return; }
      for (const name of entries) visit(path.join(abs, name));
      return;
    }
    if (!st.isFile()) return;
    files += 1;
    bytes += st.size;
    const secs = Math.floor(st.mtimeMs / 1000);
    if (secs > newest) newest = secs;
  };
  visit(path.join(root, rel));
  return { files, bytes, newestMtime: newest };
}

/**
 * Per-path stats plus the aggregate. Per-path is what the archiver hook checks:
 * it resolves its own candidate set by grepping the config, which can be a
 * SUBSET of what the reporter resolved (a computed `outputDir` is invisible to
 * a grep). Comparing path by path lets the hook confirm that everything IT can
 * see is already covered, instead of demanding the two sets be identical.
 */
function statCandidates(root, candidates) {
  const byPath = {};
  let files = 0;
  let bytes = 0;
  let newest = 0;
  for (const c of candidates) {
    const stats = statPath(root, c.path);
    byPath[c.path] = stats;
    files += stats.files;
    bytes += stats.bytes;
    if (stats.newestMtime > newest) newest = stats.newestMtime;
  }
  return { files, bytes, newestMtime: newest, byPath };
}

module.exports = { projectRoot, relToRoot, resolveCandidates, statPath, statCandidates, reporterOptions, htmlReportFolder, reportFile };
