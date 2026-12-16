#!/usr/bin/env node
// device-unlock.mjs — unlock a locked Android test device with the PIN from the project's .env.
//
//   npx --no-install achilles-device-unlock [--serial <id>] [--var <ENV_NAME>] [--env-file <path>] [--no-ui-dump] [--check] [--json]
//
// --no-ui-dump: never run `uiautomator dump` to look for the PIN pad. Use it while an Appium session is up (the
// fixture's onSessionStarted): Android allows one UiAutomation client, and a dump can take it from UiAutomator2.
//
// A real phone locks itself when idle, and a locked phone blocks every platform run and inspection. This talks to
// the device over adb, not through Appium, so the PIN never passes through a WebDriver request (Appium logs request
// bodies). It is the one unlock both a run (the fixture's session.onSessionStarted) and an inspection (before
// `wdio session open`) call.
//
// The PIN:
//   - comes from the environment variable the app context names (default ANDROID_UNLOCK_PIN): process.env first,
//     else the project's .env file (--env-file, default <project root>/.env);
//   - reaches the device on adb's stdin, never on a command line (process lists show arguments);
//   - is never printed: every message this prints has it masked.
//
// Device: --serial, else $ANDROID_SERIAL, else the only connected device. adb: $ADB, else
// $ANDROID_HOME/platform-tools/adb (or $ANDROID_SDK_ROOT, or the SDK's default folder), else adb on PATH.
//
// Exit codes: 0 unlocked (or was not locked) · 1 still locked after entering the PIN · 2 usage error ·
// 3 missing adb, device or PIN (or adb could not swipe). --check only reports the lock state (0 unlocked, 1 locked) and needs no PIN.
// iOS passcodes cannot be entered by automation; this is Android only.
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectRoot } from './lib/project-root.mjs';

const USAGE = 'usage: achilles-device-unlock [--serial <id>] [--var <ENV_NAME>] [--env-file <path>] [--no-ui-dump] [--check] [--json]';

export function parseArgs(argv) {
  const o = { serial: null, varName: 'ANDROID_UNLOCK_PIN', envFile: null, check: false, json: false, uiDump: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => { const v = argv[++i]; if (v === undefined || v.startsWith('--')) throw new UsageError(`${a} needs a value`); return v; };
    if (a === '--serial') o.serial = val();
    else if (a === '--var') { o.varName = val(); if (!/^[A-Z][A-Z0-9_]*$/.test(o.varName)) throw new UsageError(`--var takes an UPPER_CASE variable name, not "${o.varName}"`); }
    else if (a === '--env-file') o.envFile = val();
    else if (a === '--check') o.check = true;
    else if (a === '--no-ui-dump') o.uiDump = false;
    else if (a === '--json') o.json = true;
    else if (a === '-h' || a === '--help') o.help = true;
    else throw new UsageError(`unknown argument ${a}`);
  }
  return o;
}
class UsageError extends Error {}

