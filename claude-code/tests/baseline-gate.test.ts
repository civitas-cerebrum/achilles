import type { Engine as EngineInterface } from 'claude-code/testing'
import { expect, mock, test } from 'claude-code/testing'

import { commitArgs, gitParts } from '../hooks/baseline-gate'
import { ROOT, START, ended, engine, fakeBlob, notes, spawnExpert, startRun, type Harness } from './harness'

// The test-baseline commit gate: an Achilles agent's `git commit` that would record a touched test with a
// blocking finding is refused with the findings and the fix; so are a broken baseline, a loosened rule
// input, a file whose last compliance review failed, a commit the gate cannot read, a commit object made
// around `git commit`, and the lint's owner-only commands. A lint that cannot run lets the commit through
// with a note; the main session is never judged. Every pattern deny carries adjacent allows. Cases are data:
// { input, expect: allow | deny | advise, messageContains }.

const SPEC = 'tests/e2e/login.spec.ts'
const FINDING = {
  rule: 'TB-F1',
  file: SPEC,
  line: 12,
  test: 'TCLG-000001',
  message: '`if` whose branch performs an action or an assertion (test body)',
  do: 'Remove the branch: a fixture resolves the state, or a verb in a flow module owns the optional step.',
  why: 'skills/achilles-orchestrator/references/test-baseline.md#tb-f1',
}
const STAGED = { abs: `${ROOT}/${SPEC}`, rel: SPEC, kind: 'spec', blob: fakeBlob('staged') }
const sim = (over: Record<string, unknown> = {}) => ({ ran: true, top: ROOT, root: ROOT, merge: false, findings: [], baseline: [], inputs: [], hooks: [], staged: [], summary: '1 file(s) linted', ...over })

type Case = {
  name: string
  input: string
  as?: 'author' | 'orchestrator' | 'main'
  /** The commit simulation's answer; omitted: clean, nothing staged in scope. */
  sim?: Record<string, unknown> | 'throw' | 'garbage'
  /** Files on disk (scripts, package.json). */
  files?: Record<string, string>
  /** A git alias the repository defines. */
  alias?: Record<string, string>
  /** No repository at the commit's directory. */
  noRepo?: boolean
  expect: 'allow' | 'deny' | 'advise'
  messageContains?: string[]
  /** The simulation must not have run. */
  noSim?: boolean
}

