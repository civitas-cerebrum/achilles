#!/usr/bin/env node
// The mod builder's deterministic half: the profile file, its checks, and the build. No AI involved.
// The interview (skills/build-mod) fills the profile through these commands.
//
//   init <profile>                      start an empty profile
//   status <profile> [--topic <id>]     interview progress: per topic what is answered, what to ask next (JSON)
//   set <profile> <path> <json|text>    record one answer (validated against the field table before it is saved)
//   unset <profile> <path>              remove one answer
//   rule <profile> --who <name> --text <ruling> [--topic <id>] [--date <YYYY-MM-DD>] [--quote <their words>] [--rule <rule id>]
//                                       log a decision made in the session; --rule cites it where that rule is stated
//   open <profile> --text <question> | --close <n>      park a question nobody could answer yet, or close one
//   check <profile>                     is the profile complete and consistent, with no open question? (exit 2 when not)
//   machine <profile>                   read-only: installed plugins and marketplaces, setting names in ~/.config/*/env
//                                       (never values); proposes mod.replaces and mod.legacyEnv in the profile's shape
//   preview <profile>                   list the files a build would write, without writing
//   build <profile> --out <dir>         render the mods
//   verify <dir>                        check a built folder: tokens, JSON, links, skills, the engine's own tests
//   fields [--topic <id>]               the field table as a question guide (markdown)
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { FIELDS, TOPICS } from './lib/fields.mjs';
import { describe, empty, field, get, load, save, set, status, validate } from './lib/profile.mjs';
import { build, render, verify } from './lib/build.mjs';
import { machine } from './lib/machine.mjs';

const [command, ...rest] = process.argv.slice(2);
const { values: opt, positionals: args } = parseArgs({
  args: rest, allowPositionals: true,
  options: { out: { type: 'string' }, topic: { type: 'string' }, who: { type: 'string' }, text: { type: 'string' }, date: { type: 'string' }, close: { type: 'string' }, quote: { type: 'string' }, rule: { type: 'string' }, 'no-tests': { type: 'boolean' }, force: { type: 'boolean' } },
});
const print = (v) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
const need = (v, usage) => { if (!v) throw new Error(`usage: mod-builder ${usage}`); return v; };
const today = () => new Date().toISOString().slice(0, 10);
const open = (file) => { if (!existsSync(file)) throw new Error(`${file} does not exist; start one with: mod-builder init ${file}`); return load(file); };

// A value typed on the command line: JSON when it parses, text otherwise.
function parseValue(raw, f) {
  if (raw === '-') raw = readFileSync(0, 'utf8').trim();
  if (f?.type === 'string') { try { const v = JSON.parse(raw); return typeof v === 'string' ? v : raw; } catch { return raw; } }
  try { return JSON.parse(raw); } catch { return raw; }
}