// KEY=VALUE lines, optional `export `, single or double quotes, # comments; enough for a .env, no dependency.
export function readEnvFile(file, name) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return undefined; }
  for (const raw of text.split(/\r?\n/)) {
    const m = raw.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m || m[1] !== name) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    else v = v.replace(/\s+#.*$/, '');
    return v;
  }
  return undefined;
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function adbPath(env) {
  if (env.ADB) return env.ADB;
  // then the SDK's default install folder (Android Studio), so a shell without ANDROID_HOME still finds it
  const defaults = process.platform === 'darwin' ? [path.join(env.HOME ?? '', 'Library/Android/sdk')]
    : process.platform === 'win32' ? [path.join(env.LOCALAPPDATA ?? '', 'Android', 'Sdk')]
    : [path.join(env.HOME ?? '', 'Android/Sdk')];
  for (const home of [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, ...defaults]) {
    if (!home) continue;
    const p = path.join(home, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb');
    if (fs.existsSync(p)) return p;
  }
  return 'adb';
}

// Lock state from the window manager: the keyguard is showing, or the device dreams over the lock screen.
export function lockedFrom(dumpsys) {
  const flags = [...String(dumpsys).matchAll(/\b(isKeyguardShowing|mDreamingLockscreen|mKeyguardShowing|mShowingLockscreen)=(true|false)\b/g)];
  if (!flags.length) return null;
  if (flags.some((m) => m[2] === 'true')) return true;
  // mDreamingLockscreen=false only says the device is not dreaming, nothing about the keyguard: unknown, not unlocked
  return flags.some((m) => m[1] !== 'mDreamingLockscreen') ? false : null;
}

export function deviceUnlock({ argv = [], env = process.env, root = projectRoot(), run = spawnSync } = {}) {
  const o = parseArgs(argv);
  const adb = adbPath(env);
  const adbRun = (args, input) => run(adb, args, { encoding: 'utf8', input, timeout: 20_000 });
  const fail = (code, message, extra = {}) => ({ code, message, ...extra });

  const listed = adbRun(['devices']);
  if (listed.error || listed.status !== 0) return fail(3, `adb is not available (${listed.error?.code ?? `exit ${listed.status}`}); set ANDROID_HOME or ADB.`);
  const attached = String(listed.stdout).split('\n').slice(1).map((l) => l.trim().split(/\s+/)).filter((p) => p[1] === 'device').map((p) => p[0]);
  // an exported but empty ANDROID_SERIAL counts as unset
  const serial = o.serial || env.ANDROID_SERIAL || (attached.length === 1 ? attached[0] : null);
  if (!serial) return fail(3, attached.length ? `${attached.length} devices are connected; name one with --serial or ANDROID_SERIAL.` : 'No Android device is connected.');
  if (!attached.includes(serial)) return fail(3, `Device ${serial} is not connected (or not authorised for adb).`);

  const state = () => { const r = adbRun(['-s', serial, 'shell', 'dumpsys', 'window']); return r.status === 0 ? lockedFrom(r.stdout) : null; };
  const before = state();
  if (before === null) return fail(3, `Could not read the lock state of ${serial}.`, { serial });
  if (o.check) return { code: before ? 1 : 0, message: before ? `${serial} is locked.` : `${serial} is unlocked.`, serial, locked: before };
  if (!before) return { code: 0, message: `${serial} was not locked.`, serial, locked: false, unlocked: false };

  // an exported but empty variable (VAR= in a shell) falls through to .env
  const pin = env[o.varName] || readEnvFile(o.envFile ? path.resolve(root, o.envFile) : path.join(root, '.env'), o.varName);
  if (!pin) return fail(3, `${serial} is locked and ${o.varName} is not set (environment or ${o.envFile ?? '.env'}).`, { serial, locked: true });
  if (!/^[0-9]{4,16}$/.test(pin)) return fail(3, `${o.varName} must be the device's numeric PIN (4–16 digits).`, { serial, locked: true });

  // Wake the screen and swipe up to the PIN pad. The swipe starts mid-screen: a phone with an under-display
  // fingerprint reader shows it just above the bottom bar, and a touch there (or `wm dismiss-keyguard`) opens the
  // fingerprint prompt instead of the PIN pad.
  const size = String(adbRun(['-s', serial, 'shell', 'wm', 'size']).stdout ?? '').match(/(\d+)x(\d+)\s*$/m);
  const [w, h] = size ? [Number(size[1]), Number(size[2])] : [1080, 2400];
  const x = Math.round(w / 2); const from = Math.round(h * 0.6); const to = Math.round(h * 0.15);
  const mask = (s) => String(s ?? '').split(pin).join('••••');
  const shell = (script) => adbRun(['-s', serial, 'shell'], script);
  // polls the lock state for up to `ms`; false as soon as the device is unlocked
  const lockedAfter = (ms) => { let locked = true; for (let i = 0; i * 300 < ms && locked; i++) { sleep(300); locked = state() !== false; } return locked; };
  const unlocked = (message) => ({ code: 0, message, serial, locked: false, unlocked: true });

  // The swipe is retried when the pad did not come up (nothing typed yet, so nothing lost). The PIN is typed at most
  // once: a second entry of a wrong PIN is a second failed attempt toward the device's lockout.
  // Without the pad probe (--no-ui-dump) there is one swipe with the longer wait, then the PIN once.
  let pad = null;
  for (const wait of o.uiDump ? [1000, 2000] : [2000]) {
    const swiped = shell(`input keyevent KEYCODE_WAKEUP\nsleep 0.6\ninput swipe ${x} ${from} ${x} ${to} 250\nexit\n`);
    if (swiped.status !== 0) return fail(3, `Swiping to the PIN pad on ${serial} failed: ${mask(swiped.stderr).trim().slice(0, 200)}`, { serial, locked: true });
    // the swipe alone may unlock (no secure lock, a trusted place or face): then no PIN is typed, so none can go
    // into the launcher
    if (!lockedAfter(wait)) return unlocked(`${serial} unlocked (no PIN needed).`);
    if (!o.uiDump) break;
    // best effort: AOSP keyguard ids; an OEM pad, an animating screen or a failed dump reads as not-shown or unknown
    pad = pinPadShowing(adbRun(['-s', serial, 'shell', 'uiautomator', 'dump', '/dev/tty']));
    if (pad === null && wait < 2000) sleep(2000 - wait); // the screen cannot be read: give the pad the longer wait
    if (pad !== false) break; // the pad is up, or the screen cannot be read: type once
  }
  if (state() === false) return unlocked(`${serial} unlocked (no PIN needed).`);
  const typed = shell(`input text ${pin}\nsleep 0.3\ninput keyevent KEYCODE_ENTER\nexit\n`);
  if (typed.status !== 0) return fail(1, `Entering the PIN on ${serial} failed: ${mask(typed.stderr).trim().slice(0, 200)}`, { serial, locked: true });
  if (lockedAfter(3000)) {
    const why = pad === false ? ' (the PIN pad did not appear after two swipes)' : '; check the PIN';
    return fail(1, `${serial} is still locked after entering ${o.varName} once${why}.`, { serial, locked: true });
  }
  return unlocked(`${serial} unlocked.`);
}

// Whether a `uiautomator dump` shows the keyguard's PIN pad: true, false, or null when the screen could not be read.
export function pinPadShowing(dump) {
  const xml = String(dump?.stdout ?? '');
  if (dump?.status !== 0 || !xml.includes('<hierarchy')) return null;
  return /resource-id="com\.android\.systemui:id\/(pinEntry|pin_pad|keyguard_pin_view|key[0-9]|digit_text|pinEntryView)"/.test(xml);
}

// through npx the script runs from a node_modules/.bin symlink: compare real paths, as the other commands do
const isMain = () => { try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } };
if (isMain()) {
  let r;
  try {
    const argv = process.argv.slice(2);
    if (argv.includes('-h') || argv.includes('--help')) { console.log(USAGE); process.exit(0); }
    r = deviceUnlock({ argv });
  } catch (e) {
    if (e instanceof UsageError) { console.error(`${e.message}\n${USAGE}`); process.exit(2); }
    throw e;
  }
  const json = process.argv.includes('--json');
  const { code, ...rest } = r;
  if (json) console.log(JSON.stringify({ ok: code === 0, ...rest }));
  // --check is a report: its answer goes to stdout either way; otherwise a failure goes to stderr
  else (code === 0 || process.argv.includes('--check') ? console.log : console.error)(r.message);
  process.exit(code);
}
