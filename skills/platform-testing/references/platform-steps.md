# Platform steps: the API surface for native app tests

The one file that holds the platform API of `@civitas-cerebrum/element-interactions` 0.4.0 and `@civitas-cerebrum/element-repository` 0.3.5. Every other skill and reference points here instead of repeating a signature.

**element-interactions 0.4.0 and element-repository 0.3.5 (or later) are required; both are published.** A project with element-interactions below 0.4.0 or element-repository below 0.3.5 is at cascade level A for platform ([`../../achilles-orchestrator/references/cascade.md`](../../achilles-orchestrator/references/cascade.md) §"Platform projects"). The signatures below follow the published surface; the installed typings win over this file where they differ, and the difference is reported as a framework gap ([`../../achilles-orchestrator/references/framework-gap.md`](../../achilles-orchestrator/references/framework-gap.md)). The web Steps API is unchanged and lives in [`../../achilles-orchestrator/references/api-reference.md`](../../achilles-orchestrator/references/api-reference.md); shared steps keep the names and argument order documented there on every platform.

Read this file in full before writing a platform spec, a platform fixture or a platform page-repository entry. Never write a platform step, option or selector key from memory.

## Platforms and driver families

```ts
export type Platform = 'web' | 'android' | 'ios' | 'macos' | 'windows';
export type DriverFamily = 'playwright' | 'appium';
export const PLATFORMS: readonly Platform[];
export function isPlatformName(value: unknown): value is Platform;
export function familyOf(platform: Platform): DriverFamily; // web -> playwright, rest -> appium
```

`Platform` is the only platform vocabulary. `mobile`, `native`, `selenium` and `appium` are never platform values. `macos` and `windows` are declared but not implemented yet: a session start on either throws `Error('Platform "<p>" is declared but not implemented yet.')`.

## Fixture options

Platform runs use the same `baseFixture` as web runs. Two options select and open the platform session:

```ts
import type { Platform } from '@civitas-cerebrum/element-repository';

export interface ServerOptions {
  protocol?: 'http' | 'https';
  hostname?: string;
  port?: number;
  path?: string;        // Appium base path, e.g. '/wd/hub'
  user?: string;
  key?: string;
}

export interface SessionStartContext {
  platform: Platform;
  capabilities: Record<string, unknown>; // exactly the JSON file content
  server: ServerOptions;
}

export interface SessionProvider {
  start(context: SessionStartContext): Promise<WebdriverIO.Browser>;
  stop(driver: WebdriverIO.Browser): Promise<void>;
}

export interface SessionOptions {
  capabilities?: string;                 // PATH to a JSON file. Default: process.env.E2E_CAPABILITIES
  server?: string | ServerOptions;       // URL (with base path) or object. Default: process.env.APPIUM_URL ?? 'http://127.0.0.1:4723'
  provider?: SessionProvider;            // default: the built-in Appium provider
  reset?: 'relaunch' | 'none';           // between tests. Default 'relaunch'
  onSessionStarted?: (driver: WebdriverIO.Browser) => Promise<void>;
}

// added to the existing BaseFixtureOptions
platform?: Platform;        // default: process.env.E2E_PLATFORM ?? 'web'; an unknown value throws
session?: SessionOptions;   // used only when familyOf(platform) === 'appium'
```

Rules:

- `capabilities` is always a file path. An inline object is not accepted.
- The library sends exactly the file's content. It adds, defaults and rewrites nothing. The file must contain `platformName`; if it disagrees with `platform` (case-insensitive), the run fails before a session opens and the message names both.
- The app under test comes from the file: `appium:bundleId` (ios, macos), `appium:appPackage` (android), `appium:app` otherwise. Steps that take an optional `appId` default to it.
- Credentials: `APPIUM_USER` / `APPIUM_KEY` fill `server.user` / `server.key` when not given. They are never read from the capabilities file.
- The session is worker-scoped; `reset: 'relaunch'` terminates and re-activates the app under test between tests.

The scaffolded fixture for a platform project:

