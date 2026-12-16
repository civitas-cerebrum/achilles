// achilles-device-unlock: a fake adb stands in for the device. It records every command line and every stdin it
// gets, and reports the keyguard as showing until the right PIN arrives on stdin. The checks: the PIN reaches the
// device on stdin only (never on a command line), is never printed, comes from the environment before .env, and a
// wrong or missing PIN, a missing device and several devices each fail with their own exit code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lockedFrom, readEnvFile, parseArgs } from '../../cli/device-unlock.mjs';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../cli/device-unlock.mjs');
const PIN = '482915';

// The device's state file: locked (the lock screen), pad (the PIN pad is showing) or unlocked. A swipe on the lock
// screen opens the pad (FAKE_ADB_PAD_AFTER=N: only from the Nth swipe on; FAKE_ADB_SWIPE_UNLOCKS=1: the swipe alone
// unlocks, as with no secure lock or a trusted face); a PIN typed while the pad is not showing is lost; the right PIN
// on the pad unlocks. `uiautomator dump` shows the pad's view ids while it is up (FAKE_ADB_NO_UIA=1: dump fails).
const FAKE_ADB = `#!/usr/bin/env node
const fs = require('node:fs');
const e = process.env; const args = process.argv.slice(2);
let input = ''; try { input = fs.readFileSync(0, 'utf8'); } catch {}
fs.appendFileSync(e.FAKE_ADB_LOG, JSON.stringify({ args, input }) + '\\n');
const state = e.FAKE_ADB_STATE;
const now = () => fs.readFileSync(state, 'utf8');
if (args[0] === 'devices') { process.stdout.write('List of devices attached\\n' + e.FAKE_ADB_DEVICES.split(',').filter(Boolean).map((d) => d + '\\tdevice').join('\\n') + '\\n'); process.exit(0); }
if (args.includes('wm') && args.includes('size')) { process.stdout.write('Physical size: 1080x2400\\n'); process.exit(0); }
if (args.includes('dumpsys')) { const locked = now() !== 'unlocked'; process.stdout.write('  isKeyguardShowing=' + locked + ' mDreamingLockscreen=false\\n'); process.exit(0); }
if (args.includes('uiautomator')) {
  fs.writeFileSync(state + '.uia', 'the UiAutomator2 session lost its UiAutomation connection');
  if (e.FAKE_ADB_NO_UIA) { process.stderr.write('ERROR: could not get idle state.\\n'); process.exit(1); }
  const pad = now() === 'pad' ? '<node resource-id="com.android.systemui:id/pinEntry" /><node resource-id="com.android.systemui:id/key1" text="1" />' : '<node resource-id="com.android.systemui:id/keyguard_clock_container" />';
  process.stdout.write('<?xml version="1.0"?><hierarchy rotation="0">' + pad + '</hierarchy>UI hierchary dumped to: /dev/tty\\n'); process.exit(0);
}
if (args.at(-1) === 'shell') {
  if (e.FAKE_ADB_SWIPE_FAIL && input.includes('input swipe')) { process.stderr.write('error: closed while typing ' + e.FAKE_ADB_PIN + '\\n'); process.exit(1); }
  for (const line of input.split('\\n')) {
    if (line.startsWith('input swipe') && now() === 'locked') {
      const n = Number(fs.existsSync(state + '.swipes') ? fs.readFileSync(state + '.swipes', 'utf8') : 0) + 1;
      fs.writeFileSync(state + '.swipes', String(n));
      if (e.FAKE_ADB_SWIPE_UNLOCKS) fs.writeFileSync(state, 'unlocked');
      else if (n >= Number(e.FAKE_ADB_PAD_AFTER || 1)) fs.writeFileSync(state, 'pad');
    }
    if (line.startsWith('input text ')) {
      if (now() === 'unlocked') fs.appendFileSync(state + '.launcher', line.slice(11) + '\\n'); // typed into the launcher
      else if (now() === 'pad' && line === 'input text ' + e.FAKE_ADB_PIN) fs.writeFileSync(state, 'unlocked');
    }
  }
  process.exit(0);
}
process.exit(1);
`;

