// Preloaded into the CLI under test: a fake Jira answering from FAKE_TRACKER (JSON map key → raw issue).
// /myself, /issue/<KEY>, /issue/<KEY>/comment, /issue/<KEY>/attachments and /search/jql (parent filters only).
const issues = JSON.parse(process.env.FAKE_TRACKER ?? '{}');
const ok = (body) => ({ ok: true, status: 200, json: async () => body });
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(url);
  const path = u.pathname.replace(/^\/rest\/api\/3/, '');
  if (u.host !== 'acme.example') return { ok: false, status: 502, statusText: 'Bad Gateway', text: async () => `unexpected host ${u.host}` };
  if (path === '/myself') return ok({ accountId: process.env.FAKE_ME ?? 'fake-me', displayName: 'Fake Person' });
  if (path === '/search/jql') {
    const jql = u.searchParams.get('jql');
    const parents = jql.match(/parent in \(([^)]*)\)/)?.[1].split(',').map((s) => s.trim());
    const list = Object.values(issues).filter((i) => !parents || parents.includes(i.fields?.parent?.key));
    return ok({ issues: parents ? list : [], isLast: true });
  }
  const m = path.match(/^\/issue\/([^/]+)(?:\/(comment|attachments))?$/);
  const key = decodeURIComponent(m?.[1] ?? '');
  if (m?.[2] === 'comment') return ok({ comments: [] });
  if (m?.[2] === 'attachments' && init.method === 'POST') return ok([...init.body.getAll('file')].map((f, i) => ({ id: String(i + 1), filename: f.name, size: f.size })));
  const body = issues[key];
  return body ? ok(body) : { ok: false, status: 404, statusText: 'Not Found', text: async () => `{"errorMessages":["Issue ${key} does not exist"]}` };
};
