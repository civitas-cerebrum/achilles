# Baseline reproduction: introduced by the change, or pre-existing

The one home of this rule. Every other file links here and does not restate it.

**Every defect found while testing a change is reproduced on the main build before it is classified and reported.** The change build is the build under test (a PR, a ticket's branch, a dev's local work); the main build is the same product without the change. The same steps, the same account role, the same data and the same device or browser run on both. The result decides where the defect is reported:

- seen on the change build and not on main: **introduced by the change**, reported with the ticket's testing and its verdict;
- seen on both: **pre-existing**, reported as an existing issue, apart from the ticket's verdict, and the report says it is also on main;
- seen on both, and the defect is that the change did not do what it set out to do (remove, fix or change exactly this): **goal not met**, reported with the ticket as its failure, because only this change can fix it;
- not checked on main: said in so many words, with the reason (`baseline not checked: <reason>`). The origin is never guessed.

The rule exists so a ticket is not failed for a bug its change did not cause, and a bug the change did cause is not waved through as "always been like that".

## Who runs it, and when

The reproducer that confirms the defect runs the baseline, in the same dispatch, after it has reached its verdict on the change build ([`../../defect-confirmation/SKILL.md`](../../defect-confirmation/SKILL.md) §"Baseline on the main build"). It has the steps in hand; a second expert would have to find them again. It runs for every `bug` and every `real-in-source` verdict; `spec-ambiguity` and `not-a-bug` get none.

A `real-in-source` defect has no live reproduction to repeat, so its baseline is read in the source: the same lines on the main branch (`git show <main-ref>:<file>`), `method: source`.

## Not applicable: runs without a change

A run that tests no change (an exploratory bug hunt on one environment, a suite repair, a nightly failure, a coverage pass) has no change build and so no main build to compare with. Its report says the baseline is not applicable, and a defect a reproducer confirms in it carries `origin: not-applicable` with the reason (`no change under test: exploratory run on <environment>`). The rule applies again the moment a run is about a change, whatever the workflow.

## The main build