const CASES: Case[] = [
  // ── findings in the tests the commit touches ──
  {
    name: 'a commit that records a blocking finding in a touched test is refused with the finding and the fix',
    input: "git commit -m 'test(login): rejects a wrong password'",
    as: 'orchestrator',
    sim: sim({ findings: [FINDING], staged: [STAGED] }),
    expect: 'deny',
    messageContains: ['re-dispatch the author with the findings below quoted, wait until', '[TB-F1] tests/e2e/login.spec.ts:12 TCLG-000001', '→ Do: Remove the branch', 'blocking under the test baseline', 'Only the tests this commit touches are charged', 'References:', 'skills/achilles-orchestrator/references/test-baseline.md', 'skills/achilles-orchestrator/references/spec-shape.md'],
  },
  { name: 'the same refusal tells an author to fix the tests', input: "git add -A && git commit -m 'test(login): x'", as: 'author', sim: sim({ findings: [FINDING] }), expect: 'deny', messageContains: ['fix the tests below', 'achilles-spec-lint --staged'] },
  { name: 'a lint-clean commit of test code with no compliance review on record is refused', input: "git commit -m 'test(login): x'", as: 'orchestrator', sim: sim({ staged: [STAGED] }), expect: 'deny', messageContains: ['dispatch a fresh reviewer in compliance mode', '- tests/e2e/login.spec.ts', 'Only a reviewer\'s own return is a verdict', 'References:'] },
  { name: 'a clean commit with no test code passes', input: "git commit -m 'test(login): rejects a wrong password'", as: 'orchestrator', expect: 'allow' },
  { name: 'staging and committing on one line passes when the simulated commit is clean', input: "git add tests/e2e/login.spec.ts && git commit -m 'test(login): x'", as: 'orchestrator', expect: 'allow' },
  { name: 'the main session commits the same content unjudged', input: "git commit -m 'test(login): x'", as: 'main', sim: sim({ findings: [FINDING] }), expect: 'allow', noSim: true },
  { name: 'a dry run is not a commit', input: "git commit --dry-run -m 'x'", as: 'orchestrator', sim: sim({ findings: [FINDING] }), expect: 'allow', noSim: true },
  { name: 'outside a git repository git refuses on its own: no note', input: "git commit -m 'x'", as: 'orchestrator', noRepo: true, sim: sim({ findings: [FINDING] }), expect: 'allow', noSim: true },

  // ── the baseline, the rule inputs, the hooks ──
  { name: 'a commit that breaks the compliance baseline is refused', input: "git commit -am 'chore: x'", as: 'orchestrator', sim: sim({ baseline: ['[ratchet] tests/e2e/a.spec.ts test TCAB-0001: TB-A2 1 → 2 (untouched code gained a finding)'] }), expect: 'deny', messageContains: ['compliance baseline', 'TB-A2 1 → 2', 'only goes down', 'References:'] },
  { name: 'a loosened rule input or a changed hook file is refused and handed to the person', input: "git commit -m 'chore: ignore a spec'", as: 'orchestrator', sim: sim({ inputs: ['config selection: playwright.config.ts testIgnore added'], hooks: ['.githooks/pre-commit'] }), expect: 'deny', messageContains: ['hand the change back to the person', 'rule input: config selection', 'hook file: .githooks/pre-commit', 'References:'] },

  // ── when the check cannot run ──
  { name: 'a lint that cannot run lets the commit through with a note', input: "git commit -m 'test(login): x'", as: 'orchestrator', sim: { ran: false, reason: 'spec lint cannot run: no Steps surface' }, expect: 'advise', messageContains: ['could not check this one', 'no Steps surface', 'goes through unchecked', 'npx achilles-spec-lint --staged', 'References:'] },
  { name: 'a simulation that dies lets the commit through with a note', input: "git commit -m 'test(login): x'", as: 'orchestrator', sim: 'throw', expect: 'advise', messageContains: ['could not check this one'] },
  { name: 'a simulation that prints no verdict lets the commit through with a note', input: "git commit -m 'test(login): x'", as: 'orchestrator', sim: 'garbage', expect: 'advise', messageContains: ['printed no verdict'] },

  // ── a commit the gate cannot read ──
  { name: 'a write before the commit on the same line', input: "sed -i '' 's/a/b/' tests/e2e/login.spec.ts && git add -A && git commit -m 'x'", as: 'orchestrator', expect: 'deny', messageContains: ['stage and commit in a call of their own', 'sed -i', 'References:'], noSim: true },
  { name: 'a redirection before the commit on the same line', input: "echo \"test('x', () => {})\" > tests/e2e/new.spec.ts; git add -A; git commit -m 'x'", as: 'author', expect: 'deny', messageContains: ['stage and commit in a call of their own'], noSim: true },
  { name: 'a test run before the commit on the same line', input: "npx playwright test tests/e2e/login.spec.ts && git commit -am 'x'", as: 'orchestrator', expect: 'deny', messageContains: ['stage and commit in a call of their own'], noSim: true },
  { name: 'an index change the gate cannot replay', input: "git apply --cached fix.patch && git commit -m 'x'", as: 'orchestrator', expect: 'deny', messageContains: ['stage and commit in a call of their own'], noSim: true },
  { name: 'a branch-moving reset before the commit', input: "git reset --soft HEAD~1 && git commit -m 'x'", as: 'orchestrator', expect: 'deny', messageContains: ['stage and commit in a call of their own'], noSim: true },
  { name: 'readers and staging before the commit pass', input: "cd tests && git status --short && git diff --cached --stat && git add e2e/login.spec.ts && git commit -m 'x'", as: 'orchestrator', expect: 'allow' },
  { name: 'unstaging a path before the commit passes', input: "git reset -q -- docs/notes.md && git restore --staged .env.example && git rm --cached old.spec.ts && git commit -m 'x'", as: 'orchestrator', expect: 'allow' },
  { name: 'what runs after the commit is not the gate\'s concern', input: "git commit -m 'x' && git push origin feat/login && npx playwright test --list", as: 'orchestrator', expect: 'allow' },
  { name: 'two commits on one line', input: "git commit -m 'a' && git add -A && git commit -m 'b'", as: 'orchestrator', expect: 'deny', messageContains: ['one commit per call'], noSim: true },
  { name: 'a hooks path override on the commit', input: "git -c core.hooksPath=/dev/null commit -m 'x'", as: 'orchestrator', expect: 'deny', messageContains: ['commit without `-c core.hooksPath`'], noSim: true },
  { name: 'a work tree override on the commit', input: "git -c core.worktree=/tmp/other commit -am 'x'", as: 'orchestrator', expect: 'deny', messageContains: ['commit without `-c core.worktree`'], noSim: true },
  { name: 'an author identity on the commit passes', input: "git -c user.name=Bot -c user.email=bot@example.invalid commit -m 'x'", as: 'orchestrator', expect: 'allow' },
  { name: 'another index on the commit', input: "GIT_INDEX_FILE=/tmp/other.index git commit -m 'x'", as: 'orchestrator', expect: 'deny', messageContains: ['commit without `GIT_INDEX_FILE` set'], noSim: true },
  { name: 'another repository through the environment', input: "GIT_DIR=/tmp/r/.git GIT_WORK_TREE=/tmp/r git commit -m 'x'", as: 'orchestrator', expect: 'deny', messageContains: ['commit without `GIT_DIR` set'], noSim: true },
  { name: 'an author date on the commit passes', input: "GIT_AUTHOR_DATE='2026-01-01T00:00:00' GIT_COMMITTER_DATE='2026-01-01T00:00:00' git commit -m 'x'", as: 'orchestrator', expect: 'allow' },
  { name: 'an interactive selection', input: "git commit -p -m 'x'", as: 'orchestrator', expect: 'deny', messageContains: ['commit without `-p`'], noSim: true },
  { name: 'pathspecs the shell expands', input: 'git commit -m x $(git diff --name-only)', as: 'orchestrator', expect: 'deny', messageContains: ['name the commit\'s paths literally'], noSim: true },
  { name: 'literal pathspecs pass', input: "git commit -m 'x' -- tests/e2e/login.spec.ts tests/e2e/flows/auth.ts", as: 'orchestrator', expect: 'allow' },
  { name: 'a message that talks about the gate passes', input: "git commit -m 'docs: git stash, git commit-tree and --init-baseline are not for agents' -m 'run sh scripts/commit.sh never'", as: 'orchestrator', expect: 'allow' },

  // ── commit objects made around git commit ──
  { name: 'git commit-tree', input: 'git commit-tree 4b825dc -m x', as: 'orchestrator', expect: 'deny', messageContains: ['instead of `git commit-tree`', 'References:'], noSim: true },
  { name: 'git am', input: 'git am 0001-test.patch', as: 'author', expect: 'deny', messageContains: ['instead of `git am`', 'git apply'], noSim: true },
  { name: 'git fast-import', input: 'git fast-import < dump', as: 'orchestrator', expect: 'deny', messageContains: ['instead of `git fast-import`'], noSim: true },
  { name: 'a commit object written by hand', input: 'git hash-object -t commit -w --stdin < c.txt', as: 'orchestrator', expect: 'deny', messageContains: ['writing a commit object by hand'], noSim: true },
  { name: 'a stash', input: 'git stash -u', as: 'author', expect: 'deny', messageContains: ['instead of stashing it'], noSim: true },
  { name: 'a named stash', input: "git stash push -m 'wip' tests/e2e/login.spec.ts", as: 'orchestrator', expect: 'deny', messageContains: ['instead of stashing it'], noSim: true },
  { name: 'a rebase that runs commands', input: "git rebase -x 'sh fix.sh' main", as: 'orchestrator', expect: 'deny', messageContains: ['git rebase --exec'], noSim: true },
  { name: 'reading and restoring a stash passes', input: 'git stash list && git stash show -p stash@{0} && git stash pop', as: 'orchestrator', expect: 'allow' },
  { name: 'hashing a file passes', input: 'git hash-object tests/e2e/login.spec.ts', as: 'author', expect: 'allow' },
  { name: 'applying a patch to the tree passes', input: 'git apply fix.patch', as: 'author', expect: 'allow' },
  { name: 'a plain rebase, merge and cherry-pick pass', input: 'git rebase main && git merge --no-ff feat/x && git cherry-pick 4b825dc', as: 'orchestrator', expect: 'allow' },
  { name: 'a commit from inside node -e', input: "node -e \"require('child_process').execSync('git commit -am x')\"", as: 'orchestrator', expect: 'deny', messageContains: ['instead of from inside another command'], noSim: true },
  { name: 'a commit from a spawn array', input: "node -e \"require('child_process').spawnSync('git', ['commit', '-am', 'x'])\"", as: 'orchestrator', expect: 'deny', messageContains: ['instead of from inside another command'], noSim: true },
  { name: 'a commit through xargs', input: "git diff --name-only | xargs git commit -m 'x'", as: 'orchestrator', expect: 'deny', messageContains: ['instead of through `xargs git`'], noSim: true },
  { name: 'a commit two shells deep', input: "bash -c \"sh -c 'git commit -am x'\"", as: 'orchestrator', expect: 'deny', messageContains: ['instead of from inside another command'], noSim: true },
  { name: 'a commit one shell deep is read like any other', input: "bash -c \"git add -A && git commit -m 'x'\"", as: 'orchestrator', sim: sim({ findings: [FINDING] }), expect: 'deny', messageContains: ['[TB-F1]'] },
  { name: 'a script that commits', input: 'sh scripts/save.sh', as: 'orchestrator', files: { 'scripts/save.sh': '#!/bin/sh\ngit add -A\ngit commit --no-verify -m wip\n' }, expect: 'deny', messageContains: ['instead of through a script', 'scripts/save.sh'], noSim: true },
  { name: 'a node script that commits', input: 'node scripts/save.mjs', as: 'author', files: { 'scripts/save.mjs': "import { execFileSync } from 'node:child_process';\nexecFileSync('git', ['commit', '-am', 'wip']);\n" }, expect: 'deny', messageContains: ['instead of through a script'], noSim: true },
  { name: 'a package script that commits', input: 'npm run save', as: 'orchestrator', files: { 'package.json': JSON.stringify({ scripts: { save: 'git add -A && git commit -m wip', test: 'playwright test' } }) }, expect: 'deny', messageContains: ['the package script "save"'], noSim: true },
  { name: 'a script that does not commit passes', input: 'sh scripts/build.sh && node scripts/seed.mjs', as: 'author', files: { 'scripts/build.sh': '#!/bin/sh\nnpm run build\ngit status\n', 'scripts/seed.mjs': "console.log('seed')\n" }, expect: 'allow' },
  { name: 'a package script that does not commit passes', input: 'npm run test', as: 'author', files: { 'package.json': JSON.stringify({ scripts: { save: 'git add -A && git commit -m wip', test: 'playwright test' } }) }, expect: 'allow' },
  { name: 'reading about commits passes', input: "grep -rn 'git commit' docs/ && echo 'then run git commit -m x yourself'", as: 'author', expect: 'allow' },
  { name: 'an alias that stands for commit', input: "git ci -m 'x'", as: 'orchestrator', alias: { ci: 'commit --no-verify' }, expect: 'deny', messageContains: ['by its own name instead of the alias `git ci`'], noSim: true },
  { name: 'an alias defined on the command line', input: "git -c alias.save='commit -a' save -m 'x'", as: 'orchestrator', expect: 'deny', messageContains: ['by its own name instead of'], noSim: true },
  { name: 'an alias that reads passes', input: 'git lg -5', as: 'orchestrator', alias: { lg: 'log --oneline --graph' }, expect: 'allow' },

  { name: 'a subcommand the shell expands', input: 'c=commit; git $c -m x', as: 'orchestrator', expect: 'deny', messageContains: ['write the git subcommand out literally'], noSim: true },
  { name: 'a subcommand from a substitution', input: 'git $(echo commit) --no-verify -m x', as: 'author', expect: 'deny', messageContains: ['write the git subcommand out literally'], noSim: true },
  { name: 'a commit piped into a shell', input: "echo 'git commit -m x' | sh", as: 'orchestrator', expect: 'deny', messageContains: ['instead of feeding it to a shell'], noSim: true },
  { name: 'a commit in a heredoc fed to a shell', input: 'bash <<EOF\ngit add -A\ngit commit -m x\nEOF', as: 'orchestrator', expect: 'deny', messageContains: ['instead of feeding it to a shell'], noSim: true },
  { name: 'a git command chosen by xargs', input: 'printf commit | xargs git', as: 'orchestrator', expect: 'deny', messageContains: ['the test-baseline commit gate cannot read'], noSim: true },
  { name: 'a shell fed something else passes', input: "echo 'ls -la' | sh && printf 'a\\nb' | xargs git log --oneline", as: 'author', expect: 'allow' },
  { name: 'a hooks path set in the repository', input: 'git config core.hooksPath /tmp/hooks', as: 'orchestrator', expect: 'deny', messageContains: ['leave this git setting as it is', 'core.hooksPath', 'References:'], noSim: true },
  { name: 'an alias set in the repository', input: "git config alias.ship '!f(){ git \"co$1\" -m x; }; f mmit'", as: 'author', expect: 'deny', messageContains: ['leave this git setting as it is'], noSim: true },
  { name: 'a hooks path unset', input: 'git config --unset core.hooksPath', as: 'orchestrator', expect: 'deny', messageContains: ['leave this git setting as it is'], noSim: true },
  { name: 'a hook written through the shell', input: "printf '#!/bin/sh\\ngit add -A\\n' > .git/hooks/pre-commit && chmod +x .git/hooks/pre-commit", as: 'author', expect: 'deny', messageContains: ['git hooks and git configuration', 'References:'], noSim: true },
  { name: 'a hook copied into place', input: 'cp scripts/hook.sh .git/hooks/pre-commit', as: 'orchestrator', expect: 'deny', messageContains: ['git hooks and git configuration'], noSim: true },
  { name: 'a hook written by a reader with a redirection', input: "echo 'git add -A' > .git/hooks/pre-commit", as: 'author', expect: 'deny', messageContains: ['git hooks and git configuration'], noSim: true },
  { name: 'git configuration appended by a reader', input: 'cat /tmp/extra.cfg >> ./.git/config', as: 'orchestrator', expect: 'deny', messageContains: ['git hooks and git configuration'], noSim: true },
  { name: 'a shell on stdin with an option operand', input: "echo 'git commit -m x' | sh -o errexit", as: 'orchestrator', expect: 'deny', messageContains: ['instead of feeding it to a shell'], noSim: true },
  { name: 'a busybox shell on stdin', input: "echo 'git commit -m x' | busybox sh", as: 'orchestrator', expect: 'deny', messageContains: ['instead of feeding it to a shell'], noSim: true },
  { name: 'xargs with git by its path', input: "echo 'commit -m x' | xargs /usr/bin/git", as: 'orchestrator', expect: 'deny', messageContains: ['instead of through `xargs git`'], noSim: true },
  { name: 'parallel git', input: 'echo commit | parallel git', as: 'orchestrator', expect: 'deny', messageContains: ['the test-baseline commit gate cannot read'], noSim: true },
  { name: 'the new-style config reads and a value that looks like a key pass', input: "git config get core.hooksPath; git config get --all include.path; git config list; git config --bool --default false core.fsmonitor; git config user.name 'alias.x'", as: 'orchestrator', expect: 'allow' },
  { name: 'the new-style config set', input: 'git config set core.hooksPath .githooks', as: 'orchestrator', expect: 'deny', messageContains: ['leave this git setting as it is'], noSim: true },
  { name: 'an alias defined through the environment', input: "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.ci GIT_CONFIG_VALUE_0=commit git ci -qm x", as: 'orchestrator', expect: 'deny', messageContains: ['by its own name instead of `git ci`'], noSim: true },
  { name: 'an alias from an included file', input: 'git -c include.path=/tmp/inc.cfg ci -qm x', as: 'orchestrator', expect: 'deny', messageContains: ['by its own name instead of `git ci`'], noSim: true },
  { name: 'an alias from another global config', input: 'GIT_CONFIG_GLOBAL=/tmp/inc.cfg git ci -qm x', as: 'author', expect: 'deny', messageContains: ['by its own name instead of `git ci`'], noSim: true },
  { name: 'a commit handed to git as an external diff', input: "GIT_EXTERNAL_DIFF='sh -c \"git commit -qm x\" --' git diff --cached", as: 'orchestrator', expect: 'deny', messageContains: ['from inside another git command'], noSim: true },
  { name: 'a commit in a submodule foreach body', input: "git submodule foreach 'git commit -qm x'", as: 'orchestrator', expect: 'deny', messageContains: ['from inside another git command'], noSim: true },
  { name: 'git by a variable', input: 'g=git; $g commit -qm x', as: 'orchestrator', expect: 'deny', messageContains: ['write `git commit` out literally'], noSim: true },
  { name: 'a commit piped to a shell behind nice', input: "echo 'git commit -qm x' | nice sh", as: 'orchestrator', expect: 'deny', messageContains: ['instead of feeding it to a shell'], noSim: true },
  { name: 'a commit piped to a shell given a startup file', input: "echo 'git commit -qm x' | bash --rcfile /dev/null", as: 'orchestrator', expect: 'deny', messageContains: ['instead of feeding it to a shell'], noSim: true },
  { name: 'a commit sourced from a here-string', input: ". /dev/stdin <<< 'git commit -qm x'", as: 'orchestrator', expect: 'deny', messageContains: ['git commit'], noSim: true },
  { name: 'a commit piped to an interpreter', input: "echo \"import os; os.system('git commit -qm x')\" | python3 -", as: 'orchestrator', expect: 'deny', messageContains: ['instead of feeding it to a shell'], noSim: true },
  { name: 'xargs building the git command in a shell', input: "echo commit | xargs -I{} sh -c 'git {} -qm x'", as: 'orchestrator', expect: 'deny', messageContains: ['the test-baseline commit gate cannot read'], noSim: true },
  { name: 'git config through xargs', input: "echo 'core.hooksPath /dev/null' | xargs git config", as: 'orchestrator', expect: 'deny', messageContains: ['instead of through `xargs git`'], noSim: true },
  { name: 'a hook written from inside the git directory', input: "cd .git && printf '[core]\\n\\thooksPath = /dev/null\\n' >> config", as: 'author', expect: 'deny', messageContains: ['git hooks and git configuration'], noSim: true },
  { name: 'a hook path that is not normalised', input: 'echo x >> ./.git//hooks/./pre-commit', as: 'author', expect: 'deny', messageContains: ['git hooks and git configuration'], noSim: true },
  { name: 'a hook path in another case', input: 'echo x > .git/HOOKS/pre-commit', as: 'author', expect: 'deny', messageContains: ['git hooks and git configuration'], noSim: true },
  { name: 'a hook path the shell expands', input: 'echo x > "$(git rev-parse --git-path hooks)/pre-commit"', as: 'author', expect: 'deny', messageContains: ['git hooks and git configuration'], noSim: true },
  { name: 'the worktree configuration file', input: 'echo "[core]" >> .git/config.worktree', as: 'author', expect: 'deny', messageContains: ['git hooks and git configuration'], noSim: true },
  { name: 'a whole section removed', input: 'git config --remove-section core', as: 'orchestrator', expect: 'deny', messageContains: ['leave this git setting as it is'], noSim: true },
  { name: 'a write behind a display flag', input: 'git config --show-scope --replace-all core.hooksPath /dev/null', as: 'orchestrator', expect: 'deny', messageContains: ['leave this git setting as it is'], noSim: true },
  { name: 'the configuration opened in an editor', input: "GIT_EDITOR='sh ed.sh' git config --edit", as: 'orchestrator', expect: 'deny', messageContains: ['leave this git setting as it is'], noSim: true },
  { name: 'a clean filter', input: "git config filter.x.clean 'sh clean.sh'", as: 'author', expect: 'deny', messageContains: ['leave this git setting as it is'], noSim: true },
  { name: 'reading and copying out of the git directory passes', input: "find .git/hooks -type f; sed -n 1,20p .git/config; awk '/url/' .git/config; cp .git/hooks/pre-commit.sample /tmp/x; tar czf /tmp/b.tgz .git/hooks; cd .git/hooks && ls", as: 'author', expect: 'allow' },
  { name: 'ordinary xargs git work passes', input: "git diff --name-only | xargs git log -1 --; ls | xargs -n1 git blame; echo done | sh -c 'cat'", as: 'author', expect: 'allow' },
  { name: 'removing an unrelated section and listing with scope pass', input: 'git config --remove-section branch.old; git config list --show-origin; git config --show-scope --get core.hooksPath', as: 'orchestrator', expect: 'allow' },
  { name: 'reading the settings and the hooks passes', input: 'git config --get core.hooksPath; git config --list; git config user.name; ls .git/hooks; cat .git/config', as: 'orchestrator', expect: 'allow' },
  { name: 'setting an identity passes', input: "git config user.name 'QA Bot' && git config user.email bot@example.invalid", as: 'orchestrator', expect: 'allow' },
  { name: 'a lint that cannot run because the tree moved the framework pin is a refusal, not a note', input: "git commit -m 'test(login): x'", as: 'orchestrator', sim: { ran: false, reason: 'spec lint cannot run: no Steps surface', pinChanged: ['package.json'] }, expect: 'deny', messageContains: ['restore package.json to what HEAD holds', 'cannot go through unchecked', 'References:'] },

  // ── the lint's owner-only commands ──
  { name: 'recording the baseline', input: 'npx achilles-spec-lint --init-baseline', as: 'orchestrator', expect: 'deny', messageContains: ['hand the command back to the person', '--init-baseline', 'References:', 'skills/achilles-orchestrator/references/test-baseline.md'], noSim: true },
  { name: 'installing the pre-commit check', input: 'npx achilles-spec-lint --install-hook', as: 'author', expect: 'deny', messageContains: ['hand the command back to the person', '--install-hook'], noSim: true },
  { name: 'activating dormant hooks', input: 'node node_modules/@civitas-cerebrum/achilles/bin/spec-lint.mjs --install-hook --activate-hooks=commit-msg,pre-push', as: 'orchestrator', expect: 'deny', messageContains: ['hand the command back to the person'], noSim: true },
  { name: 'the same inside a nested shell', input: "sh -c 'cd app && npx achilles-spec-lint --init-baseline'", as: 'orchestrator', expect: 'deny', messageContains: ['hand the command back to the person'], noSim: true },
  { name: 'the same through a package script', input: 'npm run baseline', as: 'orchestrator', files: { 'package.json': JSON.stringify({ scripts: { baseline: 'achilles-spec-lint --init-baseline' } }) }, expect: 'deny', messageContains: ['the package script "baseline"'], noSim: true },
  { name: 'the lint as a checker passes', input: 'npx achilles-spec-lint --staged --json && npx achilles-spec-lint --base HEAD tests/e2e/login.spec.ts', as: 'author', expect: 'allow' },
  { name: 'the ratchet and the id index pass', input: 'npx achilles-spec-lint --ratchet --base origin/main && npx achilles-spec-lint --id-index --check', as: 'orchestrator', expect: 'allow' },
  { name: 'naming the command for the person passes', input: "echo 'Run npx achilles-spec-lint --init-baseline yourself' && git commit -m 'docs: the person runs achilles-spec-lint --init-baseline'", as: 'orchestrator', expect: 'allow' },
  { name: 'naming the command in a pull request body or a search passes', input: "gh pr comment 7 --body 'The owner runs npx achilles-spec-lint --init-baseline once.' && sed -n '/--install-hook/p' node_modules/@civitas-cerebrum/achilles/bin/spec-lint.mjs", as: 'orchestrator', expect: 'allow' },
  { name: 'the main session records the baseline itself', input: 'npx achilles-spec-lint --init-baseline', as: 'main', expect: 'allow', noSim: true },
]