function setup({ locked = true, devices = 'R58N123', envFile = `ANDROID_UNLOCK_PIN=${PIN}\n` } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'achilles-unlock-'));
  const adb = path.join(root, 'adb');
  fs.writeFileSync(adb, FAKE_ADB, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'state'), locked ? 'locked' : 'unlocked');
  if (envFile !== null) fs.writeFileSync(path.join(root, '.env'), envFile);
  const env = { PATH: process.env.PATH, ADB: adb, FAKE_ADB_LOG: path.join(root, 'log'), FAKE_ADB_STATE: path.join(root, 'state'), FAKE_ADB_DEVICES: devices, FAKE_ADB_PIN: PIN, CLAUDE_PROJECT_DIR: root };
  const run = (args = [], extra = {}) => spawnSync(process.execPath, [CLI, ...args], { cwd: root, env: { ...env, ...extra }, encoding: 'utf8' });
  const calls = () => fs.existsSync(env.FAKE_ADB_LOG) ? fs.readFileSync(env.FAKE_ADB_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  const entries = () => calls().filter((c) => /input text /.test(c.input)).length;
  return { root, run, calls, entries, done: () => fs.rmSync(root, { recursive: true, force: true }) };
}
const posix = { skip: process.platform === 'win32' && 'the fake adb is a POSIX script' };

test('a locked device is unlocked with the PIN from .env, sent on stdin only and never printed', posix, () => {
  const t = setup();
  try {
    const r = t.run(['--json']);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { ok: true, message: 'R58N123 unlocked.', serial: 'R58N123', locked: false, unlocked: true });
    const calls = t.calls();
    assert(calls.every((c) => !c.args.join(' ').includes(PIN)), 'the PIN is on no adb command line');
    assert(calls.some((c) => c.input.includes(`input text ${PIN}`)), 'the PIN reached the device on stdin');
    const swipe = calls.find((c) => c.input.includes('input swipe')).input;
    assert(/input swipe 540 1440 540 360 /.test(swipe) && calls.every((c) => !/dismiss-keyguard/.test(c.input)), 'swipes up from mid-screen, clear of an under-display fingerprint reader');
    assert.equal(t.entries(), 1, 'one PIN entry');
    assert(!r.stdout.includes(PIN) && !r.stderr.includes(PIN), 'the PIN is never printed');
  } finally { t.done(); }
});

test('the environment wins over .env, and --var names another variable', posix, () => {
  const t = setup({ envFile: 'ANDROID_UNLOCK_PIN=000000\n' });
  try {
    assert.equal(t.run([], { ANDROID_UNLOCK_PIN: PIN }).status, 0, 'environment value used');
    fs.writeFileSync(path.join(t.root, 'state'), 'locked');
    fs.writeFileSync(path.join(t.root, '.env'), `PIXEL_PIN="${PIN}"\n`);
    assert.equal(t.run(['--var', 'PIXEL_PIN']).status, 0, '--var reads the named variable from .env');
    fs.writeFileSync(path.join(t.root, 'state'), 'locked');
    fs.writeFileSync(path.join(t.root, '.env'), `ANDROID_UNLOCK_PIN=${PIN}\n`);
    assert.equal(t.run([], { ANDROID_UNLOCK_PIN: '' }).status, 0, 'an exported empty variable falls through to .env');
    // no ADB, no ANDROID_HOME: the SDK's default folder under HOME is found
    const sdk = process.platform === 'darwin' ? 'Library/Android/sdk' : 'Android/Sdk';
    if (process.platform !== 'win32') {
      fs.mkdirSync(path.join(t.root, sdk, 'platform-tools'), { recursive: true });
      fs.copyFileSync(path.join(t.root, 'adb'), path.join(t.root, sdk, 'platform-tools', 'adb'));
      fs.chmodSync(path.join(t.root, sdk, 'platform-tools', 'adb'), 0o755);
      fs.writeFileSync(path.join(t.root, 'state'), 'locked');
      assert.equal(t.run([], { ADB: '', HOME: t.root }).status, 0, 'adb found in the default SDK folder');
    }
  } finally { t.done(); }
});

test('an unlocked device is left alone; --check reports the state without a PIN', posix, () => {
  const t = setup({ locked: false, envFile: null });
  try {
    const r = t.run();
    assert.equal(r.status, 0); assert.match(r.stdout, /was not locked/);
    assert(!t.calls().some((c) => c.input), 'nothing typed on an unlocked device');
    fs.writeFileSync(path.join(t.root, 'state'), 'locked');
    const c = t.run(['--check']);
    assert.equal(c.status, 1); assert.match(c.stdout, /is locked/);
  } finally { t.done(); }
});

