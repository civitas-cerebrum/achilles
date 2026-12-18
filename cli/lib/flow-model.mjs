// flow-model.mjs — what achilles-flow reads out of an API transcript (achilles/api-transcript@1):
// each call's verdict (from its checks, never from its HTTP status), the relevant payload fields,
// the captions, the closing card and the Mermaid sequence. Pure functions with no imports: the same
// text is inlined into flow.html (every `export ` stripped), so the page and the CLI cannot disagree.

export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** 'fail' when a check failed; 'pass' when every check (at least one) held; 'error' for a request with no response; else 'none'. */
export function callState(c) {
  const checks = c.checks || [];
  if (checks.some(k => !k.pass)) return 'fail';
  if (checks.length > 0) return 'pass';
  if (!c.response) return 'error';
  return 'none';
}

export function actorOf(c) {
  return c.actor || (c.provider ? `Client (${c.provider})` : 'Client');
}

export function apiOf(c) {
  if (c.provider) return c.provider;
  // Read the host as text: the URL may already be masked (a declared secret host), and new URL() would
  // turn the mask into its punycode form.
  const m = /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?([^/?#]+)/i.exec(String(c.request.url || ''));
  return m ? m[1] : 'API';
}

/** A value as one line of text: strings as they are, anything else as JSON. */
export function fmt(v) {
  if (v === undefined) return 'undefined';
  return typeof v === 'string' ? v : JSON.stringify(v);
}

export function short(s, n = 80) {
  s = String(s);
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

export function statusText(c) {
  if (!c.response) return c.error ? `request failed (${c.error.name})` : 'no response';
  return `${c.response.status}${c.response.statusText ? ` ${c.response.statusText}` : ''}`;
}

export function checkText(k) {
  if (k.kind === 'status') return k.pass ? `status ${fmt(k.actual)}` : `status expected ${fmt(k.expected)}, got ${fmt(k.actual)}`;
  const what = k.kind === 'header' ? `header ${k.path}` : k.path;
  if (k.pass) return k.kind === 'header' && k.expected === null ? `${what} present` : `${what} = ${short(fmt(k.kind === 'field' && /\*/.test(k.path) ? k.expected : k.actual), 60)}`;
  return `${what} expected ${short(fmt(k.expected), 60)}, got ${short(fmt(k.actual), 60)}${k.failAt ? ` at ${k.failAt}` : ''}`;
}

/** Counts and the first failed check of the whole transcript. */
export function summary(t) {
  const all = t.calls.flatMap(c => (c.checks || []).map(k => ({ call: c, check: k })));
  const failed = all.filter(x => !x.check.pass);
  const testFailed = !['passed', 'skipped'].includes(t.test.status);
  return { calls: t.calls.length, checks: all.length, failedChecks: failed.length, firstFail: failed[0] || null, failed: failed.length > 0 || testFailed, testFailed };
}

function walkBody(value, segs, prefix, out) {
  if (segs.length === 0) { out.push(prefix.join('.')); return out; }
  const [h, ...rest] = segs;
  if (h === '*') {
    if (Array.isArray(value)) value.forEach((v, i) => walkBody(v, rest, [...prefix, String(i)], out));
    else if (value && typeof value === 'object') for (const k of Object.keys(value)) walkBody(value[k], rest, [...prefix, k], out);
    return out;
  }
  if (value === null || typeof value !== 'object' || !(h in value)) return out;
  return walkBody(value[h], rest, [...prefix, h], out);
}

function getAt(value, path) {
  return path.split('.').reduce((v, k) => (v === null || v === undefined ? undefined : v[k]), value);
}

/**
 * The relevance rule. Request and response fields worth showing, keyed by path ('body.x', 'headers.y',
 * 'query.z') with a class: 'pass' (a check read it and it held), 'fail' (the first offending value),
 * 'ctx' (the failed value's siblings, to show what leaked), 'carry' (a value carried between calls).
 */
export function marks(c, t) {
  const req = {};
  const res = {};
  const body = c.response ? c.response.body : undefined;
  for (const k of c.checks || []) {
    if (k.kind === 'header') {
      const name = Object.keys((c.response && c.response.headers) || {}).find(h => h.toLowerCase() === k.path.toLowerCase()) || k.path.toLowerCase();
      res[`headers.${name}`] = k.pass ? 'pass' : 'fail';
    } else if (k.kind === 'field') {
      if (k.pass) {
        for (const p of walkBody(body, k.path.split('.').filter(Boolean), [], [])) res[`body.${p}`] = res[`body.${p}`] || 'pass';
      } else {
        const at = k.failAt || k.path;
        res[`body.${at}`] = 'fail';
        const parentPath = at.split('.').slice(0, -1).join('.');
        const parent = parentPath ? getAt(body, parentPath) : body;
        if (parent && typeof parent === 'object' && !Array.isArray(parent)) {
          Object.keys(parent).filter(key => (parent[key] === null || typeof parent[key] !== 'object') && `${parentPath ? `${parentPath}.` : ''}${key}` !== at).slice(0, 4)
            .forEach(key => { const p = `body.${parentPath ? `${parentPath}.` : ''}${key}`; res[p] = res[p] || 'ctx'; });
        }
      }
    }
  }
  for (const later of t.calls) {
    for (const l of later.links || []) {
      if (l.from !== c.id) continue;
      const m = /^response\.(body|headers)\.(.+)$/.exec(l.fromPath);
      if (m) res[`${m[1]}.${m[2]}`] = res[`${m[1]}.${m[2]}`] || 'carry';
    }
  }
  for (const l of c.links || []) {
    const m = /^request\.(headers|body|query|path)\.(.+)$/.exec(l.toPath);
    if (m) req[`${m[1]}.${m[2]}`] = 'carry';
    // a link drawn into a response (older transcripts) still shows on the response
    const r = /^response\.(body|headers)\.(.+)$/.exec(l.toPath);
    if (r) res[`${r[1]}.${r[2]}`] = res[`${r[1]}.${r[2]}`] || 'carry';
  }
  return { req, res };
}

/** Renders a JSON value as HTML, keeping only the marked paths and folding the rest into "… N more fields". */
export function renderJson(v, m, pre = '', ind = 0) {
  const pad = '  '.repeat(ind);
  if (v === null || typeof v !== 'object') return esc(JSON.stringify(v === undefined ? null : v));
  const isA = Array.isArray(v);
  const ks = isA ? v.map((_, i) => String(i)) : Object.keys(v);
  const keep = ks.filter(k => Object.keys(m).some(p => p === pre + k || p.startsWith(`${pre + k}.`)));
  const lines = keep.map(k => {
    const p = pre + k;
    const cls = m[p];
    const val = v[k];
    let body;
    if (cls && val !== null && typeof val === 'object') body = esc(JSON.stringify(val, null, 2)).split('\n').join(`\n${pad}  `);
    else body = renderJson(val, m, `${p}.`, ind + 1);
    if (cls && cls !== 'ctx') body = `<span class="hl-${cls}">${body}</span>`;
    return `${pad}  ${isA ? '' : `<span class="k">"${esc(k)}"</span>: `}${body}`;
  });
  const hid = ks.length - keep.length;
  if (hid) lines.push(`${pad}  <span class="more">… ${hid} more ${isA ? 'item' : 'field'}${hid > 1 ? 's' : ''}</span>`);
  if (lines.length === 0) return isA ? '[]' : '{}';
  return `${isA ? '[' : '{'}\n${lines.join(',\n')}\n${pad}${isA ? ']' : '}'}`;
}

/** The request side of the lens: headers, query and body, the marked parts only (the body in full when nothing is marked). */
export function requestView(c, mk) {
  const q = c.request;
  const view = {};
  if (q.headers && Object.keys(q.headers).length) view.headers = q.headers;
  if (q.query && Object.keys(q.query).length) view.query = q.query;
  if (q.body !== undefined) view.body = q.body;
  const m = Object.fromEntries(Object.entries(mk).filter(([p]) => !p.startsWith('path.')));
  if (Object.keys(m).length === 0) {
    if (q.body === undefined && !view.query) return '<span class="more">no query or body</span>';
    for (const k of Object.keys(view.query || {})) m[`query.${k}`] = 'ctx';
    if (q.body !== undefined && q.body !== null && typeof q.body === 'object') for (const k of Object.keys(q.body)) m[`body.${k}`] = 'ctx';
    else if (q.body !== undefined) m.body = 'ctx';
  }
  return renderJson(view, m);
}

/** The response side: the body's marked fields (with its headers when a header is marked). */
export function responseView(c, mk) {
  if (!c.response) return `<span class="hl-fail">${esc(c.error ? `${c.error.name}: ${c.error.message}` : 'no response')}</span>`;
  const b = c.response.body;
  const headerMarked = Object.keys(mk).some(p => p.startsWith('headers.'));
  if (headerMarked) return renderJson({ headers: c.response.headers, body: b }, mk);
  if (typeof b === 'string') return `${esc(short(b, 600))}${c.response.truncated ? '<span class="more"> … (truncated)</span>' : ''}`;
  const m = {};
  for (const [p, v] of Object.entries(mk)) if (p.startsWith('body.')) m[p.slice(5)] = v;
  if (b === null || typeof b !== 'object') return renderJson(b, m);
  return renderJson(b, m);
}

/** The caption of a call's beat, generated from its method, path, actor, status and checks. */
export function caption(c, t) {
  const n = t.calls.indexOf(c) + 1;
  const parts = [`Step ${n}: ${actorOf(c)} sends ${c.request.method} ${short(c.request.path, 60)}`];
  const carried = (c.links || []).map(l => {
    const from = t.calls.find(x => x.id === l.from);
    return `${l.display} from step ${from ? t.calls.indexOf(from) + 1 : '?'}`;
  });
  if (carried.length) parts[0] += `, carrying ${carried.join(' and ')}`;
  parts[0] += c.response ? ` → ${statusText(c)}.` : `: the request failed (${short(c.error ? c.error.message : 'no response', 90)}).`;
  const checks = c.checks || [];
  const failed = checks.filter(k => !k.pass);
  if (failed.length) parts.push(`✗ ${failed.map(checkText).join('; ')}.`);
  else if (checks.length) parts.push(`✓ ${checks.map(checkText).join('; ')}.`);
  else parts.push('No checks on this call.');
  return parts.join(' ');
}

export function titleCard(t) {
  const s = summary(t);
  return {
    kicker: 'Achilles · API evidence',
    title: t.test.title,
    sub: `${s.calls} API call${s.calls === 1 ? '' : 's'} · ${s.checks} check${s.checks === 1 ? '' : 's'} · ${t.test.file}${t.test.line ? `:${t.test.line}` : ''}`,
  };
}

/**
 * The run's verdict in the words every evidence video's closing card uses (cli/lib/verdict.mjs VERDICTS; this module
 * has no imports, so the mapping is kept here and a test holds the two together): a failed check, or a failed or
 * timed-out test, fails; a skipped test is skipped; an interrupted one is blocked; otherwise passed. A transcript
 * records no expectedStatus, so a test.fail() sentinel cannot be told apart here (never reproduced/not-reproduced).
 */
export function outcome(t) {
  const s = summary(t);
  if (s.failedChecks > 0) return 'failed';
  if (t.test.status === 'skipped') return 'skipped';
  if (t.test.status === 'interrupted') return 'blocked';
  return s.testFailed ? 'failed' : 'passed';
}

/**
 * The closing card: the verdict first (`verdict` is its line, opening with the verdict's words, `outcome` the verdict
 * itself), then expected against actual.
 */
export function closing(t) {
  const s = summary(t);
  const result = outcome(t);
  if (s.firstFail) {
    const { call, check } = s.firstFail;
    const n = t.calls.indexOf(call) + 1;
    const where = check.kind === 'status' ? 'status' : check.kind === 'header' ? `header ${check.path}` : check.path;
    return {
      verdict: `✗ Failed · ${s.failedChecks} of ${s.checks} check${s.checks === 1 ? '' : 's'}`,
      outcome: result,
      failed: true,
      expected: `Step ${n} (${call.request.method} ${call.request.path}, ${actorOf(call)}): ${where} = ${fmt(check.expected)}${/\*/.test(check.path) ? ' for every element' : ''}.`,
      actual: `${check.failAt || where} = ${fmt(check.actual)}${check.message && !/^Expected/.test(check.message) ? ` (${check.message})` : ''}.`,
    };
  }
  if (result === 'blocked') {
    return { verdict: '⊘ Blocked · the run was interrupted; every recorded check held', outcome: result, failed: false, expected: `All ${s.checks} recorded checks hold and the test passes.`, actual: 'The run was interrupted before the test finished.' };
  }
  if (s.testFailed) {
    return { verdict: `✗ Failed · ${t.test.status === 'timedOut' ? 'timed out; ' : ''}every recorded check held`, outcome: result, failed: true, expected: `All ${s.checks} recorded checks hold and the test passes.`, actual: `The test ended ${t.test.status} outside the recorded API checks.` };
  }
  if (result === 'skipped') {
    return { verdict: `⊘ Skipped · ${s.checks} check${s.checks === 1 ? '' : 's'} recorded`, outcome: result, failed: false, expected: 'The test runs and its checks hold.', actual: 'The test was skipped.' };
  }
  return { verdict: `✓ Passed · ${s.checks} check${s.checks === 1 ? '' : 's'}`, outcome: result, failed: false, expected: `All ${s.checks} checks on ${s.calls} call${s.calls === 1 ? '' : 's'} hold.`, actual: `All ${s.checks} held.` };
}

/** How long a text needs on screen: 400 ms plus 300 ms a word, never under `min`. */
export function readingMs(text, min) {
  return Math.max(min, 400 + String(text).split(/\s+/).filter(Boolean).length * 300);
}

/** The video's beats: title card, one per call (failing ones held longer), closing card. */
export function beats(t) {
  const out = [{ kind: 'title', ms: 3500 }];
  t.calls.forEach((c, i) => {
    const text = caption(c, t);
    const bad = ['fail', 'error'].includes(callState(c));
    out.push({ kind: 'call', index: i, callId: c.id, caption: text, state: callState(c), ms: bad ? Math.max(6000, Math.round(readingMs(text, 0) * 1.5)) : readingMs(text, 3000) });
  });
  const cl = closing(t);
  out.push({ kind: 'closing', caption: `${cl.verdict}. Expected: ${cl.expected} Actual: ${cl.actual}`, ms: readingMs(`${cl.expected} ${cl.actual}`, 6000) });
  // A failing beat is the one to watch: it holds at least as long as the longest other beat of the
  // video (title, passing or unchecked call, closing) plus 1.5 s.
  const isBad = b => b.kind === 'call' && ['fail', 'error'].includes(b.state);
  const longest = Math.max(0, ...out.filter(b => !isBad(b)).map(b => b.ms));
  for (const b of out) if (isBad(b)) b.ms = Math.max(b.ms, longest + 1500);
  return out;
}

/** The index of the call a still shows: the first failing one, else the last. */
export function focusIndex(t) {
  const i = t.calls.findIndex(c => ['fail', 'error'].includes(callState(c)));
  return i >= 0 ? i : t.calls.length - 1;
}

function mmd(s) {
  // Mermaid reads ; as a statement end and # as an entity start.
  return String(s).replace(/[\r\n]+/g, ' ').replace(/;/g, ',').replace(/#/g, 'no.').replace(/[<>]/g, c => (c === '<' ? '‹' : '›'));
}

/** A Mermaid sequenceDiagram for a PR or ticket comment. */
export function mermaid(t) {
  const actors = [...new Set(t.calls.map(actorOf))];
  const apis = [...new Set(t.calls.map(apiOf))];
  const aid = a => `A${actors.indexOf(a) + 1}`;
  const pid = a => `S${apis.indexOf(a) + 1}`;
  const s = summary(t);
  const lines = ['sequenceDiagram', `  %% ${mmd(t.test.title)} (${mmd(t.test.file)}): ${s.failed ? 'FAILED' : 'passed'}, ${s.failedChecks} of ${s.checks} checks failed`, '  autonumber'];
  for (const a of actors) lines.push(`  participant ${aid(a)} as ${mmd(a)}`);
  for (const a of apis) lines.push(`  participant ${pid(a)} as ${mmd(a)}`);
  for (const c of t.calls) {
    const a = aid(actorOf(c));
    const p = pid(apiOf(c));
    for (const l of c.links || []) {
      const from = t.calls.find(x => x.id === l.from);
      lines.push(`  Note over ${a}: carries ${mmd(l.display)} from call ${from ? t.calls.indexOf(from) + 1 : '?'} (${l.kind})`);
    }
    lines.push(`  ${a}->>${p}: ${mmd(`${c.request.method} ${short(c.request.path, 70)}`)}`);
    const st = callState(c);
    const mark = st === 'pass' ? '✓' : st === 'fail' || st === 'error' ? '✗' : '·';
    lines.push(`  ${p}-->>${a}: ${mmd(`${c.response ? c.response.status : 'ERR'} ${mark}`)}`);
    for (const k of (c.checks || []).filter(x => !x.pass)) lines.push(`  Note over ${a},${p}: ✗ ${mmd(short(checkText(k), 120))}`);
  }
  return `${lines.join('\n')}\n`;
}