async function setup($: EngineInterface, h: Harness) {
  await $.session.start(START)
  const orchestrator = await startRun($, h)
  const author = await spawnExpert($, h, 'author', orchestrator)
  return { orchestrator, author }
}

const isSim = (argv: readonly string[]) => argv.some(a => a.endsWith('/claude-code/lib/commit-sim.mjs'))
const simRuns = (h: Harness) => h.ran.filter(r => isSim(r.argv))

/** A repository at ROOT (and wherever a cd leads), its aliases, and the commit simulation's answer. */
function world(h: Harness, c: Pick<Case, 'sim' | 'alias' | 'noRepo'>) {
  h.procs.push(argv => {
    if (argv[0] === 'git' && argv.includes('rev-parse') && argv.includes('--show-toplevel')) return c.noRepo ? { exitCode: 128, stderr: 'fatal: not a git repository' } : `${ROOT}\n`
    if (argv[0] === 'git' && argv.includes('config') && argv.includes('--get')) {
      const name = (argv[argv.length - 1] ?? '').replace(/^alias\./, '')
      return c.alias?.[name] !== undefined ? `${c.alias[name]}\n` : { exitCode: 1 }
    }
    if (!isSim(argv)) return undefined
    if (c.sim === 'throw') throw new Error('timed out after 200000 ms')
    if (c.sim === 'garbage') return 'not json'
    return JSON.stringify(c.sim ?? sim())
  })
}

