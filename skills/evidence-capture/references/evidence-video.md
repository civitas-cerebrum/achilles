# Evidence videos: the storyboard and `achilles-video`

An evidence video shows a reader with no context what was done, what happened and what should
have happened, at a pace they can follow. One storyboard file describes it, and one command plays it:

```
npx --no-install achilles-video <storyboard.json>            # record: <name>.mp4, <name>.webm, <name>.json
npx --no-install achilles-video <storyboard.json> --check    # validate only
npx --no-install achilles-video <storyboard.json> --headed   # watch it while it records
npx --no-install achilles-video --verify <name>.mp4          # H.264, at least 1280x720, decodes (exit 1 otherwise)
npx --no-install achilles-video --policy                     # "on" (the default) or "off" (opted out)
```

The format is [`schemas/evidence-video.schema.json`](../../../schemas/evidence-video.schema.json); an
example is [`schemas/evidence-video.fixtures/valid-reproduction.json`](../../../schemas/evidence-video.fixtures/valid-reproduction.json).

## Always on, and the opt-out

Every evidence verdict carries a captioned MP4. It is part of the evidence, not an extra:

- **every confirmed defect** (`bug`), whatever its surface: the reproducer records its reproduction
  ([`../../defect-confirmation/SKILL.md`](../../defect-confirmation/SKILL.md)). A defect that never
  reaches the screen (an API, backend or data defect) is shown through the evidence page, after the flow that
  triggers it (§"The full flow, from a clean start"): the request and the response, the stored record, the log
  line, with the decisive value highlighted;
- **every evidence run**, passed, fixed or failed: the bundle's `video.mp4`
  ([`bundle-and-summary.md`](bundle-and-summary.md)), with `kind: verification` for a pass or a fix;
- a "show me" run whose reader wants to watch the flow.

The file is an H.264 `.mp4` at Full HD by default, never below 1280x720 (a phone-size reproduction
excepted), one caption per step, recorded by `npx --no-install achilles-video`. `--verify` is the check before the
file is cited: codec, size and a clean decode. A `.webm` alone is not the evidence video. On a native
app (iOS, Android) there is no browser to play a storyboard in: the device screen recording, its
captions drawn into the picture by `achilles-caption` (§"Device recordings" below), is the evidence video
(`recording.captioned.mp4`, checked with `--verify`, `--phone` when it is phone-size).

**The opt-out.** Anyone may switch the videos off for a run, for example on a developer's machine
where screenshots are enough. There are two ways, and either one is enough:

- `ACHILLES_EVIDENCE_VIDEO=off` in the environment the run starts from (`npx --no-install achilles-video --policy`
  prints `off`);
- the line `Evidence video: off (<reason>)` in the task or context the run is handed. The orchestrator
  copies the line, as written, into every expert brief of the run.

Off means the recorder is not run. Every return that would have cited the MP4 records instead
`video: skipped` and `video-skipped: "opted out: <reason>"` (the reason from the brief line, or
`ACHILLES_EVIDENCE_VIDEO=off`), and the bundle's `summary.md` says the same under `## Evidence`. That is
complete evidence. A defect whose record says `video: not-captured` with its reason is complete evidence too, within the limits
of §"When there is no full flow to film". Otherwise, without the opt-out, a return with no MP4, a `.webm` only, or an MP4 that fails
`--verify` is incomplete evidence: the orchestrator does not hand back `DONE` on it (it dispatches
a fresh expert to record it, and returns `BLOCKED` naming the missing tool when the machine cannot record, for
example without ffmpeg). `video: skipped` without an opt-out is the same gap.

## What a video is made of

1. **An opening card**: the title, so a forwarded file still says what it is.
2. **One step per action, captioned.** Each caption is shown on its own for its reading time (400 ms
   plus `pace.wordMs` per word, at least `pace.captionMs`), then its action runs at `pace.actionMs` per
   interaction, with the caption still on screen. A caption repeated from the step before is not held
   again, but every action is followed by `pace.settleMs` on the screen it led to, so no screen a caption
   names flashes by. The player numbers
   captions that do not start with "Step".