```ts
// tests/platform/fixtures/base.ts
import { test as base, expect } from '@playwright/test';
import { baseFixture } from '@civitas-cerebrum/element-interactions';

export const test = baseFixture(base, 'tests/platform/page-repository.json', {
  timeout: 30000,
  // platform and session default to E2E_PLATFORM, E2E_CAPABILITIES and APPIUM_URL.
  // session: { reset: 'relaunch' },
});
export { expect };
```

An Android device with a screen-lock PIN adds one hook. It runs once when the session is up; the relaunch before each
test then brings the app forward. The unlock is Achilles' `achilles-device-unlock`: it reads the PIN from the
variable the app context names (default `ANDROID_UNLOCK_PIN`, from the environment or the git-ignored `.env`) and
types it over adb, so the PIN is never in the capabilities file, the fixture, a WebDriver request or the Appium log:

```ts
import { execFileSync } from 'node:child_process';

export const test = baseFixture(base, 'tests/platform/page-repository.json', {
  session: {
    onSessionStarted: async () => {
      const serial = process.env.ANDROID_SERIAL;
      // --no-ui-dump: the session's UiAutomator2 holds the device's one UiAutomation connection; a dump would take it
      execFileSync('npx', ['--no-install', 'achilles-device-unlock', '--no-ui-dump', ...(serial ? ['--serial', serial] : [])], { stdio: 'inherit' });
    },
  },
});
```

The unlock variable is the project's own and is read by that command, not by the library: it does not select a
platform, device or server, so the list below stays complete.

A project that already has `tests/e2e/page-repository.json` passes that path instead; there is one page repository per project. The fixture carries no capability, no server URL and no app id.

## Environment variables

| Variable | Meaning |
|---|---|
| `E2E_PLATFORM` | `web` (default) \| `android` \| `ios` \| `macos` \| `windows` |
| `E2E_CAPABILITIES` | Path to the capabilities JSON file |
| `APPIUM_URL` | Full server URL including base path |
| `APPIUM_USER`, `APPIUM_KEY` | Optional credentials for a remote or cloud server |

This is the complete list. No other variable selects platform, device or server. Unprefixed `PLATFORM` and `CAPABILITIES` are not read: shells set them for their own purposes, and nothing ambient may change a web run. An unknown `E2E_PLATFORM` value throws.

## Fixture values

| Fixture | Platforms | Notes |
|---|---|---|
| `steps` | every platform | The Steps API; shared steps plus the platform steps below |
| `repo` | every platform | Built with `{ platform }` as its active platform |
| `interactions` | every platform | Raw interactions |
| `contextStore` | every platform | Per-test key-value store |
| `page` | `web` only | Playwright page |
| `driver` | appium family only | `WebdriverIO.Browser`; requesting it on `web` throws `PlatformNotSupportedError('driver', 'web')` |

## Step semantics