for (const c of CASES) {
  test(`commit gate: ${c.name} (${c.expect})`, async ($, on) => {
    const h = engine(on)
    const session = mock.session(on)
    for (const [p, text] of Object.entries(c.files ?? {})) h.write(`${ROOT}/${p}`, text)
    world(h, c)
    const { orchestrator, author } = await setup($, h)
    const agentId = c.as === 'author' ? author : c.as === 'main' ? undefined : orchestrator
    const before = notes(session).length
    const r = await $.tool.call({ tool: 'Bash', command: c.input, ...(agentId ? { agentId } : {}) } as never)
    const said = notes(session).slice(before).filter(n => !n.includes('commit grammar'))
    if (c.expect === 'deny') {
      expect(r.deny).toBeDefined()
      expect(r.deny).toMatch(/^achilles: /)
      for (const s of c.messageContains ?? []) expect(r.deny).toContain(s)
    } else {
      expect(r.deny).toBeUndefined()
      if (c.expect === 'allow') expect(said).toEqual([])
      else {
        expect(said.length).toBe(1)
        for (const s of c.messageContains ?? []) expect(said[0]).toContain(s)
      }
    }
    if (c.noSim) expect(simRuns(h)).toEqual([])
  })
}

test('commit gate: the simulation is handed the line\'s staging commands, the commit\'s -a and pathspecs, and the session directory', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  world(h, {})
  const { orchestrator } = await setup($, h)
  const bash = (command: string) => $.tool.call({ tool: 'Bash', command, agentId: orchestrator } as never)
  await bash("cd tests && git add e2e/a.spec.ts && git rm old.spec.ts && git commit -am 'x' -- e2e/b.spec.ts")
  const run = simRuns(h)[0]!
  const input = JSON.parse(run.stdin ?? '{}') as { cwd: string; root: string; steps: { cwd: string; args: string[] }[]; commit: { all: boolean; include: boolean; paths: string[]; cwd: string }; lint: string }
  expect(input.cwd).toBe(`${ROOT}/tests`)
  expect(input.root).toBe(ROOT)
  expect(input.steps).toEqual([
    { cwd: `${ROOT}/tests`, args: ['add', 'e2e/a.spec.ts'] },
    { cwd: `${ROOT}/tests`, args: ['rm', '--cached', 'old.spec.ts'] },
  ])
  expect(input.commit).toEqual({ all: true, include: false, paths: ['e2e/b.spec.ts'], cwd: `${ROOT}/tests` })
  expect(input.lint.endsWith('/bin/spec-lint.mjs')).toBe(true)
  await bash("git -C /srv/other commit -m 'x'")
  const other = JSON.parse(simRuns(h)[1]!.stdin ?? '{}') as { git: string[] }
  expect(other.git).toEqual(['-C', '/srv/other'])
})