3. **An off-camera login.** `auth.steps` run in a separate browser context that is never recorded, or
   `auth.storageState` names a state file. No credential, email or token is ever on screen, the sign-in inside a flow
   included (§"Private data on camera").
4. **An evidence page.** Proof that is not on the screen, shown in the same recording: a downloaded
   `.docx` read as paragraphs (`match` keeps the relevant ones), an API response or request (`capture`
   plus a `pick` path), or plain text. `highlight` marks the decisive text, and the page scrolls to it.
   `bad: true` marks the panel that shows the failure; `format` turns captured values into a sentence
   (`"{response.data.applied} of {response.data.requested} changes applied"`).
5. **A closing card**: the run's verdict first and largest (§"The verdict on the closing card"), then Expected and Actual, on a screen of their own, held for its reading time (400 ms plus `pace.wordMs` per word of the verdict and both texts), never less than `pace.closingMs`, so it never covers the evidence and is never cut short.

## The verdict on the closing card

Every evidence video ends on a closing card that says first, in large type, whether the run passed: a reader must
never have to compare Expected and Actual to find out. This holds for every kind of evidence video Achilles makes or
accepts: an evidence-capture bundle's `video.mp4`, a verify-change evidence run, a device recording, a reproducer's
defect video, an API-only verdict's flow video (`achilles-flow`: `flow.json` records `closing.verdict` as passed,
failed, skipped or blocked; a transcript has no expected status, so never reproduced), and any recording made outside a
spec (an `adb shell screenrecord` capture, a `playwright-cli` video).

| Verdict (`closing.verdict`) | On the card | When |
|---|---|---|
| `passed` | green ✓ PASSED | the test passed (`testInfo.status` matches an `expectedStatus` of passed); a verification storyboard whose steps all ran and whose expectations all held |
| `failed` | red ✗ FAILED | the test failed or timed out; a verification storyboard with a stopped step or an expectation that did not hold |
| `skipped` | grey ⊘ SKIPPED | the test was skipped |
| `blocked` | grey ⊘ BLOCKED | the run was interrupted, or a reproduction stopped before it reached the defect |
| `reproduced` | red ✗ DEFECT REPRODUCED | a reproduction storyboard that showed the defect; a `test.fail()` sentinel failing as expected |
| `not-reproduced` | green ✓ NOT REPRODUCED | a reproduction whose expectation did not hold; a `test.fail()` sentinel that passes (the defect is gone) |

- **From the recorded result, never from the texts.** The verdict is what the run recorded: Playwright's
  `testInfo.status` against `testInfo.expectedStatus` in the captioned fixture (platform-steps.md
  §"Captioned recording"), achilles-video's own steps and expectations, the reproducer's recorded result. Expected
  and Actual reading alike prove nothing: a passed test's annotations can differ, a failed one's can match.
- **Below it, Expected and Actual.** EXPECTED is labelled in grey; ACTUAL in the verdict's colour (green on a pass,
  red on a failure or a reproduced defect, grey otherwise): never red on a pass. The mark is drawn as a shape, not
  a font glyph, so it shows whatever font the machine has. The hold counts the verdict's words with the rest.
- **No recorded outcome, no verdict.** A card with no `closing.verdict` shows Expected and Actual with no verdict
  line, never a guessed one, and it is not evidence: `achilles-caption` fails its `verdictShown` check (exit 1, the
  file still written; `--check` on the captions exits 1), `achilles-watch --check` refuses a closing card with no
  verdict and a watcher whose `captionAsRead` leaves the verdict out, the sign-off hook notes a bundle holding
  an evidence video without one (the video is captioned again and replaced; an MP4 it cannot identify as evidence,
  such as an `achilles-show` replay with no manifest, is not read), and a defect confirmation whose video lacks one
  or does not show the defect reproduced is not recorded.
