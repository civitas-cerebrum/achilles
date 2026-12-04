import type { EngineInterface } from 'claude-code'

import { readText, run } from './io'
import type { Who } from './context'
import { isAbsolute, resolve } from './posix'
import { isReader, unresolved, type Command } from './shell'
import { BASELINE_REF } from './spec-lint-child'
import type { ReviewRecords } from './compliance-review'

// The test-baseline commit gate, part of the Bash judge: an Achilles agent's `git commit` that would
// record a touched test with a blocking test-baseline finding is refused, with the findings and the fix.
// What the commit would record is built by a node child (claude-code/lib/commit-sim.mjs) on a temporary
// index: the line's own staging commands, then -a or the commit's pathspecs; the child lints it as the
// project's pre-commit check does, with the baseline and the rule inputs of HEAD. A commit the gate cannot
// read (a command substitution, a write on the same line, an alias, a script that commits) is refused with
// the plain form to use; a commit object made around `git commit` is refused; so is test code with no
// passing compliance review of the staged content on record. When the lint cannot run
// the commit goes through with a note. Nothing here touches run state, so the pi adapter runs it too; the
// main loop and a person's own commits are never judged.

const SHAPE_REF = 'skills/achilles-orchestrator/references/spec-shape.md'
const REVIEW_REF = 'skills/achilles-orchestrator/references/test-composition-standards.md'
const COMMIT_REF = 'skills/achilles-orchestrator/references/commit-conventions.md'
const REFS = (...paths: string[]) => `\n\nReferences:\n${paths.map(p => `  ${p}`).join('\n')}`

export type Judged = { cmd: Command; nested: boolean; dir: string }
export type GateCtx = { root: string; home: string; who: Who; text: string }
type Verdict = { deny?: string; notes: string[] }

type Git = { dirOpts: string[]; configs: string[]; opaque: string | undefined; sub: string; rest: string[] }

/** `git [global options] <sub> …`, keeping the directory options apart from the rest. */
export function gitParts(args: readonly string[]): Git | undefined {
  if (args[0] !== 'git') return undefined
  const dirOpts: string[] = []
  const configs: string[] = []
  let opaque: string | undefined
  let j = 1
  while (j < args.length) {
    const a = args[j]!
    if (a === '-C' || a === '--git-dir' || a === '--work-tree') {
      dirOpts.push(a, args[j + 1] ?? '')
      j += 2
    } else if (a.startsWith('--git-dir=') || a.startsWith('--work-tree=')) {
      dirOpts.push(a)
      j++
    } else if (a === '-c') {
      configs.push(args[j + 1] ?? '')
      j += 2
    } else if (a.startsWith('-c') && a.length > 2 && !a.startsWith('--')) {
      configs.push(a.slice(2))
      j++
    } else if (a === '--namespace' || a === '--exec-path' || a === '--config-env' || a === '--super-prefix') {
      opaque ??= a
      j += 2
    } else if (a.startsWith('--exec-path=') || a.startsWith('--config-env=') || a.startsWith('--namespace=')) {
      opaque ??= a.slice(0, a.indexOf('='))
      j++
    } else if (a.startsWith('-')) j++
    else return { dirOpts, configs, opaque, sub: a, rest: args.slice(j + 1) }
  }
  return undefined
}

// ── the lint's owner-only commands ──