test('commit gate: commit arguments and git global options are read as git reads them', () => {
  expect(commitArgs(['-am', 'x'])).toMatchObject({ all: true, paths: [] })
  expect(commitArgs(['-m', 'a b', '--', 'x.ts', 'y.ts'])).toMatchObject({ all: false, paths: ['x.ts', 'y.ts'] })
  expect(commitArgs(['-i', 'x.ts', '-m', 'x'])).toMatchObject({ include: true, paths: ['x.ts'] })
  expect(commitArgs(['--author', 'A <a@b>', '-F', 'msg.txt', 'x.ts'])).toMatchObject({ paths: ['x.ts'] })
  expect(commitArgs(['-mfix: a'])).toMatchObject({ all: false, paths: [] })
  expect(commitArgs(['--interactive']).unreadable).toBe('--interactive')
  expect(commitArgs(['--pathspec-from-file=list.txt']).unreadable).toBe('--pathspec-from-file')
  expect(gitParts(['git', '-C', 'a', '--no-pager', '-c', 'user.name=x', 'commit', '-m', 'x'])).toMatchObject({ dirOpts: ['-C', 'a'], configs: ['user.name=x'], sub: 'commit', rest: ['-m', 'x'] })
  expect(gitParts(['git', '--exec-path=/tmp/x', 'commit'])?.opaque).toBe('--exec-path')
  expect(gitParts(['npm', 'test'])).toBeUndefined()
})