- Shared steps keep their names and `(elementName, pageName, ...)` argument order on every platform.
- Every element step, the platform gestures included, takes an optional trailing options object: its own options merged with `StepOptions` (element selection `strategy`, `index`, `text`, `attribute`, `value`, and the per-call `timeout`), as the existing steps do ([`../../achilles-orchestrator/references/api-reference.md`](../../achilles-orchestrator/references/api-reference.md)).
- A web-only step called on an appium-family platform throws `PlatformNotSupportedError(<stepName>, <platform>)`. A platform-only step called on `web` throws the same. A platform step one platform cannot do (`pressBack` on ios) throws the same.
- Web-only steps, as designed for element-interactions 0.4.0 (confirm against the installed package's `PlatformNotSupportedError` behaviour before relying on the list): URL steps, tabs, cookies, storage, network waits, HTML and CSS reads, file upload, `selectDropdown`, `hover` and `rightClick`. The `hover` step throws on a platform run even though the `hover` primitive exists on the `Element` interface (§"Element primitives").
- Nothing warns and continues. A skipped action is a thrown error, never a log line and a green test.
- Every `verify*` step and matcher polls until its timeout in both families. A platform assertion never reads once.

The error class is defined once, in element-repository, and re-exported by element-interactions, so `instanceof` works across both packages:

```ts
export class PlatformNotSupportedError extends Error {
  readonly method: string;
  readonly platform: Platform;
  constructor(method: string, platform: Platform);
  // message: `"<method>" is not supported on platform "<platform>".`
}
```

A spec that must run on several platforms and hits a step one of them cannot do takes a platform branch with a stated reason (see [`../SKILL.md`](../SKILL.md) §"Platform divergence"); it never catches `PlatformNotSupportedError` to keep going.

## Platform steps

Names are fixed; all return `Promise<void>` unless noted.

```ts
import type {
  SwipeDirection, SwipeOptions, ScrollIntoViewOptions,
  LongPressOptions, TapAtOptions, PinchOptions,
} from '@civitas-cerebrum/element-repository';
import type { StepOptions } from '@civitas-cerebrum/element-interactions';

type VerifyOptions = { timeout?: number; errorMessage?: string };

// App
steps.launchApp(appId?: string)
steps.activateApp(appId?: string)
steps.terminateApp(appId?: string)
steps.backgroundApp(seconds: number)
steps.resetApp()                                   // terminate + activate the app under test
steps.installApp(appPath: string)
steps.removeApp(appId: string)
steps.openDeepLink(url: string, appId?: string)

// Gestures on an element (each delegates to the element primitive of the same name)
steps.swipe(elementName, pageName, direction: SwipeDirection, options?: SwipeOptions & StepOptions)
steps.scrollIntoView(elementName, pageName, options?: ScrollIntoViewOptions & StepOptions)   // existing step, gains direction
steps.scrollUntilFound(elementName, pageName, options?: ScrollIntoViewOptions & StepOptions)
steps.longPress(elementName, pageName, options?: LongPressOptions & StepOptions)
steps.pinch(elementName, pageName, options?: PinchOptions & StepOptions)
steps.zoom(elementName, pageName, options?: PinchOptions & StepOptions)

// Gestures on the screen
steps.swipeScreen(direction: SwipeDirection, options?: SwipeOptions)
steps.tapAt(x: number, y: number)                  // screen coordinates

// Device
steps.pressBack()                                  // android only
steps.hideKeyboard()
steps.setOrientation(orientation: 'portrait' | 'landscape')
steps.acceptAlert()
steps.dismissAlert()
steps.setPermission(permission: string, state: 'grant' | 'deny' | 'reset')

// Contexts
steps.getContexts(): Promise<string[]>
steps.switchContext(name: string)                  // 'NATIVE_APP' or a 'WEBVIEW_*' name

// Assertions (polling)
steps.verifyAppInForeground(appId?: string, options?: VerifyOptions)
steps.verifyOrientation(orientation: 'portrait' | 'landscape', options?: VerifyOptions)
steps.verifyKeyboardShown(options?: VerifyOptions & { negated?: boolean })   // negated: true asserts it is hidden
steps.verifyContext(name: string, options?: VerifyOptions)

// Extraction
steps.getPageSource(): Promise<string>
```

The element gestures are also on the fluent chain, after any strategy selector:

```ts
await steps.on('orderRow', 'OrdersPage').nth(2).swipe('left');
await steps.on('orderRow', 'OrdersPage').longPress({ duration: 1500 });
await steps.on('photo', 'GalleryPage').zoom({ scale: 2 });
await steps.on('photo', 'GalleryPage').pinch();
await steps.on('map', 'StorePage').tapAt({ x: 40, y: 40 });   // offset from the element's top-left
await steps.on('lastRow', 'OrdersPage').scrollIntoView({ direction: 'down' });
```

Direction and option types (`SwipeDirection`, `SwipeOptions`, `ScrollIntoViewOptions`, `LongPressOptions`, `TapAtOptions`, `PinchOptions`) are defined once, in element-repository; a spec that needs one imports it from there and never redefines it.

Usage notes that follow from the semantics:

- The element gestures (`swipe`, `scrollIntoView`, `longPress`, `tapAt`, `pinch`, `zoom`) call the repository element's own primitive (§"Element primitives"); element-interactions never re-implements them.
- `scrollUntilFound` is the step for lazy lists. Give the direction; never check `exists` first and scroll after.
- `steps.verifyKeyboardShown()` asserts the keyboard is up; `steps.verifyKeyboardShown({ negated: true })` asserts it is down, as `negated` does on every other verification.
- `steps.tapAt(x, y)` taps screen coordinates and is a last resort: it breaks across device classes and orientations. Prefer an element step.
- `acceptAlert` / `dismissAlert` act on a system or app alert that is on screen; neither is called "just in case" (see [`../SKILL.md`](../SKILL.md) §"Permissions and system alerts").
- `setPermission` sets a permission state before a scenario starts. It is the arrange step for a "permission already granted / denied" branch, not a substitute for testing the prompt.

## Page repository: one page name per platform

One file may hold the same page name once per platform:

```json
{ "pages": [
  { "name": "LoginPage", "platform": "web",     "elements": [ { "elementName": "submit", "selector": { "css": "button[type=submit]" } } ] },
  { "name": "LoginPage", "platform": "android", "elements": [ { "elementName": "submit", "selector": { "accessibility id": "login-submit" } } ] },
  { "name": "LoginPage", "platform": "ios",     "elements": [ { "elementName": "submit", "selector": { "accessibility id": "login-submit" } } ] }
] }
```

- `platform` missing means `web`. Element names for one logical element are identical across platforms, so one spec addresses `submit` on `LoginPage` everywhere.
- Existing flags (`provisional`, `list`, `fallback`) keep their meaning.
- Selector keys on platform pages: `accessibility id`, `id`, `xpath`, `class name`, `uiautomator`, `predicate`, `class chain`, `text`, plus the enhanced `role` + `name`.
- `id` on a platform page is the resource-id on android and the `name` lookup on ios. Never CSS.
- Lookup: with an active platform set, the repository uses the page whose `name` matches and whose `platform` (default `web`) equals the active platform. No such page throws `ElementRepository: page '<name>' has no entry for platform '<active>'. Available: <list>.` Two repository instances with different active platforms work side by side.

Mapping an inspection selector to a repository selector: [`../../achilles-orchestrator/references/platform-inspection-protocol.md`](../../achilles-orchestrator/references/platform-inspection-protocol.md) §"Selectors and the page repository". Preference order: [`../../achilles-orchestrator/references/selector-evidence.md`](../../achilles-orchestrator/references/selector-evidence.md) §"Selector mapping and preference".

## Element primitives

The `Element` interface in element-repository carries the per-element primitives on every platform.

Existing and unchanged: `click`, `fill`, `clear`, `check`, `uncheck`, `hover`, `doubleClick`, `pressSequentially`, `dragTo`, `waitFor`, `isVisible`, `isEnabled`, `isChecked`, `exists`, `textContent`, `getAttribute`, `inputValue`, `boundingBox`, `screenshot`, `count`, `all`, `first`, `nth`, `scrollIntoView(options?: ScrollIntoViewOptions)` (`{ direction?, timeout? }`), `swipe(direction: SwipeDirection, options?: SwipeOptions)` (`{ distance?, timeout? }`).

New:

```ts
longPress(options?: LongPressOptions): Promise<Element>;  // { duration?, timeout? }; duration ms, default 1000
tapAt(offset: { x: number; y: number }, options?: TapAtOptions): Promise<Element>; // px from the element's top-left
pinch(options?: PinchOptions): Promise<Element>;          // { scale?, timeout? }; scale in (0,1), default 0.5
zoom(options?: PinchOptions): Promise<Element>;           // scale > 1, default 2
rawText(): Promise<string>;                               // the text without trimming
```

- The four gestures return the element itself, like every other interaction, so they chain.
- On platform elements all four use W3C pointer actions.
- On web elements `longPress` and `tapAt` use the mouse; `pinch` and `zoom` throw `PlatformNotSupportedError('pinch' | 'zoom', 'web')`.
- Platform `first()` / `nth(i)` index for real; `filter()` throws `PlatformNotSupportedError` when it cannot be honoured.
- Text on ios reads `label`, then `value` (`value` first for a text input); `textContent()`, the `text` selector strategy and text lookups follow the same rule.
- `ElementChain` gains `scrollIntoView(options?)`, `swipe(direction, options?)` and the four gestures as chain steps.

## Captioned recording

The screen recording of a device test is captioned from the steps' start times
([`../../evidence-capture/references/evidence-video.md`](../../evidence-capture/references/evidence-video.md)
§"Device recordings"). A fixture extension records each test, gives it a `caption(text)` to call at the start
of every ticket step (it holds the step for the caption's reading time, as a storyboard video does, so the
recording itself gives every step time to be read), and attaches the recording and its captioned copy. It extends the scaffolded platform fixture
(`tests/platform/fixtures/base.ts`, whose `test` carries the `driver` fixture), for example as
`tests/platform/fixtures/captioned.ts` that the specs import `test` from:

```ts
// tests/platform/fixtures/captioned.ts
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test as base } from './base';
export { expect } from './base';

type Recorder = { startRecordingScreen(o: { timeLimit: number }): Promise<unknown>; stopRecordingScreen(): Promise<string> };

// a caption's reading time, as achilles-video and achilles-caption count it: 400 ms + 400 ms a word, at least 2 s
const readingMs = (text: string) => Math.max(2000, 400 + text.split(/\s+/).filter(Boolean).length * 400);
// a step's result held on screen before the next caption (or the stop) replaces it: achilles-video's settle (1.2 s)
// plus an Android screen transition (about 0.3 s), which an Appium call can return before; achilles-watch looks at a
// step 400 ms before the next caption, so the result is on screen for over a second by then
const RESULT_MS = 1500;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
// the verdict the closing card states first, from the test's recorded result (never from Expected and Actual reading
// alike): a test.fail() sentinel (expectedStatus failed) reports its defect reproduced, or not reproduced once it passes
const verdictOf = (status: string | undefined, expectedStatus: string | undefined) =>
  !status ? undefined : status === 'skipped' ? 'skipped' : status === 'interrupted' ? 'blocked'
    : expectedStatus === 'failed' ? (status === 'passed' ? 'not-reproduced' : 'reproduced')
    : status === 'passed' ? 'passed' : 'failed';

export const test = base.extend<{ caption: (text: string) => Promise<void> }>({
  caption: [async ({ driver }, use, testInfo) => {
    const rec = driver as unknown as Recorder;
    await rec.startRecordingScreen({ timeLimit: 1800 });
    const t0 = Date.now();
    const steps: { caption: string; atMs: number }[] = [];
    await use(async (text) => {
      // the step before's result, under its own caption, before this caption replaces it
      if (steps.length) await sleep(RESULT_MS);
      steps.push({ caption: text, atMs: Date.now() - t0 });
      // the caption alone on the screen it describes for its reading time, before the step acts
      await sleep(readingMs(text));
    });
    // the last step's result, under its caption, before the recording stops
    if (steps.length) await sleep(RESULT_MS);
    const dir = mkdtempSync(join(tmpdir(), 'rec-'));
    const mp4 = join(dir, 'recording.mp4');
    // a still screen sends no frames, so the file can end before the stop; achilles-caption holds the last frame to endMs
    const endMs = Date.now() - t0;
    writeFileSync(mp4, Buffer.from(await rec.stopRecordingScreen(), 'base64'));
    await testInfo.attach('recording', { path: mp4, contentType: 'video/mp4' });
    if (!steps.length) return;
    const ann = (type: string) => testInfo.annotations.find((a) => a.type === type)?.description;
    // the error's first non-empty line (achilles-caption strips its colour codes)
    const failure = (testInfo.error?.message ?? '').split('\n').find((l) => l.trim()) ?? 'failed';
    const verdict = verdictOf(testInfo.status, testInfo.expectedStatus);
    const actual = verdict === 'passed' ? (ann('actual') ?? 'as expected')
      : verdict === 'reproduced' ? (ann('actual') ?? failure)
      : verdict === 'not-reproduced' ? 'the known defect did not occur: the sentinel passed'
      : verdict === 'skipped' ? 'skipped' : failure;
    writeFileSync(join(dir, 'captions.json'), JSON.stringify({
      title: testInfo.title, steps, endMs,
      // a failed run stopped at its last captioned step: achilles-watch accepts that one frame not matching its caption
      closing: { expected: ann('expected') ?? 'see the test title', actual, verdict, ...(verdict === 'failed' ? { failedStep: steps.length } : {}) },
    }));
    try {
      execFileSync('npx', ['--no-install', 'achilles-caption', mp4, join(dir, 'captions.json')], { stdio: 'pipe' });
      // a step whose result reached the screen just before the next caption: a warning, the run is still ok
      const late = JSON.parse(readFileSync(join(dir, 'recording.captions.json'), 'utf8')).lateResults ?? [];
      for (const x of late) testInfo.annotations.push({ type: 'caption-warning', description: x.warning });
    } catch (e) {
      // exit 1: written, but a check failed (a step with no time on screen, footage changed); exit 2: nothing written.
      // The test's own result stands; the evidence problem is noted, and whatever was written is still attached.
      const stderr = String((e as { stderr?: Buffer }).stderr ?? '').trim();
      testInfo.annotations.push({ type: 'caption-warning', description: stderr.slice(0, 500) || 'achilles-caption failed' });
    }
    for (const [name, file, contentType] of [['recording-captioned', 'recording.captioned.mp4', 'video/mp4'], ['recording-captions', 'recording.vtt', 'text/vtt'], ['recording-captions-manifest', 'recording.captions.json', 'application/json']]) {
      if (existsSync(join(dir, file))) await testInfo.attach(name, { path: join(dir, file), contentType });
    }
  }, { auto: true }],
});
```

In the spec, `await caption('Step 2: open the basket and tap Checkout')` comes right before that step's
actions, in the ticket's words. The recording shows the full flow, from the app as a user starts it through every
step to the outcome, never only the end state: a test that opens the result screen and looks at it fails
`achilles-caption`'s `fullFlow` check (evidence-video.md §"The full flow, from a clean start"). The captions are the test's `step` annotations, in the same order and numbering, and
the closing card's expected result is its `expected` annotation ([TB-I5](../../achilles-orchestrator/references/test-baseline.md#tb-i5)).
It is awaited: it returns once the caption has had its reading time. Each step's
caption stays on through its result: the next `caption()`, and the stop after the last step, first hold the screen
the step led to for `RESULT_MS` (1.5 s), so a viewer and `achilles-watch` (which looks 400 ms before the next
caption) see the result, not the screen before it. A step whose
caption is on screen for less than its reading time fails `achilles-caption`'s `everyStepReadable` check; a step
whose screen still changed in the last second of its caption is a `lateResults` warning (the result came too late
to be seen). The recording starts after `onSessionStarted`, so an unlock is never filmed. Android's `screenrecord` adds
empty metadata streams and a variable frame rate; `achilles-caption` writes the footage at a constant 30 fps (each
caption on time over a still screen), adds a title card and a closing card around it (the closing card opens with
the verdict, "✓ PASSED", "✗ FAILED", "⊘ SKIPPED", "⊘ BLOCKED", or for a `test.fail()` sentinel "✗ DEFECT REPRODUCED" /
"✓ NOT REPRODUCED", from `closing.verdict`; a captions file without one is captioned with no verdict line and fails
the `verdictShown` check), draws the step captions
in a strip below the footage (never over it), copies the audio, and its decode check accepts
warnings the original recording already has. Before citing it, watch it (`achilles-watch`, evidence-video.md
§"Watching a video"). A captioning problem never fails the test
itself: it is a `caption-warning` annotation, and the manifest (`recording-captions-manifest`) says which check
failed; cite the captioned copy only when its `status` is `ok`.

## Failure evidence

On a failed platform test the fixture attaches, through `testInfo.attach`, `failure-screenshot` (`image/png`) and `page-source` (`text/xml`). The rest of the platform evidence floor (device log, screen recording, app and OS version) is in [`../SKILL.md`](../SKILL.md) §"Failure evidence".

## Package facts

- `@civitas-cerebrum/element-interactions` 0.4.0 and `@civitas-cerebrum/element-repository` 0.3.5 (or later), both required and published; element-interactions depends on element-repository `^0.3.5`.
- `webdriverio ^10` is an optional peer, imported dynamically; web users install nothing new. The driver type in every signature is `WebdriverIO.Browser`.