test('a wrong PIN, a missing PIN, no device and two devices each fail plainly', posix, () => {
  let t = setup({ envFile: 'ANDROID_UNLOCK_PIN=111111\n' });
  try { const r = t.run(); assert.equal(r.status, 1); assert.match(r.stderr, /still locked/); assert(!r.stderr.includes('111111')); } finally { t.done(); }
  t = setup({ envFile: null });
  try { const r = t.run(); assert.equal(r.status, 3); assert.match(r.stderr, /ANDROID_UNLOCK_PIN is not set/); } finally { t.done(); }
  t = setup({ devices: '' });
  try { const r = t.run(); assert.equal(r.status, 3); assert.match(r.stderr, /No Android device/); } finally { t.done(); }
  t = setup({ devices: 'A1,B2' });
  try {
    const r = t.run(); assert.equal(r.status, 3); assert.match(r.stderr, /2 devices/);
    assert.equal(t.run(['--serial', 'B2']).status, 0, '--serial picks one');
  } finally { t.done(); }
});

test('run through a symlink, as npx runs node_modules/.bin, it still unlocks', posix, () => {
  const t = setup();
  try {
    const link = path.join(t.root, 'achilles-device-unlock'); fs.symlinkSync(CLI, link);
    const r = spawnSync(process.execPath, [link], { cwd: t.root, env: { PATH: process.env.PATH, ADB: path.join(t.root, 'adb'), FAKE_ADB_LOG: path.join(t.root, 'log'), FAKE_ADB_STATE: path.join(t.root, 'state'), FAKE_ADB_DEVICES: 'R58N123', FAKE_ADB_PIN: PIN, CLAUDE_PROJECT_DIR: t.root }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /unlocked/);
  } finally { t.done(); }
});

test('parsing: lock flags, .env lines and arguments', () => {
  assert.equal(lockedFrom('isKeyguardShowing=false mDreamingLockscreen=true'), true);
  assert.equal(lockedFrom('isKeyguardShowing=false mDreamingLockscreen=false'), false);
  assert.equal(lockedFrom('nothing here'), null);
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'achilles-env-')), '.env');
  fs.writeFileSync(f, `# c\nexport A_PIN='1234'\nB_PIN=5678 # note\nC_PIN="9012"\n`);
  assert.deepEqual(['A_PIN', 'B_PIN', 'C_PIN', 'D_PIN'].map((n) => readEnvFile(f, n)), ['1234', '5678', '9012', undefined]);
  assert.throws(() => parseArgs(['--var', 'lower']), /UPPER_CASE/);
  assert.throws(() => parseArgs(['--serial']), /needs a value/);
  assert.throws(() => parseArgs(['--nope']), /unknown argument/);
});

test('a wrong PIN is typed exactly once, never retried (each try is a failed attempt toward the lockout)', posix, () => {
  const t = setup({ envFile: 'ANDROID_UNLOCK_PIN=111111\n' });
  try {
    const r = t.run();
    assert.equal(r.status, 1, r.stderr); assert.match(r.stderr, /still locked/);
    assert.equal(t.entries(), 1, 'one PIN entry');
  } finally { t.done(); }
});