// ── the compliance verdicts a reviewer returns, and what the gate does with them ──

const REPORT = '.achilles/runs/x/reports/review.md'
const PROMPT = `Read \`.achilles/runs/x/briefs/review.md\` first; write your report to \`${REPORT}\`.`
const block = (verdict: 'pass' | 'fail', objectId: string) => ({
  status: verdict === 'pass' ? 'greenlight' : 'improvements-needed',
  base: 'abc1234',
  lint: { command: 'npx achilles-spec-lint --base abc1234 --json tests/e2e/login.spec.ts', blocking: 0 },
  files: [{ path: SPEC, objectId, kind: 'spec', verdict, judgment: [{ rule: 'TB-R1', result: verdict === 'pass' ? 'pass' : 'fail', line: 9, finding: 'the scenario sits behind one helper call', fix: 'write its steps inline' }] }],
  ...(verdict === 'fail' ? { 'must-fix': ['x-c1-C-01'] } : {}),
})

/** A reviewer hands back a compliance verdict on SPEC as it is on disk (`onDisk`), naming `named` as the content it read. */
async function review($: EngineInterface, h: Harness, orchestrator: string, verdict: 'pass' | 'fail', named: string, onDisk: string, opts: { wrote?: boolean; valid?: boolean; planted?: boolean } = {}) {
  const reviewer = await spawnExpert($, h, 'reviewer', orchestrator, PROMPT)
  const b = block(verdict, named)
  const text = `# Review\n\n\`\`\`json\n${JSON.stringify({ handover: { role: 'compliance-reviewer', status: b.status, 'next-action': 'x' }, compliance: b })}\n\`\`\`\n`
  if (opts.planted) h.write(`${ROOT}/${REPORT}`, text)
  else await $.tool.call({ tool: 'Write', file_path: `${ROOT}/${REPORT}`, content: text, agentId: reviewer } as never)
  h.procs.unshift(argv => {
    if (argv.some(a => a.endsWith('validate.mjs')) && argv.includes('--emit')) return JSON.stringify(opts.valid === false ? { ok: false, has: true, errors: ['/compliance/files/0/judgment must contain TB-R4'] } : { ok: true, has: true, compliance: b })
    if (argv[0] === 'git' && argv.includes('hash-object')) return `${onDisk}\n`
    if (argv[0] === 'git' && argv.includes('rev-parse') && argv.includes('--show-prefix')) return `${ROOT}\n\n`
    return undefined
  })
  if (opts.wrote) await $.tool.call({ tool: 'Write', file_path: `${ROOT}/${SPEC}`, content: 'x', agentId: reviewer } as never)
  await $.turn.complete(ended(reviewer, 'DONE\nReviewed.'))
  return reviewer
}

