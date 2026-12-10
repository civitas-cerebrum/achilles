// The Jira adapter: a REST client for the watchers, the ticket shape the engine reads, and the queries the poll
// runs, all driven by cfg.tracker. Reads only, except the attachments endpoint: every state-changing write goes
// through Claude and the outbound gate.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

export function jiraClient({ site, email, token, label = 'Jira' }, fetchImpl = globalThis.fetch) {
  if (!email || !token) throw new Error(`TRACKER_EMAIL and TRACKER_API_TOKEN (or TRACKER_API_TOKEN_FILE) are not set; the watcher reads ${label} with your own account token.`);
  const auth = `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`;
  const base = `https://${site}/rest/api/3`;

  async function call(method, path, { body, headers } = {}) {
    const res = await fetchImpl(base + path, { method, body, headers: { Authorization: auth, Accept: 'application/json', ...headers } });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`${label} ${method} ${path.split('?')[0]} answered ${res.status} ${res.statusText}: ${text.slice(0, 400)}`);
    }
    return res.status === 204 ? null : res.json();
  }

  return {
    myself: () => call('GET', '/myself'),
    issue: (key, fields) => call('GET', `/issue/${encodeURIComponent(key)}?fields=${fields.join(',')}`),
    async search(jql, fields) {
      const issues = [];
      let next;
      do {
        const q = new URLSearchParams({ jql, fields: fields.join(','), maxResults: '100', ...(next ? { nextPageToken: next } : {}) });
        const page = await call('GET', `/search/jql?${q}`);
        issues.push(...(page.issues ?? []));
        next = page.isLast ? undefined : page.nextPageToken;
      } while (next);
      return issues;
    },
    // Newest comments first, with their author and creation time (body as Atlassian document format).
    comments: (key, max = 20) => call('GET', `/issue/${encodeURIComponent(key)}/comment?orderBy=-created&maxResults=${max}`).then((r) => r?.comments ?? []),
    attach(key, files) {
      const form = new FormData();
      for (const f of files) form.append('file', new Blob([readFileSync(f)]), basename(f));
      return call('POST', `/issue/${encodeURIComponent(key)}/attachments`, { body: form, headers: { 'X-Atlassian-Token': 'no-check' } });
    },
  };
}

const workTypes = (t) => [...new Set([...t.types.work, t.types.rework].filter(Boolean))];
export const ticketFields = (cfg) => ['summary', 'status', 'issuetype', 'parent', 'assignee', 'reporter', 'subtasks',
  ...Object.values(cfg.tracker.fields).filter(Boolean)];

// A field value as an id: a user (accountId), a team or option (id, value), or a plain string.
const idOf = (v) => (v == null ? null : typeof v === 'string' ? v : v.accountId ?? v.id ?? v.value ?? null);
const valueOf = (v) => (v == null ? null : typeof v === 'string' ? v : v.value ?? v.name ?? null);

export function toTicket(raw, cfg) {
  const f = raw.fields ?? {};
  const t = cfg.tracker;
  const type = f.issuetype?.name ?? null;
  const at = (field) => (field ? f[field] : undefined);
  return {
    key: raw.key,
    summary: f.summary ?? null,
    type,
    isWork: t.model === 'split' && (Boolean(f.issuetype?.subtask) || workTypes(t).includes(type)),
    status: f.status?.name ?? null,
    parent: f.parent?.key ?? null,
    parentType: f.parent?.fields?.issuetype?.name ?? null,
    assignee: f.assignee?.accountId ?? null,
    reporter: f.reporter?.accountId ?? null,
    tester: idOf(at(t.fields.tester)),
    team: idOf(at(t.fields.team)),
    readiness: valueOf(at(t.fields.readiness)),
    work: (f.subtasks ?? []).map((s) => ({ key: s.key, status: s.fields?.status?.name ?? null, type: s.fields?.issuetype?.name ?? null })),
  };
}

// A tested ticket with no Tester of its own takes the Tester of its container (an epic, say). Its own Tester,
// when set, always wins. Off unless both types.container and fields.tester are set.
export async function inheritTester(ticket, get, cfg) {
  const { types, fields } = cfg.tracker;
  if (!types.container || !fields.tester || !ticket || ticket.isWork || ticket.tester || !ticket.parent) return ticket;
  const c = await get(ticket.parent);
  return c.type === types.container && c.tester ? { ...ticket, tester: c.tester, testerFrom: c.key } : ticket;
}

// JQL addresses a custom field as cf[<number>].
export const fieldRef = (id) => (id.startsWith('customfield_') ? `cf[${id.slice('customfield_'.length)}]` : id);
const quoted = (xs) => xs.map((x) => `"${x}"`).join(', ');
const and = (...clauses) => clauses.filter(Boolean).join(' AND ');
const project = (t) => `project = ${t.project}`;
const team = (t) => (t.fields.team && t.teamId ? `${fieldRef(t.fields.team)} = "${t.teamId}"` : null);
const tested = (t) => `issuetype in (${quoted(t.types.tested)})`;
const live = (t) => (t.statuses.ignored.length ? `status not in (${quoted(t.statuses.ignored)})` : null);

