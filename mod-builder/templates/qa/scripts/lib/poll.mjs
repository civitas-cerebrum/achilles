// The reconciliation poll: one pass over the fenced tickets and their open PRs, appending an event for every status,
// readiness or PR head that changed since the last pass, plus replies and mentions (follow.*). Catches whatever the
// webhook missed, and is the only source of the PR signal on a machine without the developer hook.
import { branchKey, openPrs, prsFor } from './github.mjs';

export function changes(previous, tickets, prs, readyValue = null) {
  const statuses = Object.fromEntries(tickets.map((t) => [t.key, t.status]));
  const readiness = Object.fromEntries(tickets.filter((t) => !t.isWork).map((t) => [t.key, t.readiness]));
  const heads = Object.fromEntries(prs.map((p) => [`${p.repo}#${p.number}`, p.headRefOid]));
  const events = [
    ...tickets.filter((t) => previous.statuses?.[t.key] !== t.status).map((t) => ({ source: 'poll', kind: 'status', key: t.key, status: t.status })),
    // Refinement marks a ticket ready without moving it: that alone starts pre-work.
    ...(readyValue == null ? [] : tickets.filter((t) => !t.isWork && previous.statuses?.[t.key] === t.status && t.readiness === readyValue && (previous.readiness?.[t.key] ?? null) !== readyValue)
      .map((t) => ({ source: 'poll', kind: 'readiness', key: t.key, readiness: t.readiness }))),
    ...prs.filter((p) => previous.heads?.[`${p.repo}#${p.number}`] !== p.headRefOid)
      .map((p) => ({ source: 'poll', kind: 'pr', key: p.key, pr: { repo: p.repo, number: p.number, sha: p.headRefOid, draft: p.isDraft } })),
  ];
  return { events, snapshot: { statuses, readiness, heads } };
}

const excerpt = (c) => c.text.replace(/\s+/g, ' ').trim().slice(0, 280);
const asEvent = (key, c, extra = {}) => ({ source: 'poll', kind: 'reply', key, ...extra,
  comment: { id: c.id, author: c.author, created: c.created, parentId: c.parentId, excerpt: excerpt(c) } });

// Replies on tickets this pipeline posted on or filed: every comment by someone else since the last pass. A ticket
// seen for the first time is baselined at now, so replies handled before the watch began are not raised. Only this
// project's tickets: a write can quote other ids, and one unreadable ticket (404) is dropped instead of failing the poll.
export async function replies({ cfg, tracker, keys, me, previous = {}, nowIso = new Date().toISOString() }) {
  const seen = { ...previous };
  const events = [];
  for (const key of keys.filter((k) => k.startsWith(`${cfg.tracker.project}-`))) {
    if (!seen[key]) { seen[key] = nowIso; continue; }
    const since = Date.parse(seen[key]);
    let list;
    try { list = await tracker.comments(key); } catch (err) { if (/ 404 /.test(err.message)) { delete seen[key]; continue; } throw err; }
    const fresh = list.filter((c) => Date.parse(c.created) > since && c.authorId !== me);
    for (const c of fresh.reverse()) events.push(asEvent(key, c));
    seen[key] = new Date(Math.max(since, ...fresh.map((c) => Date.parse(c.created)))).toISOString();
  }
  return { events, seen };
}

// Mentions of the person anywhere in the project: comments created since the last pass, on any ticket updated since
// then, that mention their account. The first pass only records the time.
export async function mentionsOf({ tracker, me, since, nowIso = new Date().toISOString(), skip = new Set() }) {
  if (!since) return { events: [], at: nowIso };
  const events = [];
  for (const key of (await tracker.updatedSince(since)).slice(0, 100)) {
    const fresh = (await tracker.comments(key, 10)).filter((c) => Date.parse(c.created) > Date.parse(since)
      && c.authorId !== me && (c.mentions ?? []).includes(me) && !skip.has(c.id));
    for (const c of fresh.reverse()) events.push(asEvent(key, c, { mention: true }));
  }
  return { events, at: nowIso };
}

// A tracker with no adapter: only PR heads, keyed by the ticket key their branch starts with.
export function pollPrs({ cfg, st, listPrs = openPrs, keyRe }) {
  const prs = cfg.code.repos.flatMap((repo) => listPrs(repo))
    .flatMap((p) => { const key = branchKey(p.headRefName); return key && keyRe.test(key) ? [{ ...p, key }] : []; });
  const previous = st.watch();
  const { events, snapshot } = changes({ heads: previous.heads }, [], prs);
  for (const e of events) st.append(e);
  st.setWatch({ ...previous, heads: snapshot.heads, polledAt: new Date().toISOString() });
  return { tickets: 0, containers: 0, reported: 0, intest: 0, prs: prs.length, events: events.length, replies: 0 };
}

export async function pollOnce({ cfg, tracker, st, listPrs = openPrs }) {
  const { follow, tracker: t, code } = cfg;
  const flat = t.model === 'flat';
  const me = cfg.fence.tester ?? (follow.reported || follow.replies || follow.mentions ? (await tracker.myself()).id : null);
  const fenced = await tracker.fenced(me);
  // Tickets you reported: followed while your answer is not no; a reported work item only under a tested ticket.
  const answers = st.reported();
  const reported = follow.reported
    ? (await tracker.reported()).filter((x) => answers[x.key] !== 'no' && !fenced.tickets.some((p) => p.key === x.key))
      .filter((x) => !x.isWork || t.types.tested.includes(x.parentType))
    : [];
  const followed = [...fenced.tickets, ...reported.filter((x) => !x.isWork)];
  const children = flat ? [] : await tracker.children(followed.map((p) => p.key));
  const column = follow.headsUp ? await tracker.column() : [];
  const tickets = [...new Map([...column, ...fenced.tickets, ...reported, ...children].map((x) => [x.key, x])).values()];
  const working = tickets.filter((x) => (x.isWork || flat) && t.statuses.development.includes(x.status));
  const all = working.length && code.host === 'github' ? code.repos.flatMap((repo) => listPrs(repo)) : [];
  const prs = working.flatMap((x) => prsFor(all, x.key).map((p) => ({ ...p, key: x.key })));

  const previous = st.watch();
  const { events, snapshot } = changes(previous, tickets, prs, t.readyValue);
  const r = follow.replies && me ? await replies({ cfg, tracker, me, keys: st.written(), previous: previous.comments }) : { events: [], seen: previous.comments ?? {} };
  // A comment already raised (by the replies pass, now or earlier) is not raised again as a mention.
  const skip = new Set([...st.events().filter((e) => e.kind === 'reply').map((e) => e.comment?.id), ...r.events.map((e) => e.comment.id)]);
  const m = follow.mentions && me ? await mentionsOf({ tracker, me, since: previous.mentionsAt, skip }) : { events: [], at: null };
  for (const e of [...events, ...r.events, ...m.events]) st.append(e);
  st.setWatch({ ...snapshot, comments: r.seen, mentionsAt: m.at, polledAt: new Date().toISOString() });
  return { tickets: tickets.length, containers: fenced.containers, reported: reported.length, intest: column.length, prs: prs.length, events: events.length, replies: r.events.length + m.events.length };
}