- **A recording made outside a spec** (adb, `playwright-cli`, a screen capture) is captioned through
  `achilles-caption` before it is cited: a captions file with its steps' start times and a `closing` with the
  verdict the run recorded (§"Device recordings"). An MP4 with no manifest beside it (`<name>.json` from
  achilles-video, `<base>.captions.json` from achilles-caption) has no checkable verdict and is refused as evidence.

## The full flow, from a clean start

An evidence video shows every step of the flow it demonstrates, as written (a defect's `steps`, a scenario's steps),
from a clean start to the outcome. For a defect, that is the full reproduction, ending on the wrong result; for a pass,
the full successful flow, ending on the expected result. A video that shows only the end state of a flow that acts, or
only data or an API response proving it, is refused. A reproduction video that opened an existing unpaid order's page
and showed "Paid by PayPal" was rejected: the video had to show checkout, then PayPal, then cancel, then the order page
claiming "Paid by PayPal" (owner review, 2026-12-19). The rule applies to web and device videos alike.

- **A clean start.** The first step is where a user starts the flow: the app launched or the site's entry point
  opened, signed in as needed. The login stays off camera (`auth`, or the device fixture's setup), so the first
  screen after it is the start. A sign-in that opens the steps (the account under test) is optional on camera
  everywhere: the video, the watch record and sign-off. A sign-in inside the flow ("Sign in to the PayPal sandbox",
  after checkout) is a step like any other, filmed under §"Private data on camera". Data set up before the recording,
  through the API or a fixture, is part of a clean start as long as it is not one of the listed steps: for "a manager
  approves a leave request" the request may already exist; when the steps list making it, the video shows it.
- **Every step, then the outcome.** Every step of the reproduction or the scenario appears in order, one caption each
  (§"The quality bar"), and the last steps show the result. A page a user reaches by acting (an order page after
  checkout) is reached by those actions, never by a deep link. A flow a user really starts from a link (a password-reset
  mail, an invitation) starts there: opening the link is its first step, and its token stays out of the caption. A page a user reaches by navigating is reached that way:
  where the steps say to click through, the video clicks through. An evidence page or an API capture adds proof after
  the flow; it never replaces it.
- **A static-page defect** (a typo, a broken layout, a missing label) is fully reproduced by navigating to the page
  from a clean start as a user does, then looking: its steps are navigation and looking, and so is its video.
- **An API defect** sent by a UI flow is shown through that flow, then the request and response on the evidence page.
  An API flow video (`achilles-flow`) is its own flow: its calls, from the first, are its steps. A defect of an API with
  no screen takes that route: a script whose calls are `steps.api*` with a `verifyApi*` check on the wrong value, run
  once, then `npx --no-install achilles-flow <its transcript> --video`. Cite its `flow.mp4`, whose card says ✗ FAILED,
  and watch it like any other. A storyboard cannot show such a step: nothing on a screen acts.
- **Length.** As long as the flow, no longer: about three minutes at most reads well. Shorten a longer one by its start
  (set up what the steps do not list), never by leaving out a step. A file too large for the tracker is linked where the
  reader can open it ([`../../achilles-orchestrator/references/outbound-text.md`](../../achilles-orchestrator/references/outbound-text.md)),
  not encoded again: the watch record holds the hash of the file that was watched.

### Private data on camera

The picture is not masked by itself: what the app shows, the video shows, and the file goes to a ticket.

- **Made-up people only.** Film with test accounts, and with invented names, addresses and card numbers (the payment
  provider's own test cards), never a real person's.
- **A sign-in in the middle of a flow** uses a sandbox account whose email and password come from the environment:
  write them as `${env:NAME}`. The player draws such a field as dots while it still sends the value. Open the frame
  after it as well: a page that greets the account by its email shows it, so use an account whose address is made up.
- **A device recording draws no dots.** Use an account whose address and name are made up; the password field hides its
  own text. Hide the keyboard's suggestions, which can show an earlier entry.
- **Nothing made up can be used** (the defect needs a real person's record): do not film it. Return
  `video: not-captured`, `not-captured-because: private-data`, and name the kind of data, not the data.

### When there is no full flow to film

`video: not-captured` keeps a confirmed defect that cannot be filmed. It is never a way past a refused video: a video the
check refuses is recorded again. It is accepted in three cases, and `video-not-captured` says what happened:

- **It shows now and then** (a crash seen once in twenty tries): try to film it, count every recorded attempt in
  `attempts`, and return `not-captured` when none shows it. The counts say so: `observed` is lower than `attempts`.
- **Its starting state is gone** (a trial that has expired, a month that is closed, an invitation that works once), and
  no new account, month or invitation can bring it back: `not-captured-because: state-gone`, naming the state. First try
  to make the state again. When only its start is gone and the wrong result is still on screen, add a screenshot of it to
  `evidence`; a video that starts there is not the full flow and is not cited.
- **Private data**, as above: `not-captured-because: private-data`.

A defect that showed on every attempt and names neither of the last two is not recorded until it is filmed.

What checks it, from the steps each tool records.

- **What acts.** A step acts only when it says an explicit action: a storyboard's `click`, `fill`, `press`, `select`,
  `check`, `uncheck`, `upload` or `download` (a `goto` only for a step that reloads, goes back or leaves the page), or a caption or reproduction step with a clause that starts with an
  acting verb ("click", "tap", "choose", "pick", "add", "submit", "cancel", "close", "press back", ...). Everything else
  observes: opening a page, looking, and describing what is on screen ('Payment summary on the same page: "Paid by
  PayPal"'), a result that starts with a control's name included ("Save button stays enabled", "Search results are
  empty"). A step whose actions repeat its caption is one step, and it acts when any of them does.
- **Against the reproduction's steps** (the sign-off hook, from the defect's `steps`; any tool given
  `--steps <record.json>`, a JSON array of the steps or an object with `steps`): each step (an opening sign-in
  aside) is matched, in order and one to one, by the next video step about the same thing (they share a word of what
  the step is about: "basket", "checkout", "PayPal", "cancel") that acts where the step acts. One caption naming every
  action shows only the first. The outcome, the last step, is matched only by a step naming what the defect is about:
  two of the outcome step's words that the defect's `actual` also says ("Paid", "PayPal"), never a generic word
  ("order", "app", "screen", "total"). It may be the caption of the action just before it ("Tap Agree and Pay: PayPal
  says Something went wrong"). The unmatched steps are named. The actions the reproduction lists before it first shows
  the outcome come before the video first shows it; a reproduction tried twice (act, outcome, act again, outcome
  again) is shown attempt by attempt. So a video padded with more captions of the result, one that shows the result
  first, or one that clicks its way to the result page through other controls, is refused.
- **The outcome on camera.** A video whose last caption or closing card says the outcome is not on camera ("the return
  to Checkout is not on camera", "the recording cuts to the home screen") is refused, a pass video as much as a
  defect's. "The clock-out time is not recorded" is about the product and is fine.
- **Without the steps** only the video itself is judged: a storyboard whose action ends it, with no step after it
  showing the outcome, is refused, unless the run stopped on that action.

Where: `achilles-video --check [--steps <record.json>]` exits 1 (a recording warns); `achilles-caption` fails its
`fullFlow` check (and `--check`); `achilles-watch --check` refuses the video. The sign-off hook does not record a defect
confirmation whose video fails, or that has no reproducer watch record mapping every reproduction step to a frame
(`achilles-watch <video> --by reproducer --steps <record.json>`: §"Watching a video"), and notes a bundle's evidence
video that fails.

The watch record is the real gate; the text matching is a safety net. Sign-off takes only a record achilles-watch
wrote for this video: by the reproducer, naming this video by its path, with the cited video's own hash (a copy of another video under its name is refused), its frames inside the video's length and their
pictures on disk, and passing `achilles-watch --check` (the video unchanged since, a note of its own on every frame, the
flow judged again by the rule as it is now). A file written by hand, marking every step "seen", is refused. What the
frames show is still the reproducer's word: the reviewer watches them.

What no tool can check from the words: clicks on the result page whose captions echo the reproduction's words ("click
the payment method row: PayPal", "click the Order and pay help icon") match its actions. Only the watch record catches
them: the frame named for "choose PayPal at checkout" shows the order page, not checkout. Nor that the record's steps
are the defect's steps. A record reworded as navigation only ("open
the shop", "go to checkout with PayPal", "open PayPal", ...) is matched by navigation captions. The reviewer
(`probe-visual`) compares the record's steps with the ticket or the claim, word for word where it acts, and finds the
video wanting when the record has dropped or softened an action.

## The quality bar

These are what made the first reproduction videos readable. Keep them.

- **One caption per ticket step, numbered from 1.** Captions are the reproduction steps of the filed
  ticket, one to one, with the same numbers and words, so the ticket and the video read side by side. The
  video always starts at Step 1. When the ticket's step 1 is the login, its caption ("Step 1: log in to
  the test environment as the account owner") is shown on the first screen after the off-camera login.
- **Longer captions, not more of them.** What the reader should notice on that step goes in the same
  caption, after the action: "Step 6: scroll to Delivery date; it shows Not set, yet the order summary
  already lists a date." A step that needs several actions repeats its caption
  exactly, so it is held once. Up to about 30 words; no notes about the recording, no stage directions in
  brackets, no long placeholder lists (the evidence page carries the detail).
- **One action per step.** The player refuses a step with two.
- **At least HD, at the default pace, as an MP4.** Full HD (1920×1080) by default and never below 1280×720, except a
  phone-size reproduction; 400 ms per action, each caption held for its reading time, 5 s of evidence, 4 s
  of closing. Text must be readable at full screen. Actions move quickly; captions stay long enough to
  read once, never so long that the reader waits.
- **The evidence names the defect.** Highlight the exact value that is wrong (the field name, the empty
  blank, the error message), not a JSON key; keep `match` tight enough that only the relevant
  paragraphs show, and show what was sent
  next to what was saved, so the viewer sees cause and effect without a second file.
- **The verdict, then expected and actual, close the video**: the run's verdict first (§"The verdict on the closing
  card"), then Expected and Actual in the words of the acceptance criterion or the on-screen promise.
- **Real footage only.** Never re-render, splice or edit a recording's footage after the fact. If the evidence
  page was wrong, fix the storyboard and record again. The manifest is the record of what was run. Adding a
  caption band below a device recording's footage (`achilles-caption`) is not an edit: the footage is not
  covered, cut or retimed, the tool proves it (`checks.footageKept`), and the original recording is kept.
- **Captions match the screen.** A caption says what the frame under it shows: the action being done there, or
  what is on screen as a result. A check done off screen (over adb, in a file, through an API) is not narrated
  over an unrelated screen; it goes on an evidence page (storyboard) or into the report, not the video.
- **Wait on conditions.** Use `waitFor` (text, element, URL or a capture), never a fixed pause, for
  anything the application does; `pause` is for letting the viewer read.

## Device recordings: captions in a band, `achilles-caption`

A native app has no browser to draw captions in: the device records its own screen (Appium
`startRecordingScreen`). The captions are added afterwards, laid out and styled as a storyboard video: a
**title card** of its own (navy, the title in bold white, the label in grey), the footage with each "Step N:"
caption in bold white in a slim navy strip **below** it, centred (a "Setting up the test" line before step 1), and a **closing
card** of its own, bold and centred like the title card: the verdict first, at 1.36 times the text's size, in its colour with its
mark (§"The verdict on the closing card"), then EXPECTED in grey and ACTUAL in the verdict's colour over large white text.
The closing card is held for its reading time at a plain reading pace, 250 ms a word (the verdict's included) plus 400 ms, at least
`closingMs` (4 s), at most 12 s: a card has nothing else to watch, unlike a step caption read while its screen is
watched (400 ms a word). At 400 ms a word a 50-word Expected and Actual held the card 20.8 s, a third of the
video (live, 2026-12-18). Expected and Actual longer than 58 words together (what 15 s reads; up to there the 12 s
hold reads them a little faster rather than drop a clause) are shortened on the card, each keeping up to half and a shorter one leaving the rest to the other, ending in "…"; the full texts stay
in the `.vtt`, the manifest's `closing` and the cue's `text` (the card's text is its `cardText`). This differs
from the storyboard video's closing (item 5 above) on purpose. The cards come before and after the
footage, so it is never covered, cut or slowed, and every player shows the captions.

A caption track inside the mp4 (`mov_text`) is not enough and is no longer written: browser players, trackers'
inline players and Test Lab ignore it, so its videos reached their readers with no caption on screen while
every check on the track passed (PAYEX-3357, 2026-12-18).

```
npx --no-install achilles-caption <recording.mp4> <captions.json>    # <name>.vtt, <name>.captioned.mp4, <name>.captions.json
npx --no-install achilles-caption <captions.json> --check            # validate only
npx --no-install achilles-caption <recording.mp4> <captions.json> --font <file.ttf>   # where libass finds no system font
```

- **The ffmpeg:** captions are drawn by libass, so the ffmpeg must have the `subtitles` filter. `ffmpeg-static`
  (an optional dependency) has it; a stock Homebrew ffmpeg does not, and `achilles-caption` refuses it (exit 2).
- **The captions file** ([`schemas/caption-track.schema.json`](../../../schemas/caption-track.schema.json)):
  `title`, `steps` (`caption` and `atMs`, the step's start in ms from the start of the recording),
  `closing` (`expected`, `actual`, and `verdict`, the run's recorded outcome: §"The verdict on the closing card"),
  and `label: "discovery"` for a discovery walk, which is never presented as the run. A recording made outside a
  spec (an `adb shell screenrecord` capture, a `playwright-cli` video encoded to MP4) is captioned the same way,
  its step times read from the recording and its verdict from the result the run recorded.
- **Where the times come from:** the fixture notes the time it starts the recording; the spec notes each
  step's caption as it starts it (recipe:
  [`../../platform-testing/references/platform-steps.md`](../../platform-testing/references/platform-steps.md)
  §"Captioned recording").
- **What it writes:** `<name>.captioned.mp4`, the file to attach: the title card, the footage with the strip under
  it (one font size for the video, the strip as tall as the longest step caption), the closing card, the audio
  starting with the footage, at a constant 30 fps; and a `.vtt` sidecar. A phone sends no frames while its screen is still, so captions drawn on its own
  frames would change only when the screen does (a step's caption seconds late, or never shown); at a constant
  rate each caption changes on time, and at every moment the picture is the one the original shows then.
- **Checks, in the manifest:** `footageKept` (the footage section as long as the recording, and at every moment the picture above the strip
  matches what the original shows then: PSNR at least 35 dB on average, at most 1% of frames under 30 dB),
  `textFits` (no rendered text reaches the edge of its card or strip: a word longer than a line, such as
  `consumerWebMenuAndCheckout.paymentMethods.buttonDelete`, is broken after `.` `/` `_` `-`, else before a camelCase
  capital, else anywhere, and the pixels at the edges are read to prove nothing was clipped; a clipped caption
  fails `everyStepReadable` too), `captionsBurned` (the strip or card carries text during every cue: libass with
  no font draws nothing and still exits 0, so this is checked, never assumed), `noSubtitleTrack` (the copy carries
  no subtitle track, even when the recording it was given had one), `decoded`, `everyStepShown`,
  `everyStepReadable` (every step on screen for its reading time, 400 ms plus 400 ms a word, at least 2 s, as a
  storyboard holds its captions; footage is never slowed after the fact, so the test holds each step while
  recording: `await caption(…)`, platform-steps.md §"Captioned recording"), `verdictShown` (the closing card states
  the run's verdict: `closing.verdict` is recorded), `fullFlow` (the steps show the full flow, not only the end
  state: §"The full flow, from a clean start").
  `status` is `ok` only when all hold. Then watch it (below) before citing it.
- **Each step's result on screen:** a step's caption must stay on through what the step did, or the viewer (and
  `achilles-watch`, which looks 400 ms before the next caption) sees the screen before it: on three of four live
  Pixel 7 videos a step's result appeared 0.32-0.41 s before the next caption. The recipe's `caption()` holds the
  step before's result for `RESULT_MS` (1.5 s: achilles-video's 1.2 s settle plus an Android screen transition)
  before it shows the next caption, and the stop does the same after the last step. `achilles-caption` compares,
  for each step, the frame 1 s before its caption ends with its last frame; when more than 2% of the picture
  changed (a screen change: 22% on the live videos; a still screen 0%), the step is listed in `lateResults` (printed as a
  warning) and `resultsSettled` is false. It is a warning, not a failed check: a screen that animates on its
  own changes too, and the watcher's verdict on the frame decides.
- The caption rules above apply as written: the ticket's steps and words, numbered from 1, up to about
  30 words, never a `${env:…}` value.

## Watching a video: `achilles-watch`

A check on a file's metadata says nothing about what its reader sees. Before a video is cited or attached,
whoever cites it watches it, and an independent reviewer watches it again (`probe-visual`, verify-change §8b),
web and device alike:

```
npx --no-install achilles-watch <video.mp4> --by <role>               # frames: <name>.watch/<role>/NN.png, <name>.watch-<role>.json
npx --no-install achilles-watch --check <name>.watch-<role>.json      # exit 0 only when every frame was watched clean
```

- **The frames:** one per caption, from the file that is attached: for a step, at its end (a caption shows before its
  action, in a storyboard video and in a device recording whose test awaits `caption()`, so the end shows what the
  step did); for a title or closing card, or the setup line, in the middle of its time; always the frame on screen at that moment, decoded
  the way a plain player decodes it (a caption track is never rendered, so a caption that exists only as a
  track is not on the frame). A device video also gets each caption band at full resolution (`NN-band.png`).
  The captions and times come from the manifest beside the video (`<base>.captions.json`, the storyboard's
  `<name>.json`, or an API flow video's `flow.json`, kept as `video.json` beside a bundle's `video.mp4`; a flow
  video's frames are taken in the middle of each beat, since each beat is one still); a video with none has no
  recorded captions and is not cited.
- **The watcher opens every frame** (each is a PNG) and fills its `seen`: `captionVisible`,
  `captionAsRead` (word for word, from the frame; on the closing card, its verdict line first), `captionMatches`,
  `screenMatches`, `note`. Never from the caption list alone. Two more questions decide the video as a whole:
  does the first step's frame show the flow's starting point (the app or page as a user starts it, not the result
  page)? Does every step of the reproduction or the flow appear in the frames, in order, up to the outcome? When
  the answer is no, set `screenMatches: false` on the frame and name the missing start or step in `note`
  (§"The full flow, from a clean start"). Each `note` says what that frame shows, in words of its own: a note copied
  to another frame, the caption repeated, or fewer than three words is refused by `--check` (a bulk-filled watch
  passed every frame of an end-state video, live 2026-12-20).
- **`--steps <record.json>`** (the defect's `steps`, or the scenario's): the watch file lists each step with `frame`,
  `seen` and `note` to fill: the `n` of the frame that shows it, whether it is seen, and what the frame shows of it.
  `--check` refuses a step with no frame, not seen, or shown before the step before it, and holds the video to the
  steps, judged again by the rule as it is now. A sign-in that opens the steps (`optional: true`) may stay without a
  frame; one inside the flow may not. A reproducer watches its video this way (`--by reproducer`); the sign-off hook
  reads that record, and only as achilles-watch wrote it (§"The full flow, from a clean start").
- **`--check` fails** when a frame has no verdict, any answer is false, the caption as read differs from the
  expected one, or the video changed after its frames were taken; and when the video ends on no closing card, its
  closing card states no run verdict, or the closing card's `captionAsRead` does not open with the verdict's words; and
  when the video's captions are not in its picture: it carries a subtitle track, or its achilles-caption manifest
  does not show `checks.captionsBurned: true` (an older manifest's `captionTrack: true` is not enough); and when
  the video's steps show only the end state (§"The full flow, from a clean start"). Six
  PAYEX-3357 "captioned" videos had their captions only as a track and passed every check; Test Lab and Jira showed
  bare frames. `achilles-video --verify` refuses an MP4 with a subtitle track, and the sign-off hook notes a
  `.captioned.mp4` whose manifest does not show the captions burned in. A failed watch is a finding: no caption on
  screen is fixed by captioning again; a caption that does not match its screen is fixed by recording again
  with the step on screen, or by moving an off-screen check out of the video.
- **The step a FAILED run failed at:** its caption states what should be on screen, and the screen shows the
  failure the verdict reports, so its frame cannot match. When the closing card says ✗ FAILED and the manifest
  records that step as the failing one (a storyboard expectation that did not hold, a flow call that failed, a
  captions file's `closing.failedStep`), the frame is marked `failedCheck`; the watcher sets `screenMatches: false`
  and says in `note` what the screen shows instead, and `--check` accepts it. Only that frame, and only under a
  FAILED card: any other mismatched frame, or that frame without a note, still fails the check. A device test
  records the step it stopped at as `closing.failedStep` (the last step captioned, [platform-steps](../../platform-testing/references/platform-steps.md) §"Captioned recording").
- **Roles:** `--by author` (or `reproducer`) for the self-check, `--by reviewer` for the independent watch; each
  writes its own file, so neither reads the other's verdicts.

## Routes: a stand-in for a service

`routes` names a module (a path relative to the storyboard, `.mjs` or `.js`) that sets up the recorded
context before the first page opens, for example Playwright routes that answer a metered or slow
service with a local stand-in. Its default export is called with `{ context, storyboard, env }` and may
return:

- `notice`: what the routes change, in one sentence. It is shown on the title card and kept in the
  manifest (`routes.notice`). A recording made with a stand-in must say so here: a viewer must never
  take the stand-in's answers for the product's.
- `finish()`: run after the last step. Use it for the stand-in's own guard (nothing it should have
  answered reached the network). A throw marks the recording failed (`routes.finish` holds the reason).

## Values and secrets

- `${env:NAME}` takes a value from the environment. It is masked as `[REDACTED]` in the manifest and
  in captured bodies, and a caption may not use it.
- `${run}` is a short id unique to the run; use it in the names of things the video creates, so
  cleanup can find them.
- Request and response headers are never kept.

## Targets

Prefer page-repository entries (`{ "page": "TemplatesPage", "element": "addTemplateButton" }`, with
`pageRepository` pointing at the file). Otherwise use a role and accessible name, a label, a
placeholder, a test id, or text; `css` is the last resort. `nth` picks among several matches, and
`optional: true` lets a dialog that may not appear be skipped without failing the run.

## Checking the result

The manifest `<name>.json` holds:

- every step with its start time in the video, and any error or skip;
- every `expect` with whether it held;
- the captures, with headers stripped and secrets masked;
- the downloads;
- a decode check of each video file.

The run exits 1 when a step failed: the video still ends, on a caption naming the failure. The closing
card states the storyboard's `actual` only when the run showed it; after a stopped step or an
expectation that did not hold it says "Not shown in this recording" and why (`manifest.closing.shown`). Its
verdict (`manifest.closing.verdict`) is what the run showed: a verification passed or failed; a reproduction
reproduced, not reproduced (an expectation did not hold) or blocked (a step stopped the run).
An existing recording of the same name is never replaced without `--force`. Treat a
failed step as a failed reproduction, not as evidence of the defect. Before citing a video:

- confirm `status: "ok"`, the expectations you rely on, and `decoded: true`;
- run `npx --no-install achilles-video --verify <name>.mp4` (the manifest's `video.mp4` carries the same codec,
  size and decode result, and its `problems` when it falls short);
- watch it once end to end.

Attach the `.mp4` to the ticket once its watch passed (`achilles-watch --check`). Its captions are in the
picture, so it plays captioned inline in trackers and chat.