// The tested tickets inside the fence: the person's (Tester field), the team's, or the whole project's.
export function fenceQuery(cfg, me) {
  const t = cfg.tracker;
  const by = cfg.fence.by;
  return and(project(t), by !== 'project' && team(t), by === 'tester-field' && `${fieldRef(t.fields.tester)} = "${me}"`, tested(t), live(t));
}
// Containers the person is Tester on; their tested tickets without a Tester of their own are the person's too.
export function containerQuery(cfg, me) {
  const t = cfg.tracker;
  return and(project(t), `${fieldRef(t.fields.tester)} = "${me}"`, `issuetype = "${t.types.container}"`, live(t));
}
export function containerChildrenQuery(cfg, keys) {
  const t = cfg.tracker;
  return and(`parent in (${keys.join(', ')})`, `${fieldRef(t.fields.tester)} is EMPTY`, tested(t), live(t));
}
// Open tickets the token's owner reported, any Tester, any refinement state.
export function reportedQuery(cfg) {
  const t = cfg.tracker;
  return and(project(t), 'reporter = currentUser()', 'statusCategory != Done', `issuetype in (${quoted([...t.types.tested, ...workTypes(t)])})`, live(t));
}
// The team's test column, any Tester: watched only for the heads-up; the fence still decides what is tested.
export function columnQuery(cfg) {
  const t = cfg.tracker;
  return and(project(t), team(t), `status = "${t.statuses.test}"`);
}
// The work items under tested tickets (what a ticket's work list is made of).
export function childrenQuery(cfg, keys) {
  const w = workTypes(cfg.tracker);
  return and(`parent in (${keys.join(', ')})`, w.length && `issuetype in (${quoted(w)})`);
}
// Everything the poll follows under the tested tickets: the work items and a defect filed under the ticket
// (types.bug), so its status changes reach the inbox too.
export function childEventsQuery(cfg, keys) {
  const t = cfg.tracker;
  const types = [...new Set([...workTypes(t), t.types.bug].filter(Boolean))];
  return and(`parent in (${keys.join(', ')})`, types.length && `issuetype in (${quoted(types)})`);
}
export function updatedQuery(cfg, sinceIso) {
  const updated = new Date(Date.parse(sinceIso) - 60_000).toISOString().slice(0, 16).replace('T', ' ');
  return `project = ${cfg.tracker.project} AND updated >= "${updated}" ORDER BY updated DESC`;
}

// Plain text of an Atlassian document (comment bodies), and the account ids it mentions.
export function adfText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'mention') return node.attrs?.text ?? '@';
  return (node.content ?? []).map(adfText).join(node.type === 'doc' ? '\n' : node.type === 'paragraph' ? '' : ' ');
}
export const mentionIds = (node) => (!node || typeof node !== 'object' ? []
  : [...(node.type === 'mention' && node.attrs?.id ? [node.attrs.id] : []), ...(node.content ?? []).flatMap(mentionIds)]);

export const toComment = (c) => ({ id: c.id, authorId: c.author?.accountId ?? null, author: c.author?.displayName ?? null,
  created: c.created, parentId: c.parentId ?? null, text: adfText(c.body), mentions: mentionIds(c.body) });

// The tracker interface the engine uses (see ../tracker.mjs).
export function open(cfg, fetchImpl = globalThis.fetch) {
  const t = cfg.tracker;
  const api = jiraClient({ site: t.site, label: t.label, email: cfg.secrets.trackerEmail, token: cfg.secrets.trackerToken }, fetchImpl);
  const fields = ticketFields(cfg);
  const get = async (key) => toTicket(await api.issue(key, fields), cfg);
  const search = async (jql) => (await api.search(jql, fields)).map((r) => toTicket(r, cfg));
  return {
    kind: 'jira',
    reads: true,
    async myself() { const m = await api.myself(); return { id: m.accountId, name: m.displayName }; },
    get,
    search,
    // A ticket as the engine decides on it: Tester inherited from its container, and in the split model a tested
    // ticket's work items read by query (child issues of any work type, not only sub-tasks).
    async read(key) {
      const ticket = await inheritTester(await get(key), get, cfg);
      if (t.model !== 'split' || ticket.isWork || !t.types.tested.includes(ticket.type) || !workTypes(t).length) return ticket;
      const work = (await search(childrenQuery(cfg, [key]))).map((w) => ({ key: w.key, status: w.status, type: w.type }));
      return { ...ticket, work: [...new Map([...ticket.work, ...work].map((w) => [w.key, w])).values()] };
    },
    async fenced(me) {
      const own = await search(fenceQuery(cfg, me));
      if (cfg.fence.by !== 'tester-field' || !t.types.container) return { tickets: own, containers: 0 };
      const containers = (await api.search(containerQuery(cfg, me), ['summary'])).map((r) => r.key);
      const inherited = containers.length ? (await search(containerChildrenQuery(cfg, containers))).map((x) => ({ ...x, tester: me })) : [];
      return { tickets: [...new Map([...own, ...inherited].map((x) => [x.key, x])).values()], containers: containers.length };
    },
    reported: () => search(reportedQuery(cfg)),
    children: async (keys) => (keys.length ? search(childEventsQuery(cfg, keys)) : []),
    column: async () => (t.statuses.test ? search(columnQuery(cfg)) : []),
    updatedSince: async (iso) => (await api.search(updatedQuery(cfg, iso), ['summary'])).map((r) => r.key),
    comments: async (key, max) => (await api.comments(key, max)).map(toComment),
    attach: async (key, files) => (await api.attach(key, files)).map((a) => ({ id: a.id, filename: a.filename, size: a.size })),
  };
}