const commands = {
  init() {
    const file = need(args[0], 'init <profile>');
    if (existsSync(file) && !opt.force) throw new Error(`${file} exists; --force replaces it`);
    save(file, empty());
    print({ created: resolve(file), next: status(empty()).next });
  },

  status() {
    const s = status(open(need(args[0], 'status <profile>')));
    if (!opt.topic) return print({ ready: s.ready, next: s.next, open: s.open, topics: s.topics.map(({ id, title, answered, required, done, problems, questions }) => ({ id, title, answered: `${answered}/${required}`, done, problems, questions })) });
    const t = s.topics.find((x) => x.id === opt.topic);
    if (!t) throw new Error(`No topic "${opt.topic}". Topics: ${TOPICS.map(([id]) => id).join(', ')}`);
    print(t);
  },

  set() {
    const [file, path, ...raw] = args;
    need(file && path && raw.length, 'set <profile> <path> <json|text>   (a value of "-" reads stdin)');
    const f = field(path);
    const root = FIELDS.find((x) => path.startsWith(`${x.path}.`) || path.startsWith(`${x.path}[`));
    if (!f && !root) throw new Error(`"${path}" is not a profile field. See: mod-builder fields`);
    const profile = open(file);
    const before = validate(profile).problems;
    let value = parseValue(raw.join(' '), f);
    let samples;
    if (f?.normalize) {
      try { ({ value, samples } = f.normalize(value)); } catch (err) { print({ saved: false, path, problems: [`${path}: ${err.message}`], expected: describe(f) }); process.exitCode = 2; return; }
    }
    set(profile, path, value);
    const introduced = validate(profile).problems.filter((m) => !before.includes(m) && m.startsWith((f ?? root).path));
    if (introduced.length) { print({ saved: false, path, problems: introduced, expected: describe(f ?? root) }); process.exitCode = 2; return; }
    save(file, profile);
    const s = status(profile);
    print({ saved: true, path, value: get(profile, path), ...(samples ? { matches: samples } : {}), next: s.next, ready: s.ready });
  },

  unset() {
    const [file, path] = args;
    need(file && path, 'unset <profile> <path>');
    const profile = open(file);
    set(profile, path, undefined);
    save(file, profile);
    print({ removed: path });
  },

  rule() {
    const file = need(args[0], 'rule <profile> --who <name> --text <ruling> [--topic <id>] [--date <YYYY-MM-DD>]');
    need(opt.who && opt.text, 'rule <profile> --who <name> --text <ruling>');
    const profile = open(file);
    profile.rulings = [...(profile.rulings ?? []), { date: opt.date ?? today(), who: opt.who, topic: opt.topic ?? null, text: opt.text, ...(opt.quote ? { quote: opt.quote } : {}), ...(opt.rule ? { rule: opt.rule } : {}) }];
    save(file, profile);
    print({ rulings: profile.rulings.length });
  },

  open() {
    const file = need(args[0], 'open <profile> --text <question> | --close <n>');
    const profile = open(file);
    profile.open ??= [];
    if (opt.close) profile.open.splice(Number(opt.close) - 1, 1);
    else profile.open.push({ text: need(opt.text, 'open <profile> --text <question>'), topic: opt.topic ?? null, since: today() });
    save(file, profile);
    print({ open: profile.open });
  },

  check() {
    const v = validate(open(need(args[0], 'check <profile>')));
    print({ ok: v.ok, missing: v.missing.map((f) => ({ path: f.path, topic: f.topic, ask: f.ask })), problems: v.problems, questions: v.questions });
    if (!v.ok) process.exitCode = 2;
  },

  machine() {
    print(machine(open(need(args[0], 'machine <profile>'))));
  },

  preview() {
    const { context: c, files } = render(open(need(args[0], 'preview <profile>')));
    print({ mods: { qa: c.hasQa ? c.qaName : null, dev: c.hasDev ? c.devName : null }, files: Object.keys(files).sort() });
  },

  build() {
    const file = need(args[0], 'build <profile> --out <dir>');
    const out = resolve(need(opt.out, 'build <profile> --out <dir>'));
    const profile = open(file);
    const result = build(profile, out, { base: dirname(resolve(file)) });
    const v = verify(out, { runTests: !opt['no-tests'] });
    print({ ...result, verified: v.ok, checks: v.checks, problems: v.problems, open: profile.open ?? [] });
    if (!v.ok) process.exitCode = 2;
  },

  verify() {
    const v = verify(resolve(need(args[0], 'verify <dir>')), { runTests: !opt['no-tests'] });
    print(v);
    if (!v.ok) process.exitCode = 2;
  },

  fields() {
    const topics = TOPICS.filter(([id]) => !opt.topic || id === opt.topic);
    const out = topics.flatMap(([id, title, about]) => [
      `## ${title} (\`${id}\`)`, '', about, '',
      '| Field | Needed | Ask | Look first | Becomes |', '| --- | --- | --- | --- | --- |',
      ...FIELDS.filter((f) => f.topic === id).map((f) => `| \`${f.path}\`<br>${describe(f).replace(/\|/g, '\\|')} | ${f.required === true ? 'yes' : typeof f.required === 'function' ? 'when it applies' : 'optional'} | ${f.ask} | ${f.discover ?? ''} | ${f.lands} |`), '',
    ]);
    print(out.join('\n'));
  },
};

const run = commands[command];
if (!run) {
  console.error(`Unknown command "${command ?? ''}". Commands: ${Object.keys(commands).join(', ')}`);
  process.exit(1);
}
try { run(); } catch (err) { console.error(err.message); process.exit(1); }
