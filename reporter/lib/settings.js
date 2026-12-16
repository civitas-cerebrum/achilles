'use strict';
// settings.js — the archive settings, read one way by the reporter and by the hook's archive backstop
// (claude-code/lib/archive-run.mjs): a reporter option first, then the environment variable, then the default.
// A value given but not readable falls back to the default and comes back with a note saying so; it never
// switches a safeguard off (maxMb: 'x' once disabled the size budget) and never throws.

const DEFAULTS = { retain: 5, maxMb: 512, archive: 'failures' };

/** A whole number of runs, 0 or more (0 turns archiving off). */
function parseRetain(v) {
  const n = typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : v;
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}

/** Megabytes of traces and videos a run may archive in total, 0 or more. */
function parseMaxMb(v) {
  const n = typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** 'failures' or 'all', in any case. */
function parseArchiveMode(v) {
  const m = typeof v === 'string' ? v.trim().toLowerCase() : undefined;
  return m === 'failures' || m === 'all' ? m : undefined;
}

const SPECS = {
  retain: { envName: 'ACHILLES_ARTIFACT_RETAIN', parse: parseRetain, expected: 'a whole number of runs, 0 or more' },
  maxMb: { envName: 'ACHILLES_ARTIFACT_MAX_MB', parse: parseMaxMb, expected: 'a number of megabytes, 0 or more' },
  archive: { envName: 'ACHILLES_ARCHIVE', parse: parseArchiveMode, expected: "'failures' or 'all'" },
};

function shown(raw) {
  try { return typeof raw === 'string' ? JSON.stringify(raw.slice(0, 40)) : String(raw); } catch { return 'the value given'; }
}

/**
 * One setting: `{ value, note }`. `options` are the reporter's options (the hook passes none); `env` the environment.
 * `note` is set only when a value was given and could not be read.
 */
function setting(name, options, env) {
  const { envName, parse, expected } = SPECS[name];
  const fallback = DEFAULTS[name];
  const fromOption = !!options && options[name] !== undefined;
  const fromEnv = !fromOption && !!env && env[envName] !== undefined && env[envName] !== '';
  if (!fromOption && !fromEnv) return { value: fallback };
  const raw = fromOption ? options[name] : env[envName];
  let value;
  try { value = parse(raw); } catch { value = undefined; }
  if (value !== undefined) return { value };
  return { value: fallback, note: `${fromOption ? `reporter option ${name}` : envName} ${shown(raw)} is not ${expected}; using the default (${fallback})` };
}

module.exports = { DEFAULTS, parseRetain, parseMaxMb, parseArchiveMode, setting };