const OWNER_FLAGS = /^--(install-hook|init-baseline|activate-hooks)(=|$)/
const LINT_PROGRAM = /(^|[\s/'"=])(achilles-spec-lint|spec-lint\.mjs)(['"\s]|$)/

function messageArgs(args: readonly string[]): Set<number> {
  const inert = new Set<number>()
  if (args[0] !== 'git') return inert
  for (let i = 1; i < args.length; i++) {
    const a = args[i]!
    if (a === '-m' || a === '--message') inert.add(++i)
    else if (a.startsWith('--message=') || /^-[a-zA-Z]*m./.test(a)) inert.add(i)
  }
  return inert
}

function judgeOwnerFlags(all: Judged[], v: Verdict) {
  for (const { cmd } of all) {
    // readers, and commands that only carry text about the lint (a PR body, a pattern), run nothing
    if ((isReader(cmd.args) && cmd.args[0] !== 'git') || ['gh', 'sed', 'awk'].includes(cmd.args[0] ?? '')) continue
    const inert = messageArgs(cmd.args)
    const words = cmd.args.filter((_, i) => !inert.has(i))
    const text = words.join(' ')
    if (!LINT_PROGRAM.test(` ${text}`)) continue
    const flag = words.find(w => OWNER_FLAGS.test(w)) ?? /--(install-hook|init-baseline|activate-hooks)\b/.exec(text)?.[0]
    if (flag === undefined) continue
    v.deny ??= `hand the command back to the person instead of running it: \`achilles-spec-lint ${flag.replace(/=.*/, '')}\` records the compliance baseline or installs and activates git hooks, which only the person who owns the repository does. Name the command and why it is needed in your hand-back; run the lint only as a checker (paths, --staged, --base, --json).${REFS(BASELINE_REF)}`
    return
  }
}

// ── commit objects made around `git commit`, and commits the gate cannot read ──

const KNOWN_SUBS = new Set(
  'add am apply archive bisect blame branch bundle cat-file check-attr check-ignore checkout checkout-index cherry cherry-pick clean clone commit commit-graph commit-tree config count-objects describe diff diff-files diff-index diff-tree fast-export fast-import fetch filter-branch for-each-ref format-patch fsck gc grep hash-object help init log ls-files ls-remote ls-tree maintenance merge merge-base merge-file merge-tree mktag mktree mv name-rev notes pack-refs prune pull push range-diff read-tree rebase reflog remote repack replace rerere reset restore rev-list rev-parse revert rm shortlog show show-branch show-ref sparse-checkout stash status submodule switch symbolic-ref tag update-index update-ref verify-commit version whatchanged worktree write-tree'.split(
    ' ',
  ),
)
const COMMIT_MAKERS = /\b(commit|commit-tree|fast-import|am)\b/
const OPAQUE_LINE = /(^|[^\w./-])git(\s+(-\S+|\S+=\S+))*\s+['"]?(commit|commit-tree|fast-import|am)\b/
const OPAQUE_ARRAY = /['"`]git['"`]\s*,\s*\[?\s*['"`](commit|commit-tree|fast-import|am)['"`]/
const SCRIPT_RUNNERS = /^(bash|sh|zsh|dash|ksh|source|\.|node|nodejs|deno|bun|tsx|ts-node|python|python3|ruby|perl|php)$/
const SCRIPT_MAX = 262144
const PLAIN = 'Run `git add <paths>` and `git commit -m "<subject>"` as plain commands in a call of their own, so the test-baseline commit gate can read what the commit records.'

const say = (v: Verdict, lead: string, why: string) => {
  v.deny ??= `${lead} ${why}${REFS(BASELINE_REF, COMMIT_REF)}`
}

const SHELL = /^(bash|sh|zsh|dash|ksh|ksh93|ash|fish|mksh|yash)$/
/** A path under a git directory that decides what a commit records or which checks run. */
const HOOK_PATH = /(^|\/)\.git\/(hooks(\/|$)|config(\.worktree)?$|info(\/|$))|(^|\/)\.git$/i
const GATE_SECTIONS = /^(core|alias|include|includeif|filter)$/i
const GATE_CONFIG = /^(core\.hookspath|core\.worktree|core\.fsmonitor|core\.attributesfile|alias\.|include\.|includeif\.|filter\.)/i
/** Commands that write the paths they are given. */
const WRITERS = new Set(['cp', 'mv', 'ln', 'install', 'rsync', 'tee', 'dd', 'chmod', 'chown', 'rm', 'rmdir', 'touch', 'truncate', 'mkdir', 'unzip', 'patch', 'node', 'nodejs', 'python', 'python3', 'perl', 'ruby', 'php', 'ed', 'ex', 'vi', 'vim', 'nano'])
const hasGit = (a: string) => /(^|[^\w.-])git([^\w.-]|$)/.test(a)

/** A shell that reads its commands from standard input: no -c and no script operand (`sh`, `sh -s`, `sh -o errexit`, `bash --rcfile f`, `busybox sh`, `sh /dev/stdin`). */
function stdinShell(args: readonly string[]): boolean {
  let a = args[0] === 'busybox' ? args.slice(1) : args
  while (['nice', 'ionice', 'stdbuf', 'unbuffer', 'setsid', 'chrt'].includes(a[0] ?? '')) a = a.slice(1).filter((t, k, all) => !(t.startsWith('-') && k < all.findIndex(x => !x.startsWith('-') && !/^\d+$/.test(x))))
  if (!SHELL.test(a[0] ?? '')) return false
  for (let i = 1; i < a.length; i++) {
    const t = a[i]!
    if (t === '-o' || t === '+o' || t === '-O' || t === '+O' || t === '--rcfile' || t === '--init-file') i++
    else if (t === '-s' || t === '--' || t === '-' || t === '/dev/stdin' || t === '/dev/fd/0') return true
    else if (/^-[A-Za-z]*c/.test(t)) return false
    else if (!t.startsWith('-') && !t.startsWith('+')) return false
  }
  return true
}

/** The key or section a `git config` call sets, unsets, renames or edits when it is one the commit depends on; undefined for a read or another key. */
export function configWrite(rest: readonly string[]): string | undefined {
  const tokens: string[] = []
  let write = false
  let read = false
  let section = false
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!
    if (/^--(get|get-all|get-regexp|get-urlmatch|get-color|get-colorbool|list)$/.test(a) || a === '-l') read = true
    else if (/^--(remove-section|rename-section)$/.test(a)) section = write = true
    else if (/^--(unset|unset-all|add|replace-all)$/.test(a)) write = true
    else if (a === '--edit' || a === '-e') return 'edit'
    else if (/^(--default|--type|-t|-f|--file|--blob|--comment|--value)$/.test(a)) i++
    else if (!a.startsWith('-')) tokens.push(a)
  }
  if (tokens[0] === 'edit') return 'edit'
  if (['get', 'list'].includes(tokens[0] ?? '')) read = true
  if (['get', 'list'].includes(tokens[0] ?? '') && !write) return undefined
  if (['set', 'unset', 'rename-section', 'remove-section'].includes(tokens[0] ?? '')) {
    write = true
    section ||= /section$/.test(tokens[0]!)
    tokens.shift()
  }
  // a write flag beats a display flag on the same line
  if (read && !write) return undefined
  const key = tokens[0]
  if (key === undefined) return undefined
  if (section) return GATE_SECTIONS.test(key.split('.')[0]!) ? key : undefined
  if (!GATE_CONFIG.test(/^(alias|include|includeif|filter)$/i.test(key) ? `${key}.` : key)) return undefined
  return write || tokens.length > 1 ? key : undefined
}

const HOOKS_DENY = `leave the repository's git hooks and git configuration as they are, and hand the change back to the person if one is needed: this command writes under \`.git/hooks\`, \`.git/info\` or \`.git/config\`, which decide what a commit records and which checks run.${REFS(BASELINE_REF, COMMIT_REF)}`

/** True when a command writes a path that decides what a commit records: its redirections, and for a writer its operands, resolved against the directory it runs in. */
function writesHookState(ctx: GateCtx, j: Judged): boolean {
  const { cmd } = j
  const at = (w: string) => HOOK_PATH.test(resolve(j.dir, w.replace(/^['"]|['"]$/g, ''), ctx.home))
  if (cmd.writes.some(t => at(t) || (/[$`*?[]/.test(t) && /hooks|config|\.git/i.test(t)))) return true
  // inside a git directory every redirection and every writer lands in it
  const inside = /(^|\/)\.git(\/|$)/i.test(j.dir)
  if (inside && cmd.writes.some(t => !NULL_TARGET.test(t) && !isAbsolute(t))) return true
  const c = cmd.args[0]
  if (c === undefined || gitParts(cmd.args)) return false
  const sedInPlace = c === 'sed' && cmd.args.some(a => /^-[a-zA-Z]*i/.test(a) || a === '--in-place')
  const tarOut = c === 'tar' && cmd.args.some(a => /^-?[a-zA-Z]*x/.test(a) && !a.includes('/'))
  if (!WRITERS.has(c) && !sedInPlace && !tarOut) return false
  const operands = cmd.args.slice(1).filter(a => !a.startsWith('-') || a.includes('='))
  if (inside && operands.some(a => !isAbsolute(a.replace(/^of=/, '')))) return true
  // copying or archiving out of a git directory is a read: only the place written counts
  const targets = ['cp', 'mv', 'ln', 'install', 'rsync'].includes(c) ? [...operands.slice(-1), ...cmd.args.filter((a, k) => k > 0 && /^(-t|--target-directory)$/.test(cmd.args[k - 1]!)), ...(c === 'mv' ? operands : [])] : operands.map(a => a.replace(/^(of|if)=/, ''))
  return targets.some(t => at(t) || (/[$`*?[]/.test(t) && /\.git|hooks/i.test(t)))
}

function judgeMakers(ctx: GateCtx, all: Judged[], v: Verdict) {
  // text that commits, carried by a reader or a here-document, on a line where something else could run it
  const carried = all.some(({ cmd }) => (isReader(cmd.args) && cmd.args[0] !== 'git' && (OPAQUE_LINE.test(cmd.args.join(' ')) || /^(commit|commit-tree|fast-import|am)$/.test(cmd.args[1] ?? ''))) || cmd.heredocs.some(h => OPAQUE_LINE.test(h) || OPAQUE_ARRAY.test(h)))
  for (const j of all) {
    const { cmd } = j
    const g = gitParts(cmd.args)
    const c = cmd.args[0] ?? ''
    const consumer = !g && c !== '' && !isReader(cmd.args) && !['cd', 'pushd', 'popd', 'true', 'pwd', 'date'].includes(c)
    // a shell or any other program fed that text (a pipe, a here-document, a here-string)
    if (carried && consumer && (stdinShell(cmd.args) || ['.', 'source', 'eval', 'xargs', 'parallel', 'make', 'gmake', 'env', 'nice', 'busybox'].includes(c) || SCRIPT_RUNNERS.test(c) || SHELL.test(c)))
      say(v, 'commit with a plain `git commit` instead of feeding it to a shell:', `\`${c}\` reads its commands from standard input here, where the test-baseline commit gate cannot read them. ${PLAIN}`)
    // xargs and parallel run what their input says: git through them is read only when its subcommand is a literal reader
    if (!g && ['xargs', 'parallel'].includes(c)) {
      const k = cmd.args.findIndex((a, n) => n > 0 && hasGit(a))
      const next = k > 0 && /(^|\/)git$/.test(cmd.args[k]!) ? (cmd.args[k + 1] ?? '') : ''
      if (k > 0 && !(GIT_PURE.has(next) && next !== 'config'))
        say(v, `run the git command yourself instead of through \`${c} git\`:`, `what it runs is decided by its input, where the test-baseline commit gate cannot read it. ${PLAIN}`)
    }
    // a command word the shell expands, followed by a commit-making word
    if (!g && /[$`]/.test(c) && cmd.args.slice(1, 6).some(a => /^(commit|commit-tree|fast-import|am)$/.test(a)))
      say(v, 'write `git commit` out literally:', `\`${c}\` is expanded by the shell, so the test-baseline commit gate cannot tell what runs. ${PLAIN}`)
    // the hooks and settings that decide what a commit records and which checks run are the person's
    if (writesHookState(ctx, j)) v.deny ??= HOOKS_DENY
    if (g) {
      const r = g.rest
      // a program handed to git to run (an external diff, an editor, an ssh command, a foreach body) that commits
      const handed = [...cmd.assign.filter(a => /^GIT_/.test(a)), ...g.configs, ...(['submodule', 'bisect', 'difftool', 'mergetool', 'rebase', 'filter-branch'].includes(g.sub) ? r : [])].join(' ')
      if (/[$`]/.test(g.sub))
        say(v, 'write the git subcommand out literally:', `\`git ${g.sub}\` is expanded by the shell, so the test-baseline commit gate cannot tell whether it commits. ${PLAIN}`)
      else if (OPAQUE_LINE.test(handed) || OPAQUE_ARRAY.test(handed))
        say(v, 'commit with a plain `git commit` instead of from inside another git command:', `this line hands git a program that runs git commit, where the test-baseline commit gate cannot read it. ${PLAIN}`)
      else if (!KNOWN_SUBS.has(g.sub) && (g.opaque !== undefined || g.configs.some(x => !SAFE_CONFIG.test(x)) || cmd.assign.some(a => /^(GIT_|HOME=|XDG_CONFIG_HOME=)/.test(a) && !SAFE_ENV.test(a))))
        say(v, `call the git command by its own name instead of \`git ${g.sub}\`:`, `\`${g.sub}\` is not a git command, and this line changes where git reads its configuration from, so it may be an alias for a commit that the test-baseline commit gate cannot read. ${PLAIN}`)
      else if (g.sub === 'config' && configWrite(r) !== undefined)
        v.deny ??= `leave this git setting as it is, and hand the change back to the person if one is needed: \`git config ${configWrite(r)}\` sets a hooks path, a work tree, an alias, an include or a filter, which decide what a commit records and which checks run.${REFS(BASELINE_REF, COMMIT_REF)}`
      else if (g.configs.some(x => /^(core\.hookspath|core\.fsmonitor)=/i.test(x)) && g.sub !== 'commit')
        v.deny ??= `run the command without \`-c ${g.configs.find(x => /^(core\.hookspath|core\.fsmonitor)=/i.test(x))!.replace(/=.*/, '')}\`: it replaces the hooks the repository runs.${REFS(BASELINE_REF, COMMIT_REF)}`
      else if (g.sub === 'commit-tree' || g.sub === 'fast-import' || g.sub === 'am' || g.sub === 'filter-branch' || g.sub === 'filter-repo' || g.sub === 'replace')
        say(v, `commit through \`git commit\` instead of \`git ${g.sub}\`:`, `it writes commit objects that the test-baseline commit gate never sees (a patch is applied with \`git apply\`, then committed). ${PLAIN}`)
      else if (g.sub === 'hash-object' && r.includes('-w') && r.some((a, i) => a === '-tcommit' || (a === '-t' && r[i + 1] === 'commit')))
        say(v, 'commit through `git commit` instead of writing a commit object by hand:', `\`git hash-object -t commit -w\` writes one that the test-baseline commit gate never sees. ${PLAIN}`)
      else if (g.sub === 'stash' && (r[0] === undefined || r[0].startsWith('-') || ['push', 'save', 'create', 'store'].includes(r[0])))
        say(v, 'leave the work in the tree, or commit it through `git commit`, instead of stashing it:', 'a stash is a commit of unchecked content that a later command can put on a branch, past the test-baseline commit gate. `git stash list|show|pop|apply|drop` stay available.')
      else if (g.sub === 'rebase' && r.some(a => a === '-x' || a === '--exec' || a.startsWith('--exec=')))
        say(v, 'run the commands of `git rebase --exec` yourself, one call each:', `a command run from inside a rebase can commit past the test-baseline commit gate. ${PLAIN}`)
      continue
    }
    if (cmd.args.length === 0 || isReader(cmd.args)) continue
    const text = cmd.args.join(' ')
    if (OPAQUE_LINE.test(text) || OPAQUE_ARRAY.test(text))
      say(v, 'commit with a plain `git commit` instead of from inside another command:', `\`${text.replace(/\s+/g, ' ').slice(0, 80)}\` runs git commit where the test-baseline commit gate cannot read it. ${PLAIN}`)
  }
}

/** A script, npm script or make target a command runs, when it commits: the name to quote in the refusal. */
async function committingScript($: EngineInterface, ctx: GateCtx, j: Judged): Promise<string | undefined> {
  const a = j.cmd.args
  const c = a[0]
  if (c === undefined || c === 'git') return undefined
  const read = async (p: string) => {
    if (unresolved(p)) return undefined
    const text = await readText($, resolve(j.dir, p, ctx.home)).catch(() => undefined)
    return text !== undefined && text.length <= SCRIPT_MAX ? text : undefined
  }
  const commits = (text: string | undefined) => text !== undefined && /\bgit\b/.test(text) && (OPAQUE_LINE.test(text) || OPAQUE_ARRAY.test(text) || /['"`]commit(-tree)?['"`]/.test(text))
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(c)) {
    const name = a[1] === 'run' || a[1] === 'run-script' ? a[2] : a[1]
    if (name === undefined || name.startsWith('-')) return undefined
    const pkg = await read('package.json')
    if (pkg === undefined) return undefined
    try {
      const script = (JSON.parse(pkg) as { scripts?: Record<string, unknown> }).scripts?.[name]
      if (typeof script !== 'string') return undefined
      if (LINT_PROGRAM.test(` ${script}`) && /--(install-hook|init-baseline|activate-hooks)\b/.test(script)) return `owner:${name}`
      return /\bgit\b/.test(script) && COMMIT_MAKERS.test(script) ? `the package script "${name}"` : undefined
    } catch {
      return undefined
    }
  }
  if (c === 'make' || c === 'gmake') return commits(await read('Makefile')) ? 'the Makefile' : undefined
  const file = SCRIPT_RUNNERS.test(c) ? a.slice(1).find(t => !t.startsWith('-')) : c.includes('/') ? c : undefined
  if (file === undefined) return undefined
  return commits(await read(file)) ? file : undefined
}

// ── the commit itself ──

const STAGERS = new Set(['add', 'rm', 'reset', 'restore'])
const GIT_PURE = new Set(['status', 'diff', 'log', 'show', 'ls-files', 'blame', 'rev-parse', 'grep', 'fetch', 'describe', 'branch', 'remote', 'config', 'cat-file', 'ls-tree', 'merge-base', 'rev-list', 'show-ref', 'for-each-ref', 'check-ignore', 'version'])
const SAFE_CONFIG = /^(user\.(name|email|signingkey)|author\.(name|email)|committer\.(name|email)|color\.[\w.-]+|core\.(editor|quotepath|pager)|commit\.(gpgsign|verbose|cleanup)|gpg\.[\w.-]+|advice\.[\w.-]+|gc\.auto)=/i
const SAFE_ENV = /^(GIT_(AUTHOR|COMMITTER)_(NAME|EMAIL|DATE)|GIT_EDITOR|GIT_PAGER|GIT_TERMINAL_PROMPT|GIT_OPTIONAL_LOCKS)=/
const VALUE_OPTS = new Set(['-m', '--message', '-F', '--file', '-C', '--reuse-message', '-c', '--reedit-message', '-t', '--template', '--author', '--date', '--cleanup', '--fixup', '--squash', '--trailer', '--pathspec-from-file'])
const NULL_TARGET = /^(\/dev\/null|&?[0-9]|&-)$/

type CommitArgs = { all: boolean; include: boolean; paths: string[]; dryRun: boolean; unreadable?: string }

export function commitArgs(rest: readonly string[]): CommitArgs {
  const out: CommitArgs = { all: false, include: false, paths: [], dryRun: false }
  let opts = true
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!
    if (!opts) {
      out.paths.push(a)
      continue
    }
    if (a === '--') opts = false
    else if (a === '--all') out.all = true
    else if (a === '--include') out.include = true
    else if (a === '--only') continue
    else if (a === '--dry-run') out.dryRun = true
    else if (a === '--patch' || a === '--interactive') out.unreadable ??= a
    else if (a === '--pathspec-from-file' || a.startsWith('--pathspec-from-file=')) {
      out.unreadable ??= '--pathspec-from-file'
      if (a === '--pathspec-from-file') i++
    } else if (a.startsWith('--')) {
      if (VALUE_OPTS.has(a)) i++
    } else if (a.startsWith('-') && a.length > 1) {
      // a group of short options; one that takes a value ends the group
      for (let k = 1; k < a.length; k++) {
        const ch = a[k]!
        if (ch === 'a') out.all = true
        else if (ch === 'i') out.include = true
        else if (ch === 'p') out.unreadable ??= '-p'
        else if ('mFCct'.includes(ch)) {
          if (k === a.length - 1) i++
          break
        } else if ('Su'.includes(ch)) break
      }
    } else out.paths.push(a)
  }
  return out
}

const literalAll = (words: readonly string[]) => words.find(w => unresolved(w.replace(/^['"]|['"]$/g, '')) && !/^[^$`]*[*?[][^$`]*$/.test(w))

/** What a command before the commit on the same line is: a staging command to replay, harmless, or a reason the commit cannot be read. */
function before(j: Judged): { step?: { cwd: string; args: string[] } } | { bad: string } {
  const { cmd } = j
  const frag = cmd.args.join(' ').replace(/\s+/g, ' ').slice(0, 80)
  if (cmd.wrapBad) return { bad: frag }
  if (cmd.writes.some(t => !NULL_TARGET.test(t))) return { bad: `${frag} > ${cmd.writes.find(t => !NULL_TARGET.test(t))}` }
  const c = cmd.args[0]
  if (c === undefined) return cmd.assign.some(a => /^GIT_/.test(a)) ? { bad: cmd.assign.join(' ') } : {}
  if (c === 'cd' || c === 'pushd' || c === 'popd') return unresolved(cmd.args[1] ?? '') ? { bad: frag } : {}
  const g = gitParts(cmd.args)
  if (!g) return isReader(cmd.args) || c === 'true' || c === 'pwd' || c === 'date' ? {} : { bad: frag }
  if (g.opaque !== undefined || g.configs.length > 0 || cmd.assign.some(a => /^GIT_/.test(a) && !SAFE_ENV.test(a))) return { bad: frag }
  if (GIT_PURE.has(g.sub)) {
    // the readers that can also write: only their reading forms
    if (g.sub === 'branch' && g.rest.some(a => !a.startsWith('-') || /^-[dDmMcCf]/.test(a) || a === '--force' || a === '--delete' || a === '--move' || a === '--copy')) return { bad: frag }
    if (g.sub === 'remote' && g.rest.some(a => !a.startsWith('-') && a !== 'show' && a !== 'get-url')) return g.rest[0] === 'show' || g.rest[0] === 'get-url' || g.rest[0] === '-v' ? {} : { bad: frag }
    if (g.sub === 'config' && !g.rest.some(a => a === '--get' || a === '--get-all' || a === '--list' || a === '-l' || a === '--get-regexp')) return { bad: frag }
    return {}
  }
  if (!STAGERS.has(g.sub)) return { bad: frag }
  if (literalAll([...g.dirOpts, ...g.rest]) !== undefined) return { bad: frag }
  const r = g.rest
  if (g.sub === 'add' && r.some(a => a === '-p' || a === '--patch' || a === '-i' || a === '--interactive' || a === '-e' || a === '--edit' || /^-[a-zA-Z]*[pie]/.test(a))) return { bad: frag }
  if (g.sub === 'reset' && r.some(a => /^--(hard|soft|merge|keep)$/.test(a) || a === '-p' || a === '--patch')) return { bad: frag }
  if (g.sub === 'reset') {
    // only the path forms move no branch: everything that is not an option comes after `--`
    const dd = r.indexOf('--')
    if (r.some((a, i) => !a.startsWith('-') && (dd < 0 || i < dd))) return { bad: frag }
  }
  if (g.sub === 'restore' && (!r.some(a => a === '--staged' || a === '-S') || r.some(a => a === '--worktree' || a === '-W' || a === '-p' || a === '--patch' || /^-[a-zA-Z]*W/.test(a)))) return { bad: frag }
  const args = g.sub === 'rm' && !r.includes('--cached') ? ['rm', '--cached', ...r] : [g.sub, ...r]
  return { step: { cwd: j.dir, args: [...g.dirOpts, ...args] } }
}

type Sim =
  | { ran: false; reason: string; pinChanged?: string[] }
  | {
      ran: true
      top: string
      root: string
      merge: boolean
      findings: { rule: string; file: string; line?: number; test?: string; message: string; do?: string; why?: string; followedFrom?: string }[]
      baseline: string[]
      inputs: string[]
      hooks: string[]
      staged: { abs: string; rel: string; kind: string; blob: string }[]
      summary: string
    }

const MAX_SHOWN = 10
const findingLine = (f: Extract<Sim, { ran: true }>['findings'][number]) =>
  `- [${f.rule}] ${f.file}${f.line ? `:${f.line}` : ''}${f.test ? ` ${f.test}` : ''}: ${f.message}${f.followedFrom ? ` (reached from ${f.followedFrom})` : ''}${f.do ? `\n  → Do: ${f.do}` : ''}${f.why ? `\n  → Why/how: ${f.why}` : ''}`

const fixer = (role: string) => (role === 'author' ? 'fix the tests below, run `npx achilles-spec-lint --staged` until it is clean' : 're-dispatch the author with the findings below quoted, wait until `npx achilles-spec-lint --staged` is clean')

export async function judgeBaselineGate($: EngineInterface, ctx: GateCtx, all: Judged[], v: Verdict, records: ReviewRecords | undefined) {
  judgeOwnerFlags(all, v)
  if (v.deny !== undefined) return
  judgeMakers(ctx, all, v)
  if (v.deny !== undefined) return
  for (const j of all) {
    const name = await committingScript($, ctx, j)
    if (name?.startsWith('owner:'))
      return void (v.deny ??= `hand the command back to the person instead of running it: the package script "${name.slice(6)}" runs \`achilles-spec-lint\` to record the compliance baseline or to install or activate git hooks, which only the person who owns the repository does.${REFS(BASELINE_REF)}`)
    if (name !== undefined) return say(v, 'commit with a plain `git commit` instead of through a script:', `${name} runs git commit where the test-baseline commit gate cannot read it. ${PLAIN}`)
  }

  // an alias that stands for a commit-making command is not a way around the gate
  for (const j of all) {
    const g = gitParts(j.cmd.args)
    if (!g || KNOWN_SUBS.has(g.sub)) continue
    const inline = g.configs.find(c => c.toLowerCase().startsWith(`alias.${g.sub.toLowerCase()}=`))
    let alias = inline?.slice(inline.indexOf('=') + 1)
    if (alias === undefined) {
      const r = await run($, ['git', ...g.dirOpts, 'config', '--get', `alias.${g.sub}`], { cwd: j.dir, timeoutMs: 3000 })
      if (r.ok && r.exitCode === 0) alias = r.stdout.trim()
    }
    if (alias !== undefined && COMMIT_MAKERS.test(alias)) return say(v, `call \`git commit\` by its own name instead of the alias \`git ${g.sub}\`:`, `the alias stands for \`${alias.slice(0, 60)}\`, which the test-baseline commit gate cannot read. ${PLAIN}`)
  }

  const commits = all.map((j, i) => ({ j, i, g: gitParts(j.cmd.args) })).filter(x => x.g?.sub === 'commit')
  if (commits.length === 0) return
  const { j, i, g } = commits[0] as { j: Judged; i: number; g: Git }
  const args = commitArgs(g.rest)
  if (args.dryRun && commits.length === 1) return
  // Is there a repository at all? Without one git refuses the commit itself.
  const probe = await run($, ['git', ...g.dirOpts, 'rev-parse', '--show-toplevel'], { cwd: j.dir, timeoutMs: 3000 })
  if (!probe.ok || probe.exitCode !== 0) return

  if (commits.length > 1) return say(v, 'make one commit per call:', `this line holds ${commits.length} \`git commit\` commands, and the second would be checked before the first exists. ${PLAIN}`)
  if (g.opaque !== undefined) return say(v, `commit without \`${g.opaque}\`:`, `the test-baseline commit gate cannot follow a commit that redirects git itself. ${PLAIN}`)
  const config = g.configs.find(c => !SAFE_CONFIG.test(c))
  if (config !== undefined) return say(v, `commit without \`-c ${config.replace(/=.*/, '')}\`:`, `a configuration override on the commit can change what it records or which checks run, and the test-baseline commit gate cannot follow it. ${PLAIN}`)
  const envBad = j.cmd.assign.find(a => /^GIT_/.test(a) && !SAFE_ENV.test(a))
  if (envBad !== undefined) return say(v, `commit without \`${envBad.replace(/=.*/, '')}\` set:`, `it points git at another index, repository or configuration than the one the test-baseline commit gate reads. ${PLAIN}`)
  if (j.cmd.wrapBad) return say(v, 'commit without the wrapper around `git commit`:', `the test-baseline commit gate cannot read its options. ${PLAIN}`)
  if (args.unreadable !== undefined) return say(v, `commit without \`${args.unreadable}\`:`, `the test-baseline commit gate cannot know which changes an interactive or file-driven selection picks. Stage the paths with \`git add <paths>\`, then commit.`)
  const loose = literalAll([...g.dirOpts, ...args.paths])
  if (loose !== undefined) return say(v, 'name the commit\'s paths literally:', `\`${loose}\` is expanded by the shell, so the test-baseline commit gate cannot know what the commit records. ${PLAIN}`)

  const steps: { cwd: string; args: string[] }[] = []
  for (const earlier of all.slice(0, i)) {
    const b = before(earlier)
    if ('bad' in b) return say(v, 'stage and commit in a call of their own:', `\`${b.bad}\` runs before \`git commit\` on the same line, so the test-baseline commit gate cannot know what the commit will record. Run it first; then \`git add <paths>\` and \`git commit\` in a separate call, with literal paths.`)
    if (b.step) steps.push(b.step)
  }

  const input = { cwd: j.dir, git: g.dirOpts, steps, commit: { all: args.all, include: args.include, paths: args.paths, cwd: j.dir }, root: ctx.root, lint: `${$.plugin.root}/bin/spec-lint.mjs`, budgetMs: 5000 }
  const ran = await run($, ['node', `${$.plugin.root}/claude-code/lib/commit-sim.mjs`], { cwd: isAbsolute(j.dir) ? j.dir : ctx.root, stdin: JSON.stringify(input), timeoutMs: 200000 })
  let sim: Sim
  try {
    sim = ran.ok && ran.exitCode === 0 ? (JSON.parse(ran.stdout) as Sim) : { ran: false, reason: ran.ok ? `the check ended with exit ${ran.exitCode}` : ran.reason }
    if (typeof sim !== 'object' || sim === null || typeof sim.ran !== 'boolean') sim = { ran: false, reason: 'the check printed no verdict' }
  } catch {
    sim = { ran: false, reason: 'the check printed no verdict' }
  }
  if (!sim.ran) {
    if (sim.reason === 'not-a-repository') return
    // a lint that stopped running because the change itself moved the framework pin is not a reason to let the change through
    if (Array.isArray(sim.pinChanged) && sim.pinChanged.length > 0) {
      v.deny = `restore ${sim.pinChanged.join(', ')} to what HEAD holds (or commit that dependency change on its own, with no test code), then commit again: the test-baseline lint cannot run on this tree (${sim.reason.slice(0, 160)}), and the files that decide its Steps surface differ from HEAD, so the commit cannot go through unchecked.${REFS(BASELINE_REF)}`
      return
    }
    v.notes.push(`run \`npx achilles-spec-lint --staged\` yourself before the next commit: the test-baseline commit gate could not check this one (${sim.reason.slice(0, 200)}), so it goes through unchecked. The project's own pre-commit check and CI still apply.${REFS(BASELINE_REF)}`)
    return
  }

  const role = ctx.who.role
  if (sim.findings.length > 0) {
    const n = sim.findings.length
    const more = n > MAX_SHOWN ? `\n(+${n - MAX_SHOWN} more: \`npx achilles-spec-lint --staged\`)` : ''
    v.deny = `${fixer(role)}, then commit again: this commit would record ${n === 1 ? 'a finding' : `${n} findings`} that ${n === 1 ? 'is' : 'are'} blocking under the test baseline, in the tests it touches.\n${sim.findings.slice(0, MAX_SHOWN).map(findingLine).join('\n')}${more}\nA test is cleared by rewriting it to the flat shape (one scenario, its steps inline through the Steps API, no branch, loop, retry or raw driver call); moving the construct into a helper or another file, or a waiver without a framework gap, does not clear it. Only the tests this commit touches are charged; legacy findings elsewhere are not.${REFS(BASELINE_REF, SHAPE_REF)}`
    return
  }
  if (sim.baseline.length > 0) {
    v.deny = `take the change that raises the count out of this commit (or fix the tests it broke), then commit again: this commit breaks the project's compliance baseline.\n${sim.baseline.join('\n')}\nThe count of blocking findings only goes down, and the baseline file is lowered only by \`achilles-spec-lint --update-baseline\`; raising, re-recording or deleting it is the person's decision.${REFS(BASELINE_REF)}`
    return
  }
  if (sim.inputs.length > 0 || sim.hooks.length > 0) {
    const what = [...sim.inputs.map(x => `- rule input: ${x}`), ...sim.hooks.map(x => `- hook file: ${x}`)].join('\n')
    v.deny = `take these files out of the commit (\`git restore --staged <path>\`) and hand the change back to the person as a question: an Achilles agent does not loosen a rule input of the test baseline or change the hooks that check commits.\n${what}\nOnly the person who owns the repository changes what the baseline checks; describe the change and its reason in your hand-back.${REFS(BASELINE_REF)}`
    return
  }

  // The reader-judged rules: a recorded compliance verdict belongs to one content of one file.
  const failed: string[] = []
  const unreviewed: string[] = []
  for (const f of sim.staged) {
    const rec = records?.[f.abs]
    if (rec && rec.objectId === f.blob && rec.verdict === 'fail') failed.push(`- ${f.rel}: the compliance review of this content failed${rec.rules.length ? ` (${rec.rules.join(', ')})` : ''}`)
    else if (!rec || rec.objectId !== f.blob || rec.verdict !== 'pass') unreviewed.push(f.rel)
  }
  if (failed.length > 0) {
    v.deny = `${role === 'author' ? 'fix the must-fix findings of the compliance review' : 're-dispatch the author with the must-fix findings of the compliance review'}, have a fresh reviewer review the new content, then commit: this commit would record test code whose last compliance review failed.\n${failed.join('\n')}\nThe verdict belongs to the content reviewed; a file that failed is committed only after it changed and passed.${REFS(REVIEW_REF, BASELINE_REF)}`
    return
  }
  if (unreviewed.length > 0)
    v.deny = `dispatch a fresh reviewer in compliance mode for these files, then commit once it returns pass: no passing compliance review of this content is on record for ${unreviewed.length === 1 ? 'a test file' : `${unreviewed.length} test files`} in this commit (the lint found nothing blocking; the rules a reader decides are still open).\n${unreviewed.slice(0, MAX_SHOWN).map(p => `- ${p}`).join('\n')}${unreviewed.length > MAX_SHOWN ? `\n(+${unreviewed.length - MAX_SHOWN} more)` : ''}\nA verdict belongs to the content the reviewer read: any edit after the review, and a resumed run on a harness that keeps verdicts in memory, makes the file unreviewed again. Only a reviewer's own return is a verdict. Files that cannot pass stay uncommitted and are named in the hand-back for the person.${REFS(REVIEW_REF, BASELINE_REF)}`
}
