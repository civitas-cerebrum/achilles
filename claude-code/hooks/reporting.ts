import type { EngineInterface, On } from 'claude-code'

import { editRun, isDisabled, note, readJson, run, who, type Who } from './context'
import { commands } from './shell'

// Hook 8, reporting, all after the fact and never refusing: a Playwright run by an achilles loop
// is archived to .achilles/runs/<runId>/ when the Achilles reporter did not already claim it
// (claude-code/lib/archive-run.mjs, a node child); each expert's own playwright-cli and wdio
// session inspection sessions are closed when its turn ends; the run summary line rides in the
// hand-back (hooks.ts).

/** What a Bash line runs that is a Playwright run: the --output, html report folder and JSON report it names, or undefined. */
export async function playwrightRun($: EngineInterface, command: string, root: string): Promise<{ output?: string; html?: string; json?: string } | undefined> {
  const scripts = (await readJson<{ scripts?: Record<string, string> }>($, `${root}/package.json`))?.scripts ?? {}
  // variables an earlier `export X=…` on the same line set, for the run that follows it
  const exported = new Map<string, string>()
  for (const c of commands(command).commands) {
    const a = c.args
    if (a[0] === 'export') { for (const x of a.slice(1)) { const i = x.indexOf('='); if (i > 0) exported.set(x.slice(0, i), x.slice(i + 1)) } continue }
    const npmScript = (a[0] === 'npm' || a[0] === 'pnpm' || a[0] === 'yarn') && (a[1] === 'run' || a[1] === 'test') ? scripts[a[1] === 'run' ? (a[2] ?? '') : 'test'] : undefined
    const isRun = (a[0] === 'playwright' && a[1] === 'test') || a[0] === 'achilles-self-repair' || (a[0] === 'node' && (a[1] ?? '').endsWith('cli/self-repair.mjs')) || (npmScript !== undefined && /playwright test|achilles-self-repair/.test(npmScript))
    if (!isRun) continue
    const out = a.find(x => x.startsWith('--output='))?.slice(9) ?? (a.includes('--output') ? a[a.indexOf('--output') + 1] : undefined)
    // the variables Playwright reads before the config's options: a redirected report is never the checkout's
    // (a variable of the session's own environment reaches the backstop through its own environment)
    const env = (k: string) => (c.assign.find(x => x.startsWith(`${k}=`))?.slice(k.length + 1) ?? exported.get(k)) || undefined
    const html = env('PLAYWRIGHT_HTML_OUTPUT_DIR') ?? env('PLAYWRIGHT_HTML_REPORT')
    const name = env('PLAYWRIGHT_JSON_OUTPUT_NAME')
    const dir = env('PLAYWRIGHT_JSON_OUTPUT_DIR')
    const json = env('PLAYWRIGHT_JSON_OUTPUT_FILE') ?? (name && dir && !name.startsWith('/') ? `${dir.replace(/\/+$/, '')}/${name}` : name)
    return { ...(out ? { output: out } : {}), ...(html ? { html } : {}), ...(json ? { json } : {}) }
  }
  return undefined
}

/**
 * Called at an expert's turn end (hooks.ts): its own browser sessions and its own `wdio session`
 * inspection sessions close with it, so a device is never held past the turn that opened it. The
 * orchestrator opens no session (the Bash judge refuses it one), so it has nothing to close.
 */