test('the PIN pad not showing after the first swipe: the swipe is retried, the PIN is typed once', posix, () => {
  const t = setup();
  try {
    const r = t.run([], { FAKE_ADB_PAD_AFTER: '2' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(t.calls().filter((c) => /input swipe /.test(c.input)).length, 2, 'two swipes');
    assert.equal(t.entries(), 1, 'one PIN entry, made on the pad');
  } finally { t.done(); }
});

test('when the pad cannot be read (uiautomator fails), the PIN is still typed once only', posix, () => {
  const t = setup({ envFile: 'ANDROID_UNLOCK_PIN=111111\n' });
  try {
    const r = t.run([], { FAKE_ADB_NO_UIA: '1' });
    assert.equal(r.status, 1);
    assert.equal(t.entries(), 1);
  } finally { t.done(); }
});

test('a swipe that unlocks on its own types no PIN, so nothing goes into the launcher', posix, () => {
  const t = setup();
  try {
    const r = t.run(['--json'], { FAKE_ADB_SWIPE_UNLOCKS: '1' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).unlocked, true);
    assert.equal(t.entries(), 0, 'no PIN typed');
    assert(t.calls().every((c) => !c.input.includes(PIN) && !c.args.join(' ').includes(PIN)), 'the PIN never left the command');
    assert(!fs.existsSync(path.join(t.root, 'state.launcher')), 'nothing typed into the launcher');
  } finally { t.done(); }
});

// The documented fixture hook (platform-steps.md §"Fixture options") is run as written, with execFileSync stubbed:
// it must call the local command (npx --no-install: the name is not on npm, so plain npx could fetch a stranger's
// package) and pass --serial only with a value, since a bare --serial is a usage error (exit 2).
test('the documented onSessionStarted recipe runs: --no-install, and --serial only when ANDROID_SERIAL is set', async () => {
  const doc = fs.readFileSync(path.resolve(path.dirname(CLI), '../skills/platform-testing/references/platform-steps.md'), 'utf8');
  const block = [...doc.matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]).find((b) => b.includes('achilles-device-unlock'));
  assert(block, 'the recipe is in platform-steps.md');
  const body = /onSessionStarted: async \(\) => \{\n([\s\S]*?)\n\s*\},\n/.exec(block)?.[1];
  assert(body, 'the recipe has an onSessionStarted body');
  const AsyncFunction = (async () => {}).constructor;
  for (const serial of [undefined, '', 'R58N123']) {
    const calls = [];
    const env = serial === undefined ? {} : { ANDROID_SERIAL: serial };
    await new AsyncFunction('execFileSync', 'process', body)((file, args, opts) => calls.push({ file, args, opts }), { env });
    assert.equal(calls.length, 1, `one call (ANDROID_SERIAL=${serial})`);
    const [{ file, args }] = calls;
    assert.equal(file, 'npx');
    assert.deepEqual(args.slice(0, 2), ['--no-install', 'achilles-device-unlock']);
    assert(args.includes('--no-ui-dump'), 'the hook runs during the session: no uiautomator dump');
    const o = parseArgs(args.slice(2)); // throws on a bare --serial, as the command would exit 2
    assert.equal(o.serial, serial ? serial : null, `ANDROID_SERIAL=${serial}`);
    // the hook runs while the Appium session holds the device's one UiAutomation connection: the recipe's call must
    // not run uiautomator, which would take that connection from UiAutomator2
    const t = setup();
    try {
      const r = t.run(args.slice(2), serial === undefined ? {} : { ANDROID_SERIAL: serial });
      assert.equal(r.status, 0, r.stderr);
      assert(!fs.existsSync(path.join(t.root, 'state.uia')), 'no uiautomator dump during the session');
      assert.equal(t.entries(), 1, 'one PIN entry');
    } finally { t.done(); }
  }
});

test('--no-ui-dump: one swipe, no uiautomator, the PIN typed once; a swipe-unlock still types nothing', posix, () => {
  let t = setup({ envFile: 'ANDROID_UNLOCK_PIN=111111\n' });
  try {
    const r = t.run(['--no-ui-dump']);
    assert.equal(r.status, 1);
    assert.equal(t.entries(), 1);
    assert.equal(t.calls().filter((c) => /input swipe /.test(c.input)).length, 1, 'one swipe');
    assert(!t.calls().some((c) => c.args.includes('uiautomator')), 'no uiautomator call');
  } finally { t.done(); }
  t = setup();
  try {
    const r = t.run(['--no-ui-dump'], { FAKE_ADB_SWIPE_UNLOCKS: '1' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(t.entries(), 0);
  } finally { t.done(); }
});

test('an exported but empty ANDROID_SERIAL is ignored, like an empty PIN variable', posix, () => {
  const t = setup();
  try {
    const r = t.run([], { ANDROID_SERIAL: '' });
    assert.equal(r.status, 0, r.stderr);
  } finally { t.done(); }
});

test('every documented call of an Achilles command runs the local one (npx --no-install)', () => {
  const r = spawnSync('git', ['grep', '-nE', String.raw`npx (achilles-|compliance-refactor)|'npx', \['(achilles-|compliance-refactor)`, '--', '*.md', '*.html', 'agents', 'skills', 'docs', ':!CHANGELOG.md'], { cwd: path.resolve(path.dirname(CLI), '..'), encoding: 'utf8' });
  assert.equal(r.stdout, '', `bare npx calls:\n${r.stdout}`);
});

test('a failed swipe is an environment failure: exit 3, no PIN typed, the PIN masked in what adb said', posix, () => {
  const t = setup();
  try {
    const r = t.run([], { FAKE_ADB_SWIPE_FAIL: '1' });
    assert.equal(r.status, 3, r.stderr);
    assert.equal(t.entries(), 0);
    assert.match(r.stderr, /Swiping to the PIN pad/);
    assert(!r.stderr.includes(PIN), 'the PIN is masked');
  } finally { t.done(); }
});

test('lock state: only a dreaming flag that is false says nothing about the keyguard (unknown, not unlocked)', () => {
  assert.equal(lockedFrom('mDreamingLockscreen=false'), null);
  assert.equal(lockedFrom('mDreamingLockscreen=true'), true);
  assert.equal(lockedFrom('isKeyguardShowing=false mDreamingLockscreen=false'), false);
});
