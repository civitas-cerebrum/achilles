#!/usr/bin/env node
// One entry point for the pipeline's deterministic parts. Claude runs the stages; this runs the watchers, the
// queue, the gate and the proofs.
//
//   doctor                       check workspace, fence, tracker token, gh
//   watch [--once]               poll the tracker and PRs; on the QA machine also the webhook listener
//   next [--wait]                claim the next stage this machine owns (prints JSON); stops first, once per event, with
//                                {headsup: 'in-test', key}     a ticket entered statuses.test (follow.headsUp)
//                                {reply: KEY, author, excerpt} a reply or mention (follow.replies, follow.mentions)
//                                {notice: 'pr', key, pr}       a PR seen while the tracker has no adapter
//   done --outcome pass|fail|blocked [--run <id>] [--fixed <ids>]   record the claimed stage
//   status                       what is in flight, queued and known
//   emit <KEY> [--kind pr]       append an event by hand
//   test <KEY>                   claim a shared-environment test of that ticket now, outside the fence and its triggers
//   reported                     the open tickets you reported, and your answer for each (test it or not)
//   track <KEY> yes|no           your answer for a ticket you reported; settles an ask claim
//   check-post --kind <k> --file <f> [--type <t> --from <s> --to <s>]   the outbound gate; writes the text to post (no priority tags) to <f>.post
//   record fixed|answered <KEY> <ids...> | record write <KEY> --what <w> --where <url> [--run <id>]
//   record move <KEY> --from <s> --to <s> --run <id>   append to the moves ledger
//   signoff-check <KEY>          the four proofs for a ticket move
//   attach <KEY> <files...>      upload evidence to a ticket
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { envName, keyRe, loadConfig } from './lib/config.mjs';
import { openTracker } from './lib/tracker.mjs';
import { noAdapter } from './lib/trackers/manual.mjs';
import { openPrs, prsFor } from './lib/github.mjs';
import { store } from './lib/store.mjs';
import { decide, target } from './lib/stage.mjs';
import { gate, stripPriority } from './lib/outbound.mjs';
import { proofs } from './lib/signoff.mjs';
import { listen } from './lib/listener.mjs';
import { pollOnce, pollPrs } from './lib/poll.mjs';

const [command, ...rest] = process.argv.slice(2);
const { values: opt, positionals: args } = parseArgs({
  args: rest,
  allowPositionals: true,
  options: {
    once: { type: 'boolean' }, wait: { type: 'boolean' }, outcome: { type: 'string' }, run: { type: 'string' },
    fixed: { type: 'string' }, kind: { type: 'string' }, file: { type: 'string' }, type: { type: 'string' },
    from: { type: 'string' }, to: { type: 'string' }, what: { type: 'string' }, where: { type: 'string' },
  },
});
const now = () => new Date().toISOString();
const print = (v) => console.log(JSON.stringify(v, null, 2));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function need(cfg, key) {
  const re = keyRe(cfg);
  for (const k of [key ?? '', (key ?? '').toUpperCase()]) if (re.test(k)) return k;
  throw new Error(`Expected a ticket key, got "${key ?? ''}"`);
}

async function evaluate(event, ctx) {
  const { cfg, tracker, st } = ctx;
  const issue = await tracker.read(event.key);
  const parent = issue.isWork && issue.parent ? await tracker.read(issue.parent) : null;
  const prs = (issue.isWork || cfg.tracker.model === 'flat') && cfg.code.host === 'github' && cfg.tracker.statuses.development.includes(issue.status)
    ? cfg.code.repos.flatMap((repo) => prsFor(openPrs(repo), issue.key))
    : [];
  if (cfg.follow.reported && ctx.me === undefined) ctx.me = (await tracker.myself()).id;
  const decision = decide({ issue, parent, prs, state: st.ticket((parent ?? issue).key), cfg, role: cfg.role, me: ctx.me ?? null, reported: st.reported(), event });
  return { decision, issue, parent };
}

const summary = (issue, parent) => (issue.unread ? null : { ticket: (parent ?? issue).summary, subtask: issue.isWork ? issue.summary : null });

