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

const FAKE_ADB = `#!/usr/bin/env node
const fs = require('node:fs');
const e = process.env; const args = process.argv.slice(2);
let input = ''; try { input = fs.readFileSync(0, 'utf8'); } catch {}
fs.appendFileSync(e.FAKE_ADB_LOG, JSON.stringify({ args, input }) + '\\n');
const state = e.FAKE_ADB_STATE;
if (args[0] === 'devices') { process.stdout.write('List of devices attached\\n' + e.FAKE_ADB_DEVICES.split(',').filter(Boolean).map((d) => d + '\\tdevice').join('\\n') + '\\n'); process.exit(0); }
if (args.includes('wm') && args.includes('size')) { process.stdout.write('Physical size: 1080x2400\\n'); process.exit(0); }
if (args.includes('dumpsys')) { const locked = fs.readFileSync(state, 'utf8') === 'locked'; process.stdout.write('  isKeyguardShowing=' + locked + ' mDreamingLockscreen=false\\n'); process.exit(0); }
if (args.at(-1) === 'shell') { if (input.includes('input text ' + e.FAKE_ADB_PIN + '\\n')) fs.writeFileSync(state, 'unlocked'); process.exit(0); }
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
  return { root, run, calls, done: () => fs.rmSync(root, { recursive: true, force: true }) };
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
    const typed = calls.find((c) => c.input.includes('input text')).input;
    assert(/input swipe 540 1440 540 360 /.test(typed) && !/dismiss-keyguard/.test(typed), 'swipes up from mid-screen, clear of an under-display fingerprint reader');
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
