# Selector evidence

Every entry in `page-repository.json` is backed by a committed evidence note **or** carries `"provisional": true`;
never both, never neither. The note turns the live-inspection requirement ([`stages-protocol.md`](stages-protocol.md) §"Stage 2: element inspection (inspector)") from a sentence in a transcript into a
reviewable artefact, and it is what lets the standing authorisation work: a live-verified entry with a note
needs no approval round (see [Standing authorisation](#standing-authorisation)). The inspector gathers the facts; the author runs the sequence.

Examples below use a small web shop; the entries are `CheckoutPage.payButton` (on `/checkout`), `CataloguePage.itemCard` (a repeated card for `veggie-wrap` and its
siblings on `/catalogue`, `"list": true`) and `HomePage.searchBox` (signed-out landing page `/`). Contexts are the
regions `north` (session of `shopper-a`) and `south` (session of `shopper-b`).

## The sequence

The **only** sanctioned sequence for a new or changed entry: all four steps in the same change:

1. **Inspect live**: `playwright-cli` session ([`playwright-cli-protocol.md`](playwright-cli-protocol.md)) or a temporary inspection spec. Record per element: URL path,
   context, how the state was reached, tag, role, accessible name, test attribute, the count of matches for the
   candidate selector, the frame title if framed.
2. **Insert provisional**: add the entry with `"provisional": true`. The tool reads only committed entries (it takes
   no selector argument), and the repository-evidence gate accepts a flagged entry without a note.
3. **Evidence**: run the tool for the entry; it writes `<Page>.<element>.md` and `.png` into the evidence directory.
4. **Drop the flag**: a flag-only edit. The gate now sees the note and checks it against the selector.

A flag that exists only between steps 2 and 4 is **not** a "never seen live" claim and needs no known-issues row.

Selector preference when inserting: the project's test attribute (`data-testid` or its convention) first; role +
accessible name second; text last. Framed content is a frame page keyed by a unique iframe title, never a frame
index. Repeated elements carry `"list": true`. A candidate that matches two things is omitted, not indexed.

## The tool

`cli/selector-evidence.mjs` (bin `achilles-selector-evidence`):

```
npx --no-install achilles-selector-evidence --page <Page> --element <element> \
  (--base-url <url> [--storage-state <path>] | --context <name>) \
  [--url <path>] [--out <dir>] [--repository <file>] [--mask <css>]… [--anonymous] [--help]
```

- Reads the **committed** entry and resolves it with `@civitas-cerebrum/element-repository` `get()`, exactly the
  framework's resolution, frames included. Both packages are resolved from the project, not from Achilles.
- **Count semantics**: exactly 1 match; at least 1 for an entry marked `"list": true` (the first match is outlined and
  the note says `(list entry)`). Count 0 → the message names the URL path, and for a framed page the iframe titles
  present. Count ≥ 2 on a non-list entry → the message lists up to 8 candidates by their first `data-*` attribute.
- On success: outlines the element in red with a `<Page>.<element>` label, screenshots the viewport (clipped around the
  element when the PNG would exceed 300 KB) and writes the note. The note is rendered and validated **before** any
  file is written, so a refused run never replaces a committed note or PNG.
- **Masking**: `--mask <css>` (repeatable) masks personal data in the screenshot. Default: none; the project knows
  where its personal data renders; Achilles does not. The mask is the tool's only raw locator.
- `--anonymous` opens the page signed out (for example `HomePage.searchBox`, which a signed-in session may redirect away
  from). Otherwise a storage state is required; the tool never logs in; the project's auth setup produces the file.
- Never clicks, types or submits. An element that only renders after an interaction (a dialog behind a button) cannot
  be evidenced by the tool; see [Provisional entries](#provisional-entries).
- Every refusal is three lines: `[<rule-id>] <what happened>`, `→ Do: <the sanctioned alternative>`, `→ Why/how: <doc anchor>`.
- Exit codes (as `achilles-mutate`): **0** note written · **1** evidence refused (count, resolution failure, PNG over
  cap, invalid note) · **2** usage or configuration error (flags, unknown entry, missing storage state, dependency not
  resolvable).

## Config and contexts

The tool has no built-in URL, account or mask. It takes them from flags, or from the **optional** `contexts` map in the
project's factory rules file (`$FACTORY_RULES`, else `achilles-factory-rules.json`):

```json
{
  "contexts": {
    "north": { "baseUrl": "https://shop.example.test", "storageState": "tests/data/.auth/shopper-a.json" },
    "south": { "baseUrl": "https://shop.example.test", "storageState": "tests/data/.auth/shopper-b.json" }
  },
  "rules": {
    "selectors.evidence": { "repository": "tests/e2e/page-repository.json", "provisionalKey": "provisional" }
  }
}
```

- `--context north` picks an entry; `--base-url` / `--storage-state` override its fields. Without a rules file, pass
  the flags.
- `rules["selectors.evidence"].evidenceDir` is the one directory both the tool (default `--out`) and the
  repository-evidence gate read. Default when unset: see `schemas/factory-rules.schema.json`; the tool and the rule read it there.
- `rules["selectors.evidence"].repository` is the default for `--repository`.
- Relative paths (`--repository`, `--out`, `--storage-state`) resolve against the project root (the root the harness
  adapter passes, else the cwd), like the rules file.
- **Schema fields the tool reads** (`schemas/factory-rules.schema.json`, all optional):
  - `contexts`: optional top-level map `{ "<name>": { "baseUrl": string, "storageState": string } }`, or for a platform
    target `{ "<name>": { "platform": "android" | "ios", "capabilities": "tests/capabilities/<device>.json", "server": "<url>" | "${ENV_NAME}" } }`;
  - `rules["selectors.evidence"].evidenceDir`: the evidence directory (default `--out`);
  - `rules["selectors.evidence"].provisionalKey`: the entry flag name (`provisional`), read by the gate; the tool
    itself does not change entries.

  A project that shards by another dimension (locale, tenant, device) names its contexts after it.

## The note

`<Page>.<element>.md`, one per entry:

```
# CheckoutPage.payButton
- selector: {"css":"[data-testid='pay-button']"}
- context: north · url: /checkout · date: 2026-01-01T10:00:00Z · tool: selector-evidence 1.0
- resolved count: 1 · tag: button · role: — · name: "Pay ¤12.50" · data-attribute: data-testid=pay-button
- aria snippet: `- button "Pay ¤12.50"`
- screenshot: CheckoutPage.payButton.png
- source: live
```

| Field | Meaning |
|---|---|
| `selector` | the entry's selector JSON at the time of the run |
| `context` | the `--context` name, or `flags`; `(anonymous)` when signed out |
| `url` | the resolved URL path (id-like segments replaced by `<id>`; query dropped) |
| `date`, `tool` | ISO timestamp; tool name and version |
| `resolved count` | the count; `(list entry)` for `"list": true` |
| `tag`, `role`, `name` | of the first match; name = `aria-label` or trimmed text (≤ 80 chars) |
| `data-attribute` | up to three `data-*` attributes of the first match |
| `aria snippet` | first line of its aria snapshot |
| `screenshot` | the PNG beside the note (live notes only) |
| `source` | `live`, or a backfill source (below) |

**Contract used by the repository-evidence gate:** for a new or changed entry that is not provisional,
the note must exist, its `- selector:` JSON must **deep-equal** the entry's selector (after JSON parse; key order
irrelevant), and it must carry a `- source:` line. A changed selector with the old note is refused as stale; a
hand-written note without a source is refused. The tool refuses to write a note without `source`, or one whose text
carries an `@` on any line **except** `- selector:` (emails are redacted first). The selector line is exempt because
it is the project's own committed value, already in `page-repository.json`, and the gate requires the note to carry it
back verbatim, so a selector containing `@` can be neither redacted nor omitted. A refusal is reported as a refusal: it
names the offending line and says the element resolved, rather than sending you to re-check the `--url`.

## Platform pages

A page whose `platform` is `android` or `ios` (one page name, one selector set per platform, `platform` missing means
web) is evidenced by the same bin in its platform mode. It is **offline**: it opens no session, starts no browser and
never touches a device. It reads the inspection material the expert already captured in its own `npx wdio session`
(see [`platform-inspection-protocol.md`](platform-inspection-protocol.md)) on the screen that shows the element:

```
npx wdio session -s <expert-slug> source --path <scratch>/Settings.xml
npx wdio session -s <expert-slug> screenshot <ref> --path <scratch>/SettingsPage.networkRow.png
npx --no-install achilles-selector-evidence --platform ios --page SettingsPage --element networkRow \
  --capabilities tests/capabilities/iphone.json --screen Settings \
  --source <scratch>/Settings.xml --screenshot <scratch>/SettingsPage.networkRow.png [--out <dir>] [--repository <file>]
```

`source --path` and `screenshot --path` write the file (the command itself prints a status line, not the XML). The
screenshot is the **element** screenshot: `<ref>` is the element's ref from `snapshot -i --all --selectors`.

- `--context <name>` may stand for `--platform` and `--capabilities` when it names a platform context
  (`{ "platform", "capabilities", "server" }`); the tool never reads or prints `server`.
- `--platform macos` and `--platform windows` are declared but not implemented yet (exit 2).
- `--capabilities` takes a **path** under `tests/capabilities/`, the same file the inspection session and the test
  run use. Inline capability values (JSON, quotes, spaces, `=`, a colon that is not a drive letter), a path outside
  that directory, or a file whose `platformName` names another platform are refused (exit 2); the message never
  repeats the value. The note records the path only, never a capability value.
- The committed entry of the page with that `platform` is resolved against the saved page source. Count semantics are
  the web ones: exactly 1, at least 1 for `"list": true`; 0 or more than 1 is refused (exit 1) and nothing is
  written. The element screenshot (a PNG) is copied beside the note. Its cap is 1 MB, not the web 300 KB: an element
  shot on a 3x display easily passes 300 KB. Over the cap the tool refuses and asks for the element screenshot
  instead of the full screen.
- Output: `<evidence dir>/<Page>.<element>.<platform>.md` and `.png`, beside the web `<Page>.<element>.md`.
- `--repository` default: `rules["selectors.evidence"].repository`, else `tests/e2e/page-repository.json` if it
  exists, else `tests/platform/page-repository.json` (one page repository per project).
- Flags also take the `--name=value` form; an unrecognised argument is named by its flag only, never its value. A
  message repeats a flag value only when it is a plain name or path (`[A-Za-z0-9_./-]` and spaces, at most 120 characters);
  anything else, a URL or `key=value` included, prints as `(not shown)`.
- Capabilities files are flat: top-level keys, no `alwaysMatch` / `firstMatch` / `capabilities` wrapper (the shape
  `wdio session open` merges). A wrapped file, or one without a string `platformName`, is
  refused (exit 2). The tool reads `platformName` and `appium:appPackage` from the top level.

### The platform note

Fields, in this order: `selector`, `platform`, `capabilities`, `screen`, `resolved count`, `class`,
`accessibility id`, `id`, `label`, `source snippet`, `screenshot`, `source`.

```
# SettingsPage.networkRow (ios)
- selector: {"accessibility id":"example.row.network"}
- platform: ios
- capabilities: tests/capabilities/iphone.json
- screen: Settings
- resolved count: 1
- class: XCUIElementTypeCell
- accessibility id: example.row.network
- id: example.row.network
- label: "Network"
- source snippet: `<XCUIElementTypeCell type="XCUIElementTypeCell" name="example.row.network" label="Network" … />`
- screenshot: SettingsPage.networkRow.ios.png
- source: wdio-page-source
```

| Field | android (UiAutomator2) | ios (XCUITest) |
|---|---|---|
| `class` | `class` | `type` |
| `accessibility id` | `content-desc` | `name` |
| `id` | `resource-id` | `name` |
| `label` | `text`, else `content-desc` | `label`, else `value` |
| `source snippet` | the matched element's opening tag (≤ 300 chars, emails redacted) | same |

`resolved count` is the count (`(list entry)` for a list), followed by `(positional: …)` when the selector text is
positional: xpath `[n]` or `last()`. `source` is always `wdio-page-source`: the note was resolved offline
against a captured page source, not live through the framework.

The tool refuses (exit 1) and writes nothing when:

- **The element was not visible at capture** (`visible="false"` on ios, `displayed="false"` on android; its element
  screenshot is black). Swipe the element into view, re-capture `source` and the element screenshot, then re-run.
- **The selector is outside offline resolution** (below). Mark the entry `"provisional": true` with a row in
  `tests/platform/docs/known-issues.md`, or use a selector the offline resolver covers.

### Offline resolution

Offline resolution is a **subset** of the framework's resolution: the web tool resolves through element-repository
`get()` on a live page, the platform tool reads a saved page source. What it covers:

| Repository `selector` | Covered offline |
|---|---|
| `accessibility id` | yes (android `content-desc`, ios `name`) |
| `id` | android: full `pkg:id/x`, or short `x` completed with the capabilities file's `appium:appPackage` (else the package owning most nodes of the source), then `android:id/x`; ios: `name` |
| `predicate` (ios) | `attr ==\|!=\|CONTAINS\|BEGINSWITH\|ENDSWITH 'v'` joined by `AND` on `name label value type`; `enabled visible accessible selected ==\|!= true\|false\|YES\|NO\|1\|0` unquoted only; never matches the application element. Not covered: `OR`, `NOT`, `[c]`, `MATCHES`, `LIKE`, `IN`, parentheses, quoted booleans |
| `class chain` (ios) | `Type` / `*` segments, `/` and `**/`, `` [`predicate`] `` filters (subset above). Not covered: `[n]` / `[-n]` indices, `[$…$]` descendant predicates |
| `uiautomator` (android) | `new UiSelector()` with `text`, `textContains`, `textStartsWith`, `description`, `descriptionContains`, `descriptionStartsWith`, `resourceId`, `className`. Not covered: `UiScrollable`, `instance`, `index`, regex matchers |
| `text` | yes (android `text`, ios `label`) |
| `class name` | yes |
| `xpath` | absolute paths of `/` and `//` steps, `*` or a name, predicates `[n]`, `[last()]`, `[@a]`, `[@a="v"]`, `[@a!="v"]` (true only when `@a` is present), `[contains(@a,"v")]`, `[starts-with(@a,"v")]` joined by `and`, one `(path)[n]` wrapper. Not covered: axes, `text()`, `position()`, unions, `or`, relative paths |

Not covered either: a selector with two strategy keys (`role` + `name` included). `fallback` is not a strategy and is
ignored by the resolution. A strategy of the other platform (a predicate on an android page, a UiSelector on an ios
page) is refused as a wrong selector.

### Selector mapping and preference

How a `wdio session` selector becomes a repository `selector` is mapped in
[`platform-inspection-protocol.md`](platform-inspection-protocol.md) §"Selectors and the page repository". This
file is the one home of the preference order. When inserting a platform entry, prefer:

1. **accessibility id**;
2. **id** (android) / **predicate** (ios);
3. **class chain** / **uiautomator**;
4. **text**;
5. **xpath** last, and flagged: a positional xpath needs a `fallback` or a known-issues row.

### What the gate checks on a platform page

The repository-evidence gate treats a new or changed platform entry as it treats a web one (an advisory note, nothing
refused): the entry is backed by a valid note or it is provisional. A valid note is
`<Page>.<element>.<platform>.md` with `- source: wdio-page-source`, a numeric `- resolved count:`, a `- platform:`
line naming the page's platform and the selector deep-equal. A web note never counts for a platform page. A selector
whose note says `(positional` additionally needs a `fallback` in its selector or a known-issues row naming
`<Page>.<element>` as a whole word (`tests/platform/docs/known-issues.md`, or the project's
`tests/e2e/docs/known-issues.md`); without either, the gate says so.

## Backfill

A project adopting the convention has entries that predate it. A backfill writes a note only on what the record says:

1. **The inspection record itself says the entry was seen live** (a proposal comment, an inspection file whose own
   header says it is a live inspection, a row saying "seen live") → `source: legacy-inspection <path>`, the record
   quoted verbatim in `legacy record`, `live-observed: yes (<why>)`, and `resolved count: — (backfill note: …)`.
2. **The record is unconfirmed or absent, but a green run exercises the entry non-optionally** (optional probes and
   `hidden` waits do not count) → `source: live-run (exercised by <file:line>)`, `live-observed: yes (by run)`.
3. **Otherwise no note**: the entry becomes `"provisional": true` and gets a known-issues row.

"Seen live" is written only when the record says so, never inferred from a plausible-looking entry. A backfill
never touches a `source: live` note and is idempotent. Running the tool later replaces a backfill note with a live one.

## Provisional entries

An entry may **stay** provisional only when the code needs it and its state never occurred live, or the tool cannot
reach it without an interaction. Every such entry is **listed in the project's known-issues file** (for example
`tests/e2e/docs/known-issues.md`): the entry, its selector, where it is referenced, and what fails if it is wrong.
Platform pages use `tests/platform/docs/known-issues.md` (the gate also accepts `tests/e2e/docs/known-issues.md` in a project with both trees). Note XOR flag; flag ⇒ known-issues row. When the state is met live: run the tool, drop the flag, delete the row, in
the same change.

## Standing authorisation

Without a standing authorisation, every new `page-repository.json` entry is listed in the orchestrator's hand-back for confirmation. A user may grant a **standing
authorisation** in the form: *live-verified entries with an evidence note need no approval round; source-only entries
do.* Under it:

- an entry inspected live (step 1) and evidenced by the tool (step 3) is inserted without a separate approval round;
- an entry inferred from frontend source, docs or another suite (anything not seen live) is inserted flagged
  `provisional`, rides along with the run, and is listed as JSON, one concern per entry, in the orchestrator's
  `DONE_WITH_CONCERNS` hand-back; the re-dispatch that carries the answer confirms it (the author then runs the tool
  or the entry stays provisional with its known-issues row) or removes it.

The authorisation is recorded where the project records its decisions ([SKILL.md](../SKILL.md) §3, item 4); without it, every entry is listed.