const commands = {
  async doctor({ cfg }) {
    const t = cfg.tracker;
    const checks = [
      ['fence', `${cfg.fence.by}${cfg.fence.by === 'tester-field' ? ` (Tester ${cfg.fence.tester})` : cfg.fence.by === 'team' ? ` (team ${t.teamId})` : ` (project ${t.project})`}, ${cfg.fence.assignee ? `assignee ${cfg.fence.assignee}` : 'any assignee'}${cfg.fence.exclude.length ? `, excluding ${cfg.fence.exclude.join(' ')}` : ''}`],
      ['workspace', existsSync(cfg.workspace) ? cfg.workspace : `MISSING: ${cfg.workspace}`],
      ['model', t.model],
      ['posting mode', cfg.posting.mode],
      ['stages owned', Object.entries(cfg.stageOwners).filter(([, r]) => r === cfg.role || r === 'any').map(([s]) => s).join(', ') || 'none'],
    ];
    const tracker = (() => { try { return openTracker(cfg); } catch (err) { checks.push(['tracker', `FAILED: ${err.message}`]); return null; } })();
    if (tracker?.reads) {
      try { checks.push(['tracker', `${t.label}: signed in as ${(await tracker.myself()).name}`]); } catch (err) { checks.push(['tracker', `FAILED: ${err.message}`]); }
    } else if (tracker) checks.push(['tracker', `${t.label}: no adapter (manual); claims come only from test <KEY>`]);
    if (cfg.code.host === 'github') {
      try { execFileSync('gh', ['auth', 'status'], { stdio: 'pipe' }); checks.push(['gh', 'authenticated']); } catch (err) { checks.push(['gh', `FAILED: ${(err.stderr ?? err.message ?? '').toString().trim()}`]); }
    } else checks.push(['code host', `${cfg.code.host}: PRs are not read`]);
    if (cfg.legacyNames?.length) checks.push(['settings', `${cfg.envFile} uses the old names ${cfg.legacyNames.join(', ')}; they are read as the new ones. node scripts/onboard.mjs --update rewrites them`]);
    if (cfg.role === 'qa') checks.push(['webhook listener', cfg.secrets.webhookPath && cfg.secrets.webhookToken ? `127.0.0.1:${cfg.listener.port}` : 'off (poll only): __MOD_ENV___WEBHOOK_PATH/TOKEN not set']);
    for (const [k, v] of checks) console.log(`${k.padEnd(18)} ${v}`);
  },

  async watch(ctx) {
    const { cfg, st } = ctx;
    const tracker = openTracker(cfg);
    if (!tracker.reads && cfg.code.host !== 'github') {
      console.log(`${now()} idle: ${cfg.tracker.label} has no adapter and code.host is ${cfg.code.host}, so there is nothing to watch. Claim a ticket with test <KEY>.`);
      if (!opt.once) setInterval(() => {}, 1 << 30);
      return;
    }
    const tick = async () => {
      try {
        const r = tracker.reads ? await pollOnce({ cfg, tracker, st }) : pollPrs({ cfg, st, keyRe: keyRe(cfg) });
        console.log(tracker.reads
          ? `${now()} poll: ${r.tickets} tickets (${r.containers} containers you test, ${r.reported} you reported, ${r.intest} in ${cfg.tracker.statuses.test ?? 'no test status'}), ${r.prs} PRs, ${r.events} new events, ${r.replies} replies`
          : `${now()} poll: ${r.prs} PRs, ${r.events} new events (${cfg.tracker.label} has no adapter: PRs only)`);
      } catch (err) { console.error(`${now()} poll failed: ${err.message}`); }
    };
    await tick();
    if (opt.once) return;
    if (cfg.role === 'qa' && cfg.secrets.webhookPath) {
      await listen({
        port: cfg.listener.port, path: cfg.secrets.webhookPath, token: cfg.secrets.webhookToken, key: keyRe(cfg),
        onEvent: (e) => { st.append({ source: 'webhook', kind: 'status', ...e }); console.log(`${now()} webhook: ${e.key} → ${e.status}`); },
        onError: (err) => console.error(`${now()} webhook append failed: ${err.message}`),
      });
      console.log(`${now()} webhook listener on 127.0.0.1:${cfg.listener.port}`);
    }
    setInterval(tick, cfg.poll.minutes * 60_000);
  },

  async next(ctx) {
    const { cfg, st } = ctx;
    const current = st.current();
    if (current) return print({ resume: true, ...current });
    ctx.tracker = openTracker(cfg);
    for (;;) {
      const events = st.events();
      const offset = st.cursor();
      const pending = events.slice(offset);
      const latest = new Map(pending.map((e) => [e.key, e]));
      const seen = st.headsups();
      // A heads-up for every ticket that enters the test status, before any claim, once per event.
      const test = cfg.tracker.statuses.test;
      const intest = cfg.follow.headsUp && test && pending.find((e) => e.kind === 'status' && e.status === test && !seen[e.id]);
      if (intest) {
        st.setHeadsup(intest.id, now());
        return print({ headsup: 'in-test', key: intest.key, status: test, at: intest.at, source: intest.source });
      }
      // A reply on a ticket this pipeline wrote on, or a mention: shown to the person once, before any claim. Any
      // answer is drafted, gated and held for their yes (posting mode confirm).
      const reply = pending.find((e) => e.kind === 'reply' && !seen[e.id]);
      if (reply) {
        st.setHeadsup(reply.id, now());
        return print({ reply: reply.key, ...reply.comment, mention: reply.mention ?? false, at: reply.at });
      }
      if (!ctx.tracker.reads) {
        // No adapter: a PR is shown once as a notice; only test <KEY> claims a stage.
        const pr = pending.find((e) => e.kind === 'pr' && !seen[e.id]);
        if (pr) {
          st.setHeadsup(pr.id, now());
          return print({ notice: 'pr', key: pr.key, pr: pr.pr, at: pr.at, hint: `test ${pr.key} claims it` });
        }
      } else {
        for (const [i, e] of pending.entries()) {
          if (latest.get(e.key) !== e) continue;
          if (e.kind === 'reply') continue; // shown above; a reply never starts a stage by itself
          const { decision, issue, parent } = await evaluate(e, ctx);
          st.log({ event: e.id, key: e.key, source: e.source, ...decision, pr: decision.pr ? `${decision.pr.repo}#${decision.pr.number}` : undefined });
          if (!decision.run) continue;
          st.setCursor(offset + i + 1);
          const claim = { ...decision, event: e, claimedAt: now(), machine: cfg.role, summary: summary(issue, parent) };
          st.setCurrent(claim);
          return print(claim);
        }
      }
      st.setCursor(events.length);
      if (!opt.wait) return print({ idle: true, read: pending.length, ...(ctx.tracker.reads ? {} : { manual: `${cfg.tracker.label} has no adapter: claims come only from test <KEY>` }) });
      await sleep(15_000);
    }
  },

  async done({ cfg, st }) {
    const cur = st.current();
    if (!cur) throw new Error('Nothing is in flight on this machine.');
    if (cur.stage === 'ask') throw new Error(`The claim asks whether to test ${cur.reported}: answer with track ${cur.reported} yes|no.`);
    if (!['pass', 'fail', 'blocked'].includes(opt.outcome)) throw new Error('--outcome must be pass, fail or blocked');
    const state = st.ticket(cur.ticket);
    state.stages.push({
      stage: cur.stage, subtask: cur.subtask ?? null, env: cur.env ?? null, sha: cur.pr?.headRefOid ?? null,
      pr: cur.pr ? `${cur.pr.repo}#${cur.pr.number}` : null, outcome: opt.outcome, runId: opt.run ?? null, at: now(), machine: cfg.role,
    });
    state.fixed = [...new Set([...state.fixed, ...(opt.fixed ? opt.fixed.split(',') : [])])];
    st.saveTicket(state);
    st.clearCurrent();
    // The tested ticket is looked at again (sign-off may be due). A blocked run is retried on the next real event.
    if (cur.subtask && opt.outcome !== 'blocked') st.append({ source: 'internal', kind: 'status', key: cur.ticket });
    print({ recorded: state.stages.at(-1), ticket: cur.ticket });
  },

  async status({ st }) {
    const events = st.events();
    print({ current: st.current(), queued: events.length - st.cursor(), lastPoll: st.watch().polledAt ?? null });
  },

  async reported({ cfg, st }) {
    const tracker = openTracker(cfg);
    const answers = st.reported();
    const rows = await tracker.reported();
    print(rows.map((t) => ({ key: t.key, type: t.type, status: t.status, readiness: t.readiness, parent: t.parent, summary: t.summary,
      tracked: cfg.fence.tester && t.tester === cfg.fence.tester ? 'already (you are Tester)' : (answers[t.key] ?? 'not asked yet') })));
  },

  async track({ cfg, st }) {
    const key = need(cfg, args[0]);
    const answer = args[1];
    if (!['yes', 'no'].includes(answer)) throw new Error('track <KEY> yes|no');
    st.setReported(key, answer);
    const cur = st.current();
    if (cur?.stage === 'ask' && cur.reported === key) st.clearCurrent();
    if (answer === 'yes') st.append({ source: 'manual', kind: 'reported', key });
    print({ key, answer, settled: cur?.stage === 'ask' && cur.reported === key });
  },

  // The person named the ticket, so the claim skips the queue and the fence; it still waits for the one in flight.
  async test({ cfg, st }) {
    const key = need(cfg, args[0]);
    const cur = st.current();
    if (cur) throw new Error(`${cur.subtask ?? cur.reported ?? cur.ticket} stage ${cur.stage} is in flight; settle it (QA done) before testing ${key}.`);
    const tracker = openTracker(cfg);
    const issue = await tracker.read(key);
    const parent = issue.isWork && issue.parent ? await tracker.read(issue.parent) : null;
    const decision = target({ issue, parent, state: st.ticket((parent ?? issue).key), cfg, role: cfg.role });
    const event = { id: `test-${randomUUID()}`, at: now(), source: 'manual', kind: 'test', key };
    st.log({ event: event.id, key, source: 'manual', ...decision });
    if (!decision.run) throw new Error(`${key} cannot be targeted: ${decision.reason}`);
    const claim = { ...decision, event, claimedAt: now(), machine: cfg.role, summary: summary(issue, parent) };
    st.setCurrent(claim);
    print(claim);
  },

  async emit({ cfg, st }) {
    print(st.append({ source: 'manual', kind: opt.kind ?? 'status', key: need(cfg, args[0]) }));
  },

  async 'check-post'({ cfg }) {
    // A binary attachment (image, video) has no text to check: its bytes can look like a local path by chance.
    const raw = opt.file ? readFileSync(opt.file) : Buffer.alloc(0);
    const text = opt.kind === 'attachment' && raw.subarray(0, 8000).includes(0) ? '' : raw.toString('utf8');
    const result = gate({ kind: opt.kind, text, transition: { type: opt.type, from: opt.from, to: opt.to }, cfg });
    // The text to post is the draft without its priority tags, written next to it: post that file, never the draft.
    const post = result.ok && text && opt.kind !== 'attachment' ? opt.file.replace(/(\.\w+)?$/, '.post$1') : undefined;
    if (post) writeFileSync(post, stripPriority(text));
    print({ ...result, post });
    if (!result.ok) process.exitCode = 2;
  },

  async record({ cfg, st }) {
    const [what, key, ...ids] = args;
    const state = st.ticket(need(cfg, key));
    if (what === 'fixed' || what === 'answered') state[what] = [...new Set([...state[what], ...ids])];
    else if (what === 'write') state.writes.push({ what: opt.what, where: opt.where, runId: opt.run ?? null, at: now(), machine: cfg.role });
    else if (what === 'move') {
      const receipt = join(cfg.achilles, 'adversarial-verification', `${key}.json`);
      const hash = existsSync(receipt) ? createHash('sha256').update(readFileSync(receipt)).digest('hex').slice(0, 12) : 'none';
      if (!existsSync(cfg.ledger)) appendFileSync(cfg.ledger, '| Ticket | From | To | Run | Receipt | Time |\n| --- | --- | --- | --- | --- | --- |\n');
      appendFileSync(cfg.ledger, `| ${key} | ${opt.from} | ${opt.to} | ${opt.run ?? ''} | ${hash} | ${now()} |\n`);
      state.writes.push({ what: `transition ${opt.from} → ${opt.to}`, runId: opt.run ?? null, at: now(), machine: cfg.role });
    } else throw new Error('record fixed|answered|write|move');
    st.saveTicket(state);
    print(state);
  },

  async 'signoff-check'({ cfg, st }) {
    const key = need(cfg, args[0]);
    const result = proofs({ achillesDir: cfg.achilles, ticket: key, state: st.ticket(key), minScore: cfg.signoff.minReceiptScore, sharedName: envName(cfg, 'shared') });
    for (const p of result.proofs) console.log(`${p.ok ? 'ok  ' : 'FAIL'} ${p.proof}: ${p.detail}`);
    if (!result.ok) process.exitCode = 2;
  },

  async attach({ cfg }) {
    const [key, ...files] = args;
    if (!files.length) throw new Error('attach <KEY> <files...>');
    if (!(cfg.writes[cfg.role] ?? []).includes('attachment')) throw new Error(`The ${cfg.role} machine may not upload attachments (config writes.${cfg.role}).`);
    const tracker = openTracker(cfg);
    if (!tracker.reads) throw new Error(noAdapter(cfg, 'attach the files to the ticket'));
    print(await tracker.attach(need(cfg, key), files));
  },
};

const run = commands[command];
if (!run) {
  console.error(`Unknown command "${command ?? ''}". Commands: ${Object.keys(commands).join(', ')}`);
  process.exit(1);
}
try {
  const cfg = loadConfig();
  await run({ cfg, st: store(cfg.dir) });
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