export async function closeSessions($: EngineInterface, w: Who) {
  if (!w.expert) return
  const safe = (xs: string[] | undefined) => (xs ?? []).filter(s => /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(s)).slice(0, 8)
  const slugs = safe(w.expert.slugs)
  const wdio = safe(w.expert.wdio)
  if (slugs.length === 0 && wdio.length === 0) return
  // One child for every session, bounded, so the turn's end never waits past its budget. The
  // browser closes run in turn; each wdio close runs in the background, since ending an Appium
  // session on a device is slow and may hang: @wdio/session 10.2.0 waits up to 35 s for the daemon to
  // answer, then sends SIGTERM and waits up to 25 s more, then SIGKILL. The 40 s budget is a
  // deliberate give-up: past it the child is reported failed while the backgrounded close goes on.
  // The child fails when any close did not end its session. Exit 4 is SESSION_NOT_FOUND: no session
  // by that name is running, so the device is already free.
  const browser = slugs.map(s => `npx --no-install playwright-cli -s=${s} close >/dev/null 2>&1`).join('; ')
  const devices = wdio.length === 0 ? '' : `${wdio.map((s, i) => `(npx --no-install wdio session -s ${s} close >/dev/null 2>&1; c=$?; [ $c -eq 0 ] || [ $c -eq 4 ]) & p${i}=$!`).join('; ')}; s=0; ${wdio.map((_, i) => `wait $p${i} || s=1`).join('; ')}; exit $s`
  const r = await run($, ['sh', '-c', [browser, devices].filter(Boolean).join('; ')], { timeoutMs: wdio.length > 0 ? 40000 : 4000 })
  const owner = w.expert.agentId
  if (!r.ok && slugs.length > 0) await note($, w.run.agentId, `the playwright-cli sessions of ${owner} (${slugs.join(', ')}) could not be closed (${r.reason}); close them with npx playwright-cli -s=<slug> close.`)
  if (wdio.length === 0) return
  const closed = r.ok && r.exitCode === 0
  const why = r.ok ? `exit ${r.exitCode}` : r.reason
  if (!closed) await note($, w.run.agentId, `Close the wdio inspection sessions of ${owner} (${wdio.join(', ')}) with npx wdio session -s <slug> close: they could not be closed at its turn end (${why}), so the device may still be held.`)
}

export function registerReporting(on: On) {
  on('tool.call', { tool: 'Bash' }, async ($, e, next) => {
    if (isDisabled()) return next(e)
    const w = await who($, e.agentId)
    if (!w) return next(e)
    const root = await $.session.cwd()
    const pw = await playwrightRun($, e.command, root)
    const ran = await next(e)
    if (!pw || ran.deny !== undefined) return ran
    const argv = ['node', `${$.plugin.root}/claude-code/lib/archive-run.mjs`, root, ...(pw.output ? ['--output', pw.output] : []), ...(pw.html ? ['--html', pw.html] : []), ...(pw.json ? ['--json', pw.json] : []), '--trigger', w.role]
    const r = await run($, argv, { cwd: root, timeoutMs: 8000 })
    let out: { archived?: boolean; why?: string; runId?: string; skipped?: unknown[]; pruned?: string[]; incomplete?: boolean; notes?: string[] } = {}
    try {
      out = r.ok ? JSON.parse(r.stdout) : {}
    } catch {
      out = {}
    }
    if (!r.ok || r.exitCode !== 0) await note($, e.agentId, `the run's artefacts could not be archived (${r.ok ? r.stderr.trim().split('\n')[0] || `exit ${r.exitCode}` : r.reason}); copy anything you need out of the output directory before the next run wipes it.`)
    else if (out.archived) {
      await editRun($, w.run.id, x => ({ ...x, archived: (x.archived ?? 0) + 1 }))
      const said = [
        out.incomplete ? 'some files could not be copied, so the run is not marked archived and the next run retries' : '',
        (out.skipped ?? []).length > 0 ? `${out.skipped!.length} trace/video file(s) were skipped over ACHILLES_ARTIFACT_MAX_MB` : '',
        (out.pruned ?? []).length > 0 ? `older runs pruned past ACHILLES_ARTIFACT_RETAIN: ${out.pruned!.join(', ')}` : '',
        ...(out.notes ?? []),
      ].filter(Boolean)
      if (said.length > 0) await note($, e.agentId, `the run's artefacts are archived under .achilles/runs/${out.runId}/; ${said.join('; ')}.`)
    } else if ((out.notes ?? []).length > 0) await note($, e.agentId, `archiving the run's artefacts: ${out.notes!.join('; ')}.`)
    return ran
  })
}