The main build is the product at the main branch (the merge-base of the change, or the main branch's head when the merge-base is not deployable), on the same kind of target as the change build. `main` stands for the product's default branch throughout: in a repository whose default branch is `master`, `develop` or `trunk`, use that name in every command below (`git symbolic-ref refs/remotes/origin/HEAD`, or the brief). The commands run in a clone of the **application's** repository; a suite kept in a repository of its own cannot answer them.

**The main build does not contain the change.** It is the product without it, so a build made after the change was merged is not one, however well it is proven to be on main: it shows what the change introduced and calls it pre-existing. Check it: `git merge-base --is-ancestor <head> <main-commit>` exits 1. A squash or rebase merge leaves the head out of main's history, so for a merged PR also read the commit it was merged as (`gh pr view <n> --json mergeCommit`), record it as `merged-as` in `change-build` and check that one the same way. For a change that is already merged, use a build of the commit before the merge; with none to be had, return `not-checked`, origin `undetermined`, `the change is already on main, and no build from before it exists`. The adapter runs both checks where its clone holds the commits, and refuses a main build that contains the head or `merged-as`. Limit: it cannot tell a squash or rebase merge whose `merged-as` is missing, nor check anything in a clone that lacks the commits; there the reproducer's own check is all there is.

**Prove it is main before you use it.** Build tools, CI lookups and deployment names resolve "main" by their own rules (a script that picks the latest build of a branch *named* main can land on a fork's or a closed PR's head branch of that name, years old). Before deploying, installing or opening it:

1. **Read the commit the build was made from**, from one of these sources, recorded as `main-commit-source`:
   - `embedded`: the build's own metadata (a version endpoint or build footer on the web; a build-info field, `BuildConfig` value or `Info.plist` key compiled into an app);
   - `ci-metadata`: the CI run that produced the build (its run URL and commit). On the web it counts when the run's build job printed the version and commit (`build-job`), a deploy job shipped that version to the host you open (`deploy-job`), and the page served that version at the start and end of the attempts (`served-version`); no binary digest applies. A commit in the served version must be the build's commit (a host serving `…-e1f2a3b4` is the build of e1f2a3b4, whatever the record claims); a served version that is only a number is tied to the commit by the build job, which names the commit it checked out. An app often does not carry its commit, so this is the usual source on a device, and there it counts only when the SHA-256 of the app binary in the CI run's artifact (the APK, IPA or `.app` itself, not the downloaded archive around it) equals the SHA-256 of the file you install (`artifact-sha256`, `installed-sha256`). A CI API rarely gives a digest, so hash the binary you extracted; the archive's own hash may go in `artifact-zip-sha256`;
   - `deployment-record`: the deployment history of the environment (web only);
   - `local-build`: a build you made from a checkout of the commit. No artifact hash exists to compare, so the proof is the checkout itself: `git rev-parse HEAD` equal to `main-commit`, `git status --porcelain` empty before the build (`clean: true`), and the build `command` recorded (the change build may be the developer's uncommitted work, `clean: false` with `uncommitted`: the files `git status --porcelain` lists; its `commit` and `head` are the commit it stands on, which may be main's own); on a device, record the SHA-256 of the file the build produced and install that file (`installed-sha256`).
   Never the name the tool was asked for. Record the commit's date as `main-commit-date`.
2. **Check the commit is on main.** In a cache or bare clone `origin/main` may not exist, so fetch it first: `git fetch origin +refs/heads/main:refs/remotes/origin/main`. Then run `git merge-base --is-ancestor <commit> origin/main` and record `main-verified`: the command, its exit code and the `origin/main` commit it was checked against. Exit 0 is on main; exit 1 is not on main; any other exit (128: a ref or object the clone does not have) is an error of the check, not a verdict: fix the fetch and run it again, or return `not-checked` with the error.

A build whose commit you cannot read, or that is not on main, is not a main build: stop, deploy or install nothing, and return `not-checked` with what it resolved to.

**Which build each one is.** Both builds are recorded as builds, not as free text, and each is tied to its commit:

- `change-build`: `id` (the URL, or app id, version and build number), `commit` (read from the build, from the same sources as `main-commit-source`, recorded as `source`), `under-test` (the PR or branch, named as the brief names it), `head` (that PR or branch's head commit when the attempts ran) and `head-check` (how it was resolved: `git ls-remote origin <branch>`, `gh pr view <n> --json headRefOid`). CI often builds a PR merged onto main rather than its head: then record `merge-ref` (the merge commit CI built), `base` (the main commit the head was merged onto), `merge-ref-parents` (`[base, head]`, as `git rev-list --parents -n1 <merge-ref>` prints them after the merge commit) and `merge-ref-verified` (that command and its exit, 0). The commit seen in the build is still the head or the merge ref, never a third commit. When the clone lacks the merge ref, fetch it (`git fetch origin <merge-ref>`, with `--depth=2` on a shallow clone so only the merge ref and its parents come; then `git fetch origin refs/pull/<n>/merge`) and run the command again. The application's server that answers `not our ref` or `no such commit` has no such merge ref: the record is refused, and no citation stands in for it. A suite in a repository of its own gets that answer for every commit of the application, which says nothing: record the exit with `reason` and cite `elsewhere`, as below. When the ref stays out of reach for another reason (another repository, no remote, no network), record the exit with `reason` and, where CI metadata names the merge ref itself and both parents (the build job's checkout log, "HEAD is now at <merge-ref> Merge <head> into <base>"), cite it as `elsewhere`. The adapter runs the same check, fetching the same way: parents that are not that base and head are refused, and a merge ref it cannot reach is recorded with a note, its sign-off and filing refused until it is checked or `elsewhere` names both parents. The commit seen in the build equals `head` or `merge-ref`; any other commit is a build of something else (an older push, another PR), so stop and say what was found. The brief must name the same PR or branch (`PR 77`, `PR #77` and a link to `pull/77` are one name);
- `main-build`: `id` (the host or URL opened, or app id, version and build number; the main ref for a source baseline) and `commit` (read from it), equal to `main-commit`. The main build is never the change build: its commit is not the change build's `commit`, `head` or `merge-ref`, and on the web its host is not the change build's host;
- `target` on both: the kind of build (a full or partial server-rendered deploy, a federated or monolith one; a debug or release build). Compare like with like. When the kinds differ, `target-mismatch` says why the difference cannot matter to this defect; with no such reason, the pair cannot classify it.

**Drift: how far the build is from the merge-base, in either direction.** The cleanest main build is the merge-base itself. Another main build (a cached CI artifact, yesterday's deployment, main's current head) may stand in when the merge-base cannot be built, if the gap is recorded as `drift`:

- `merge-base`: the change's merge-base commit;
- `behind`: commits on the merge-base that the build lacks (`git rev-list --count <commit>..<merge-base>`); `ahead`: commits on main after the merge-base that the build has and the change build does not (`git rev-list --count <merge-base>..<commit>`); `direction`: `same`, `behind` or `ahead`. Zero both ways means the build is the merge-base: its commit must be the merge-base commit;
- `days`: the time between the build's commit date and the merge-base's commit date, either way, rounded **up** to whole days (3.01 days is 4; the same moment is 0);
- `overlap`: the hunks of those commits that touch the defect's root-cause files (`git diff <commit> <merge-base> -- <files>`), each as `file` and a one-line `summary`, and a judgement: `related` (do any of those hunks change the defect's code path: the function, string or layout the root cause names?) with its `reason`. A file touched elsewhere (an unrelated string in the same resources file, another feature in the same class) is overlap, not related overlap.

A build more than 30 days from the merge-base, or whose overlap is related, cannot classify the defect. Unrelated overlap is recorded and does not change the origin. A build with no drift recorded is never used.

**Drift outside git.** Commit counts and diffs cover only what git holds. Content the product loads at runtime (a translation dictionary served by a service, CMS entries, feature flags, remote config) can differ between the two environments while their commits agree. When the defect's code path reads such content, record each dependency in `outside-git`: `what` (the specific key or entry the defect reads, such as one dictionary key, not the whole service), how that key or entry was compared on both builds (`checked`: the key fetched from each host, the flag values read), and `same` (`yes`, `no` or `unknown`); for `no` or `unknown`, `reason` says why it cannot change this defect, or the origin is `undetermined`.

**Which build, in order.** The merge-base build comes first; a build at main's tip is the fallback, because install tooling usually reaches the tip.

1. **Before deploying, installing or opening any build**, measure the drift from the diff alone: `git diff <merge-base> origin/main -- <root-cause files>`. The root cause often names classes, string keys or resources rather than files: resolve each to its path first (`git grep -l <name>`, the resource directory for a key) and record the paths and how you found them. If those hunks are related to the defect's code path, do not use the tip: go straight to step 3. When the build used is the merge-base, this check is recorded as `tip-overlap` (`against`: the tip's commit, `files`, `resolved-by`, `hunks`, and `related` with its `reason` when there are hunks).
2. Otherwise use the build at hand (the tip, a cached artifact), measure its drift and judge its overlap as above.
3. When the build at hand has related overlap or is more than 30 days away, the next step is a build **of the merge-base** (the CI artifact of the merge-base commit, or a `local-build` of it), deployed or installed in its place (on a device, one more swap). Only when no merge-base build can be had is the origin `undetermined`, and `merge-base-build` says why (`available: false`, `reason`).

**What the grant covers.** The brief's grant is for a *main baseline* on that device: installing any build of the main branch (the tip, the merge-base, an older cached main build) as many times as the steps above need, and reinstalling the change build after. A grant that names one build file covers that file only; a second swap under it needs a new grant.

**Web UI.** The environment or deployment without the change, chosen down the ladder of [`verify-change/phase-8-negative-control.md`](verify-change/phase-8-negative-control.md) (a preview of the merge-base, a staging environment built from main's tip, a local build of main, production). Production is used only when the reproduction writes nothing: a reproduction that creates, edits or deletes data is never replayed on production, and with no other main environment the result is `not-checked` with that reason. Same browser, same viewport, same account role (another account of the same role where the environments do not share accounts), same fixture files. Record the main build by its host and the commit it serves (a version endpoint, a build footer, the CI build and deploy jobs, the deployment record), as `main-build` above; a feature or preview host of the change is never the main build. Nor is the change's own build with its **feature flag off**: the negative control may use it, but code of the change outside the flag still runs there, so a defect seen on it is not shown to be old. One host that serves both builds in turn, or under two paths, cannot be told apart by this record. In these cases, with no other main environment, the result is `not-checked` and the origin `undetermined`, with that reason.

**Platform (iOS, Android).** A debug build of the main branch, installed on the same device in place of the change build:

1. Record the change build's identity first: app id, version name and build number (`adb shell dumpsys package <appPackage>` on Android; the app's `Info.plist` values or `xcrun simctl appinfo` on iOS).
2. Obtain the main build: a local debug build of the merge-base with the project's build command, or the CI artifact of a main-branch debug build. Same app id and same signing as the change build, so it installs in place. Before installing, prove it is main and record its drift (above); a tool that resolved "main" to anything else stops the baseline here, with nothing installed.
3. Install it over the change build (`adb install -r -d <main>.apk` on Android, where `-d` allows a lower build number; `xcrun simctl install <udid> <main>.app` on a simulator, the project's device install command on a real iOS device). When the signatures differ, uninstall first; that clears the app's data, so log in again and say so.
4. Verify the installed identity is the main build's, then run the same steps, `attempts` times.
5. **Reinstall the change build and verify its identity**, also when the baseline was blocked or failed halfway. A device left on the main build makes every later run test the wrong app.

A build swap is device-wide state: no other expert uses the device while it runs, so the orchestrator dispatches that reproducer alone ([`verify-change/phase-7a-defect-confirmation.md`](verify-change/phase-7a-defect-confirmation.md) §"The brief: one reproducer per suspected defect"). Installing apps is otherwise forbidden to a device session ([`platform-inspection-protocol.md`](platform-inspection-protocol.md) §7.2); the brief that names the main build grants it for this swap and nothing else, and the return records that grant as `install-grant` (the brief and the line that grants it, and who it came from).

**API, backend or data defects.** The main build of the service that serves the request: a main deployment of it, or a local run of the main branch, with the same request and the same data.

When none of these can be had (no main build, the environment is down, the data the steps need does not exist there, the budget does not cover it), the result is `not-checked` and the reason names which.

## Attempts on main

Both classifications rest on counts, and each needs its own minimum:

- **Not seen on main (`introduced`).** A defect that showed every time on the change build needs as many attempts on main as on the change build. A defect that showed some of the time needs enough attempts on main that, at the change build's rate, it would be expected at least three times: `ceil(3 × attempts / observed)` (seen 1 in 3: nine attempts on main; seen 2 in 3: five). Fewer than that, and a clean main run proves nothing: the origin is `undetermined`, with the counts in the reason.
- **Seen on main (`pre-existing`, `worsened`, `goal-not-met`).** At least as many attempts on main as on the change build, so the two rates compare. A defect seen on main at less than half the change build's rate (1 in 3 on main against 3 in 3 on the PR) is not `pre-existing`: the change made it more frequent, so it is `worsened`, or `undetermined` when the counts are too small to tell.

Record what varied, as on the change build.

## Is it this defect?

A failing test, a red sentinel or an error screen proves that something failed, not that this defect showed. On each build, check the failure against the defect's own signature (the assertion and its message, the screen and its text, the response and its status) and record how in `identified-by` (on the change build in `reproduction`, on main in `baseline`). A failure with another signature is not an observation of this defect; count it as a failed attempt and say what it was.

**Match the claim, not the title.** The signature that counts is the defect's claim and its oracle (what the user is told or loses, against what the criterion says), not a heading or an error code that happens to be shared. On main record `signature-match`:

- `full`: main shows the claim as the change build does;
- `partial`: part of the signature matches and part differs (the same title, a reworded body that no longer makes the change build's claim); record the differing part in `signature-diff`. The origin is `undetermined`, unless the claim itself, checked against its oracle, reproduces on main: then say so (`claim-reproduced: true`) and classify as `full` would;
- `none`: what failed on main is not this defect; the result is not `reproduced`.

## The record

The reproducer's return carries a `baseline` object ([`schemas/subagent-returns/defect-repro.schema.json`](../../../schemas/subagent-returns/defect-repro.schema.json)):

| Field | Holds |
|---|---|
| `result` | what happened on main: `reproduced`, `not-reproduced`, `not-reachable` (the steps cannot be taken on main because the change adds the screen, field or endpoint they go through), `not-checked`, `not-applicable` |
| `origin` | the classification, below |
| `method` | `live` (the steps on the main build) or `source` (the main branch's code, for `real-in-source`) |
| `platform` | `web`, `android`, `ios`, `api` (the target the steps ran on); required unless the origin is `not-applicable` |
| `change-build` | `id`, `commit`, `source`, `under-test`, `head`, `head-check`, `target`, `merged-as` for a PR that is already merged, and `merge-ref` with `base` for a merge-ref build (§"The main build"); required whenever a live baseline names a main build |
| `main-build` | `id`, `commit` (equal to `main-commit`, never the change build's) and `target` |
| `target-mismatch` | when the two `target` values differ: why the difference cannot matter to this defect |
| `outside-git` | runtime content outside git the defect's code path reads: `what`, `checked`, `same`, and `reason` unless `same` is `yes` (§"The main build") |
| `main-commit`, `main-commit-date`, `main-commit-source` | the commit the main build was made from, its date, and where it was read (`kind`: `embedded`, `ci-metadata` with `ref` and, on a device, the two matching SHA-256 values or, on the web, `build-job`, `deploy-job` and `served-version`, `deployment-record`, `local-build`); required whenever a live baseline names a main build |
| `main-verified` | `command`, `exit` (must be 0) and `against` (the `origin/main` commit checked); required with `main-commit` |
| `drift` | `merge-base`, `direction`, `ahead`, `behind`, `days`, `overlap` (`hunks`, and `related` with its `reason` when there are any) and `checked` (the commands); required with `main-commit` |
| `identified-by` | how a failure on main was confirmed to be this defect (§"Is it this defect?"); required when the result is `reproduced` live |
| `goal` | for `goal-not-met`: the criterion or ticket text, quoted, that says what the change was to do |
| `criterion` | for a defect seen on main: the criterion (or ticket goal) it maps to, or `none`; a `pre-existing` defect that maps to one needs `not-the-goal`: why that criterion does not ask this change to fix it |
| `criterion-reading` | with a criterion: `change-goal` (the criterion states what this change is to do) or `still-works` (it states behaviour the change must keep) |
| `signature-match`, `signature-diff`, `claim-reproduced` | on main: `full`, `partial` or `none` (§"Is it this defect?"); the differing part for `partial` and `none`; `true` when a partial match's claim reproduces against its oracle |
| `tip-overlap` | when the build used is the merge-base: the check of step 1, made before deploying or installing (§"Which build, in order"): `against`, `files`, `resolved-by`, `hunks`, `related`, `reason` |
| `merge-base-build` | when related overlap or age left the origin `undetermined`: `available` (whether a merge-base build could be had) and `reason` |
| `install-grant` | android and ios: `brief` (the brief file), `line` (the line that grants the swap, quoted) and `granted-by` (who it came from); required whenever a main build is named for a device |
| `attempts`, `observed` | the counts on main |
| `restored` | android and ios: `true` once the change build is reinstalled and its identity verified; required whenever a main build was named for a device, also when the baseline then failed |
| `reason` | required for `undetermined` and `not-applicable`; what the classification rests on otherwise |
| `evidence` | the captures from the main build (a screenshot, the response), paths that exist; at least one for a live `pre-existing` or `worsened` |

| `origin` | When | Reported |
|---|---|---|
| `introduced` | `not-reproduced` with the attempts above, or `not-reachable` | with the ticket: in its defect list and its verdict; filed against the ticket |
| `worsened` | `reproduced`, and the change build makes it worse: more severe, on more inputs or screens, or more often | with the ticket, naming the part that exists on main and what the change added |
| `pre-existing` | `reproduced`, and the change does not make it worse (also when the change makes it milder without fixing it; say so), and the change did not set out to fix it | as an existing issue, apart from the ticket's verdict; never counts against the change |
| `goal-not-met` | `reproduced`, and the defect is that the change did not do what its ticket or a criterion says it does (a removal that did not remove, a fix that did not fix); it shows on main by construction | with the ticket: a failure of the change, in its defect list and its verdict, naming the `goal` it misses; filed against the ticket |
| `undetermined` | `not-checked`, too few attempts on main, or a main build more than 30 days from the merge-base or with related overlap | with the ticket, labelled `baseline not checked: <reason>`; never moved to existing issues without a check |
| `not-applicable` | the run tests no change | as the run reports defects, with the reason |

**Origin never changes an acceptance criterion's verdict.** A criterion the change was meant to satisfy (a change-goal) and that fails on both builds is a failed criterion of the ticket: the change did not do what it promised. The defect behind it is `goal-not-met`, never `pre-existing`, and the criterion is `fail`. The record says which criterion a defect seen on main maps to (`criterion`) and how it was read (`criterion-reading`):

- a **change-goal** criterion (what this change is to do) failing on both builds: `goal-not-met`;
- a **still-works** criterion (behaviour the change must keep, such as "the cancel path returns to checkout cleanly") failing on both builds: `pre-existing`, because the change did not break it, unless the ticket says the change was meant to fix it, which makes it `goal-not-met`. The ticket's report shows that criterion as failing on both builds, an existing issue that does not fail the change, and `not-the-goal` says why the change was not meant to fix it.

A `pre-existing` defect read against a `change-goal` criterion is refused.

## Other platforms: where else it happens

The baseline answers *did the change cause it*. A product with more than one client (a web app and native apps over the same backend) raises a second question the ticket reader needs: *where else does it happen*. When the product has other client platforms, a confirmed `bug` is also checked on each other platform's main build, with the same claim and oracle. This is a separate axis: it never changes the verdict or the origin.

**Which platforms the product has.** From the project's app context (`tests/e2e/docs/app-context.md`, `tests/platform/docs/app-context.md`), the capabilities files (`tests/capabilities/*.json`, their `platformName`), the page repository's per-platform selectors, and a `platforms` line in the brief. Record the list as `platforms`, the defect's own platform as `own` (the baseline's `platform`, where the defect was reproduced), and where the list came from as `source`. A product with one client records that one platform and checks nothing else. A defect of an API itself records `own: api`: alone (`platforms: [api]`) for a product with no client, and with the clients, each checked or accounted for, where it has them.

**The other platforms' main builds.** On the web, the environment built from main (staging, or the main preview), proven as a main build is (`deployment-record`, `embedded`, or `ci-metadata` with `build-job`, `deploy-job` and `served-version`); on a device, that platform's main-branch debug build, installed under the brief's main-baseline grant and followed by the reinstall of whatever was on the device. Run the same steps as close as the platform allows, as many times as on the change build, and match on the claim, not the title (`signature-match`, §"Is it this defect?").

**Safety on every platform.** The rules of the main build hold on each one: staging or another non-production environment only, never production for a flow that writes; an order, payment or other metered action only within the brief's budget; a device only with the grant. A platform that cannot be checked within those rules is `not-checked` with that reason.

**The record** (`cross-platform` in the return): `platforms`, `own`, `source`, and `checks`, one entry per other platform:

| `status` | Needs |
|---|---|
| `checked` | `build` with the main build's proof: `id` (the host, or app id and version), `commit`, `source` (`kind`, `ref` and the fields its kind needs, as in `main-commit-source`) and `verified` (the `--is-ancestor` command, exit 0, `against`, as in `main-verified`), `attempts`, `observed`, `signature-match`, `evidence` (paths that exist) |
| `not-applicable` | `reason` (the feature does not exist on that platform) and `checked-how` (where that was seen: the app context, that platform's page repository, the app itself) |
| `not-checked` | `reason-kind`, one of the kinds below, and the `reason` in a sentence |

The `reason-kind` values:

- `budget`: the brief's caps forbid the check (an order budget of 0, no time left);
- `safety`: the check itself would cause real effects (a real order or payment, writes to production data);
- `build-unavailable`: no main build of that platform exists or can be had;
- `environment-unavailable`: no environment serves that platform's main build;
- `device-unavailable`: no device, simulator or session to run it on, **including no grant to use or install on one**. A brief that grants no device session for Android is `device-unavailable` ("the brief grants no device session or main-build install"), not `safety`.

**What it tells the ticket.** One line per other platform, from the record: "Also reproduced on web (staging main, <commit>): 3/3", or "Android only: not reproduced on web (staging main, <commit>): 0/3", or "Not checked on iOS: no iOS main build is published". Seen on every platform suggests a shared cause (the backend, an API, shared data); seen on one suggests that client. Write that as a hypothesis ("likely a shared, backend-side cause"), never as a finding: where a defect shows is evidence about its cause, not a root cause.

A confirmed `bug` without its cross-platform record is recorded with a note; the harness refuses its sign-off and its filing until the reproducer returns the record ([`docs/harness/claude-code.md`](../../../docs/harness/claude-code.md), hook 3).

## Where it is reported

[`verify-change/reporting.md`](verify-change/reporting.md) §"9c. Reporting" (the defect list and the existing-issues list), §"9d. Filing the defects" (a pre-existing defect is a standalone bug, never a rework sub-task of the ticket), the defect audit ([`verify-change/phase-7a-defect-confirmation.md`](verify-change/phase-7a-defect-confirmation.md) §"The audit: `docs/evidence/<ticket>/defect-audit.md`"), and the ticket text ([`../../bug-report/SKILL.md`](../../bug-report/SKILL.md) §"Step 0: a confirmed verdict, or no ticket"). A reviewer refuses a defect classified without a baseline ([`../../review/SKILL.md`](../../review/SKILL.md) §"Mode 4: adversarial probe (verify-change)"), and the harness refuses to record such a confirmation ([`docs/harness/claude-code.md`](../../../docs/harness/claude-code.md), hook 3).