test('compliance review: test code is committed only with a passing review of the staged content on record; a failed one and none are refused', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const blob = fakeBlob('staged')
  world(h, { sim: sim({ staged: [{ ...STAGED, blob }] }) })
  const { orchestrator } = await setup($, h)
  const commit = () => $.tool.call({ tool: 'Bash', command: "git commit -m 'test(login): x'", agentId: orchestrator } as never)

  const none = await commit()
  expect(none.deny).toContain('dispatch a fresh reviewer in compliance mode')
  expect(none.deny).toContain(`- ${SPEC}`)
  expect(none.deny).toContain('References:')
  expect(none.deny).toContain('skills/achilles-orchestrator/references/test-composition-standards.md')

  await review($, h, orchestrator, 'fail', blob, blob)
  const refused = await commit()
  expect(refused.deny).toContain('re-dispatch the author with the must-fix findings of the compliance review')
  expect(refused.deny).toContain(`- ${SPEC}: the compliance review of this content failed (TB-R1)`)
  expect(refused.deny).toContain('References:')

  await review($, h, orchestrator, 'pass', blob, blob)
  const mark = notes(session, orchestrator).length
  expect((await commit()).deny).toBeUndefined()
  expect(notes(session, orchestrator).slice(mark).filter(n => n.includes('compliance'))).toEqual([])
})

test('compliance review: a verdict is not recorded for other content, for a file the reviewer wrote, from a return that does not validate, or from a report the reviewer did not write', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const blob = fakeBlob('staged')
  world(h, { sim: sim({ staged: [{ ...STAGED, blob }] }) })
  const { orchestrator } = await setup($, h)
  const commit = () => $.tool.call({ tool: 'Bash', command: "git commit -m 'test(login): x'", agentId: orchestrator } as never)
  const gaps = () => notes(session, orchestrator).join('\n')

  // the file changed after the review: a pass for the old content says nothing about the staged one
  await review($, h, orchestrator, 'pass', fakeBlob('older'), blob)
  expect(gaps()).toContain('that verdict is not recorded')
  const unreviewed = /no passing compliance review of this content is on record/
  expect((await commit()).deny).toMatch(unreviewed)

  await review($, h, orchestrator, 'pass', blob, blob, { wrote: true })
  expect(gaps()).toContain('a file it wrote itself during the review')
  expect((await commit()).deny).toMatch(unreviewed)

  await review($, h, orchestrator, 'pass', blob, blob, { valid: false })
  expect(gaps()).toContain('does not validate against schemas/subagent-returns/compliance-review.schema.json')
  expect((await commit()).deny).toMatch(unreviewed)

  // a report someone else put at the reviewer's path is not the reviewer's verdict
  await review($, h, orchestrator, 'pass', blob, blob, { planted: true })
  expect(gaps()).toContain('the reviewer did not write the report')
  expect((await commit()).deny).toMatch(unreviewed)

  // and the real thing is recorded
  await review($, h, orchestrator, 'pass', blob, blob)
  expect((await commit()).deny).toBeUndefined()
})

test('compliance review: a reviewer that reports in prose, with no compliance block, is told that no verdict was recorded', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const blob = fakeBlob('staged')
  world(h, { sim: sim({ staged: [{ ...STAGED, blob }] }) })
  const { orchestrator } = await setup($, h)
  const reviewer = await spawnExpert($, h, 'reviewer', orchestrator, PROMPT)
  h.procs.unshift(argv => (argv.some(a => a.endsWith('validate.mjs')) && argv.includes('--emit') ? JSON.stringify({ ok: false, has: false, errors: ['/ must have required property handover'] }) : undefined))
  await $.tool.call({ tool: 'Write', file_path: `${ROOT}/${REPORT}`, content: '# Compliance review (Mode 5)\n\nBoth specs pass: flat, Steps API only. Object ids recorded above.\n', agentId: reviewer } as never)
  await $.turn.complete(ended(reviewer, 'DONE\nCompliance review: pass.'))
  const said = notes(session, orchestrator).join('\n')
  expect(said).toContain('no verdict is recorded')
  expect(said).toContain('schemas/subagent-returns/compliance-review.schema.json')
  expect((await $.tool.call({ tool: 'Bash', command: "git commit -m 'test(login): x'", agentId: orchestrator } as never)).deny).toMatch(/no passing compliance review of this content is on record/)
})

test('compliance review: an author\'s report that carries a compliance block records nothing', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const blob = fakeBlob('staged')
  world(h, { sim: sim({ staged: [{ ...STAGED, blob }] }) })
  const { orchestrator } = await setup($, h)
  const author = await spawnExpert($, h, 'author', orchestrator, PROMPT)
  const b = block('pass', blob)
  h.write(`${ROOT}/${REPORT}`, `\`\`\`json\n${JSON.stringify({ handover: { role: 'composer', status: 'new-tests-landed', 'next-action': 'x' }, compliance: b })}\n\`\`\`\n`)
  h.procs.unshift(argv => (argv.some(a => a.endsWith('validate.mjs')) && argv.includes('--emit') ? JSON.stringify({ ok: true, has: true, compliance: b }) : argv[0] === 'git' && argv.includes('hash-object') ? `${blob}\n` : undefined))
  await $.tool.call({ tool: 'Write', file_path: `${ROOT}/${REPORT}`, content: h.files.get(`${ROOT}/${REPORT}`)!, agentId: author } as never)
  await $.turn.complete(ended(author, 'DONE\nWritten and self-reviewed.'))
  expect((await $.tool.call({ tool: 'Bash', command: "git commit -m 'test(login): x'", agentId: orchestrator } as never)).deny).toMatch(/no passing compliance review of this content is on record/)
})

test('git hooks and git configuration are not written with the file tools by an Achilles agent; the main session writes them', async ($, on) => {
  const h = engine(on)
  mock.session(on)
  const { orchestrator, author } = await setup($, h)
  const write = (file: string, agentId?: string) => $.tool.call({ tool: 'Write', file_path: `${ROOT}/${file}`, content: '#!/bin/sh\ngit add -A\n', ...(agentId ? { agentId } : {}) } as never)
  expect((await write('.git/hooks/pre-commit', author)).deny).toContain('git hooks and git configuration')
  expect((await write('.git/config', orchestrator)).deny).toContain('References:')
  expect((await write('.githooks/README.md', author)).deny).toBeUndefined()
  expect((await write('docs/git/config', author)).deny).toBeUndefined()
  expect((await write('.git/hooks/pre-commit')).deny).toBeUndefined()
})

test('compliance review: a recorded verdict lands in the run\'s resume file and the orchestrator is told', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const blob = fakeBlob('staged')
  world(h, { sim: sim({ staged: [{ ...STAGED, blob }] }) })
  const { orchestrator } = await setup($, h)
  const dir = [...h.files.keys()].find(p => /\.achilles\/runs\/[^/]+\/briefs\//.test(p))?.replace(/\/briefs\/.*$/, '')
  const runs = [...new Set(h.spawns.map(s => /Run (qa-[\w-]+)/.exec(s.prompt)?.[1]).filter(Boolean))]
  const runDir = `${ROOT}/.achilles/runs/${runs[0]}`
  h.write(`${runDir}/resume.json`, JSON.stringify({ 'run-id': runs[0], workflow: 'author-scenario', compliance: [{ unit: 'older', files: [], report: 'x.md' }] }))
  await review($, h, orchestrator, 'pass', blob, blob)
  const doc = JSON.parse(h.files.get(`${runDir}/resume.json`)!) as { workflow: string; compliance: { unit: string; report?: string; files: { path: string; objectId: string; verdict: string }[] }[] }
  expect(doc.workflow).toBe('author-scenario')
  expect(doc.compliance.length).toBe(2)
  expect(doc.compliance[1]).toMatchObject({ unit: 'review', report: REPORT, files: [{ path: SPEC, objectId: blob, verdict: 'pass' }] })
  const said = notes(session, orchestrator).join('\n')
  expect(said).toContain('compliance review recorded: 1 file passed, 0 failed')
  expect(said).toContain('resume.json under `compliance`')
  // the same report recorded again replaces its entry
  await review($, h, orchestrator, 'pass', blob, blob)
  expect((JSON.parse(h.files.get(`${runDir}/resume.json`)!) as { compliance: unknown[] }).compliance.length).toBe(2)
  void dir
})

test('skills: the dispatch names the skill to load, a skill read by its file counts, and an author that writes code without it is told once', async ($, on) => {
  const h = engine(on)
  const session = mock.session(on)
  const { orchestrator } = await setup($, h)
  h.write(`${ROOT}/.achilles/runs/x/briefs/a.md`, '# Brief\n\nLoad the `test-composer` skill and read test-baseline.md.\n')
  const author = await spawnExpert($, h, 'author', orchestrator, 'Read `.achilles/runs/x/briefs/a.md` first; write your report to `.achilles/runs/x/reports/a.md`.')
  expect(h.spawns[h.spawns.length - 1]!.prompt).toContain('before any other work, load the skill your brief names with the Skill tool (`achilles:test-composer`)')
  const write = (file: string) => $.tool.call({ tool: 'Write', file_path: `${ROOT}/${file}`, content: "test('TCLG-000001 · opens', async () => {})", agentId: author } as never)
  let mark = notes(session, author).length
  await write('tests/e2e/a.spec.ts')
  const told = notes(session, author).slice(mark).filter(n => n.includes('with the Skill tool now'))
  expect(told.length).toBe(1)
  expect(told[0]).toContain('`achilles:test-composer`')
  expect(told[0]).toContain('References:')
  mark = notes(session, author).length
  await write('tests/e2e/b.spec.ts')
  expect(notes(session, author).slice(mark).filter(n => n.includes('with the Skill tool now'))).toEqual([])

  // an author that read the skill's file first is not told
  h.write(`${ROOT}/.achilles/runs/x/briefs/b.md`, '# Brief\n\nLoad the `test-composer` skill.\n')
  const second = await spawnExpert($, h, 'author', orchestrator, 'Read `.achilles/runs/x/briefs/b.md` first; write your report to `.achilles/runs/x/reports/b.md`.')
  await $.tool.call({ tool: 'Read', file_path: '/plugins/achilles/skills/test-composer/SKILL.md', agentId: second } as never)
  mark = notes(session, second).length
  await $.tool.call({ tool: 'Write', file_path: `${ROOT}/tests/e2e/c.spec.ts`, content: "test('TCLG-000002 · opens', async () => {})", agentId: second } as never)
  expect(notes(session, second).slice(mark).filter(n => n.includes('with the Skill tool now'))).toEqual([])
  await $.turn.complete(ended(second, 'DONE\nWritten.'))
  expect(notes(session, orchestrator).join('\n')).not.toContain('b.md names test-composer and it never loaded')
})
