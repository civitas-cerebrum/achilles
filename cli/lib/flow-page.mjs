// flow-page.mjs — the self-contained flow.html of achilles-flow: Flow, Sequence and Access matrix views,
// the payload lens (the relevance rule of flow-model.mjs), carried values drawn dashed and labelled,
// and a video mode (#video) that the recorder steps through beat by beat. No network: no fonts,
// scripts or styles are fetched.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MODEL = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'flow-model.mjs'), 'utf8')
  .replace(/^export /gm, '');

const CSS = `
:root{color-scheme:light dark;
--bg:light-dark(#f6f7f6,#0a0a0b);--panel:light-dark(#ffffff,#141417);--deep:light-dark(#eceeec,#050505);
--ink:light-dark(#111214,#f5f5f7);--mut:light-dark(#5d616b,#8a8a96);--line:light-dark(#d9ddd9,#26262c);
--ok:light-dark(#047857,#34d399);--okbg:light-dark(#e3f6ee,#0d2a20);--bad:light-dark(#c81e3a,#fb7185);--badbg:light-dark(#fde8ec,#2d0f16);
--none:light-dark(#6b7280,#9ca3af);
--carry:light-dark(#7e22ce,#c084fc);--carrybg:light-dark(#f3e8ff,#24142f);--acc:#10b981;
--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-x:clip}
.band{padding:clamp(20px,3vw,40px) max(4vw,16px)}
.wrap{max-width:1240px;margin:0 auto}
h1{font-size:clamp(24px,3.4vw,38px);line-height:1.1;margin:0 0 8px;letter-spacing:-.01em}
h3{font-size:16px;margin:0}
code,.m{font-family:var(--mono);font-size:.88em}
code{overflow-wrap:anywhere}
.ticket{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;margin:10px 0 14px;font-size:14px;color:var(--mut)}
.pill{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:99px;font-weight:600;font-size:13px}
.pill.bad{background:var(--badbg);color:var(--bad)}.pill.ok{background:var(--okbg);color:var(--ok)}
.tabs{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:12px}
button{font:inherit;font-size:15px;color:var(--ink);background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:8px 14px;min-height:40px;cursor:pointer}
button[aria-pressed=true]{border-color:var(--acc);box-shadow:inset 0 0 0 1px var(--acc)}
button:focus-visible,.node:focus-visible{outline:2px solid var(--acc);outline-offset:2px}
.play{margin-left:auto;background:var(--acc);color:#04140d;border-color:var(--acc);font-weight:600}
.stage{display:grid;grid-template-columns:minmax(0,5fr) minmax(0,7fr);gap:16px}
@media(max-width:860px){.stage{grid-template-columns:minmax(0,1fr)}}
.spine{display:flex;flex-direction:column;gap:8px}
.node{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:2px 10px;align-items:center;background:var(--panel);border:1px solid var(--line);border-left:4px solid var(--none);border-radius:10px;padding:8px 12px;cursor:pointer;text-align:left;width:100%}
.node.pass{border-left-color:var(--ok)}.node.fail,.node.error{border-left-color:var(--bad)}
/* The selected card's ring takes the call's verdict colour: green passed, red failed or errored, grey unchecked. */
.node{--ring:var(--none)}.node.pass{--ring:var(--ok)}.node.fail,.node.error{--ring:var(--bad)}
.node[aria-current=true]{border-color:var(--ring);box-shadow:0 0 0 1px var(--ring)}
.node:focus-visible{outline-color:var(--ring)}
.verb{font:600 12px var(--mono);padding:2px 6px;border-radius:5px;background:var(--deep);color:var(--mut)}
.path{font:13px var(--mono);overflow-wrap:anywhere}
.st{font:600 13px var(--mono)}
.st.pass{color:var(--ok)}.st.fail,.st.error{color:var(--bad)}.st.none{color:var(--none)}
.sub{grid-column:2/4;font-size:13px;color:var(--mut);display:flex;gap:10px;flex-wrap:wrap}
.who{font-weight:600}
.link{display:flex;align-items:center;gap:8px;margin:-4px 0 -4px 18px;padding:2px 0 2px 12px;border-left:2px dashed var(--carry);font:12px var(--mono);color:var(--carry)}
.link .inf{font:600 10px system-ui,sans-serif;text-transform:uppercase;letter-spacing:.06em;border:1px dashed var(--carry);border-radius:4px;padding:0 4px}
.lens{background:var(--panel);border:1px solid var(--line);border-radius:12px;padding:14px;display:flex;flex-direction:column;gap:10px}
.lens h3{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.cols{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px}
@media(max-width:560px){.cols{grid-template-columns:minmax(0,1fr)}}
.lab{font-size:13px;color:var(--mut);margin-bottom:4px}
.json{background:var(--deep);border-radius:8px;padding:10px 12px;font:13px/1.55 var(--mono);margin:0;white-space:pre-wrap;overflow-wrap:anywhere;max-height:340px;overflow:auto}
.json .k{color:var(--mut)}.json .more,.more{color:var(--mut);font-style:italic}
.hl-pass{background:var(--okbg);color:var(--ok);border-radius:3px;padding:0 3px}
.hl-fail{background:var(--badbg);color:var(--bad);border-radius:3px;padding:0 3px;font-weight:600}
.hl-carry{background:var(--carrybg);color:var(--carry);border-radius:3px;padding:0 3px}
.checks{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}
.checks li{display:grid;grid-template-columns:22px minmax(0,1fr);gap:8px;font-size:14px;padding:6px 10px;border-radius:8px;background:var(--deep)}
.checks .x{color:var(--bad);font-weight:700}.checks .v{color:var(--ok);font-weight:700}.checks .c{color:var(--carry);font-weight:700}
.diff{font:13px var(--mono);display:grid;grid-template-columns:auto minmax(0,1fr);gap:2px 10px;margin-top:4px}
details summary{cursor:pointer;color:var(--mut);font-size:13px}
.caption{display:none}
svg text{font-family:system-ui,sans-serif}
.matrix table{border-collapse:collapse;width:100%;font-size:14px}
.matrix th,.matrix td{border-bottom:1px solid var(--line);padding:8px;text-align:left;vertical-align:top}
.matrix td.c{font:13px var(--mono)}
.cell{display:inline-block;padding:3px 8px;border-radius:6px}
.cell.pass{background:var(--okbg);color:var(--ok)}.cell.fail,.cell.error{background:var(--badbg);color:var(--bad)}.cell.none{background:var(--deep);color:var(--none)}
.note{font-size:13px;color:var(--mut)}
#card{display:none}
body.video{overflow:hidden;height:720px}
body.video .band{padding:18px 36px}
body.video .tabs,body.video .note.foot{display:none}
body.video h1{font-size:26px;margin:0 0 2px}
body.video .ticket{margin:4px 0 10px}
body.video .json{max-height:230px}
body.video .caption{display:block;position:fixed;left:36px;right:36px;bottom:20px;z-index:9;min-height:48px;padding:12px 16px;border-radius:10px;background:#000;color:#fff;font-size:19px;line-height:1.35;box-shadow:0 6px 24px #0008;border:1px solid #333}
body.video .caption:empty{display:none}
body.carded #card{display:flex;position:fixed;inset:0;z-index:20;background:#0a0a0b;color:#f5f5f7;flex-direction:column;justify-content:center;padding:0 90px}
#card .k{font-size:20px;color:#8a8a96;margin:0 0 12px}
#card h2{font-size:42px;line-height:1.15;margin:0 0 16px}
#card p{font-size:21px;color:#c9c9d3;margin:0 0 10px}
#card .v{font-weight:700}#card .v.bad{color:#fb7185}#card .v.ok{color:#34d399}#card .v.none{color:#d1d5db}
#card .ea{display:grid;grid-template-columns:auto minmax(0,1fr);gap:10px 18px;margin-top:10px;font-size:21px}
#card .ea b{color:#8a8a96;font-weight:600;text-transform:uppercase;font-size:15px;letter-spacing:.08em;padding-top:5px}
`;

const APP = `
const T = JSON.parse(document.getElementById('transcript').textContent);
const $ = id => document.getElementById(id);
const S = summary(T);
let cur = focusIndex(T), view = 'flow';
const callNo = id => { const i = T.calls.findIndex(c => c.id === id); return i < 0 ? '?' : i + 1; };
const stateWord = s => ({ pass: '✓', fail: '✗', error: '✗', none: '·' }[s]);

function lens(c) {
  const mk = marks(c, T), st = callState(c);
  const checks = (c.checks || []).map(k => '<li><span class="' + (k.pass ? 'v' : 'x') + '">' + (k.pass ? '✓' : '✗') + '</span><div>' + (k.kind === 'status' ? 'status' : k.kind === 'header' ? 'header <code>' + esc(k.path) + '</code>' : '<code>' + esc(k.path) + '</code>') + ' ' + (k.pass ? (k.kind === 'header' && k.expected === null ? 'is present' : 'is ' + esc(fmt(/\\*/.test(k.path) ? k.expected : k.actual)) + (/\\*/.test(k.path) ? ' for every element' : '')) : '<div class="diff"><span>expected</span><span>' + esc(fmt(k.expected)) + '</span><span>actual</span><span class="hl-fail">' + esc(fmt(k.actual)) + '</span>' + (k.failAt ? '<span>at</span><span><code>' + esc(k.failAt) + '</code></span>' : '') + '</div>') + '</div></li>').join('');
  const links = (c.links || []).map(l => '<li><span class="c">⋯</span><div><code>' + esc(l.toPath) + '</code> carries <b>' + esc(l.display) + '</b> from call ' + callNo(l.from) + ' (<code>' + esc(l.fromPath) + '</code>) · ' + esc(l.kind) + '</div></li>').join('');
  const empty = !checks && !links ? '<li><span>·</span><div class="note">No checks on this call: its verdict is not known.</div></li>' : '';
  const segs = c.request.path.split('/');
  const path = segs.map((s, i) => mk.req['path.' + (i - 1)] ? '<span class="hl-carry">' + esc(s) + '</span>' : esc(s)).join('/');
  const full = c.response ? '<details><summary>Full response (redacted)</summary><pre class="json">' + esc(JSON.stringify({ status: c.response.status, headers: c.response.headers, body: c.response.body }, null, 2)) + '</pre></details>' : '';
  return '<div class="lens"><h3><span class="verb">' + esc(c.request.method) + '</span><span class="path">' + path + '</span><span class="st ' + st + '">' + esc(c.response ? c.response.status : 'ERR') + '</span><span class="note">' + esc(actorOf(c)) + ' · ' + Math.round(c.durationMs) + ' ms</span></h3>'
    + '<ul class="checks">' + checks + links + empty + '</ul>'
    + '<div class="cols"><div><div class="lab">Request</div><pre class="json">' + requestView(c, mk.req) + '</pre></div><div><div class="lab">Response, relevant fields</div><pre class="json">' + responseView(c, mk.res) + '</pre></div></div>' + full + '</div>';
}

function flow() {
  const items = T.calls.map((c, i) => {
    const st = callState(c), n = (c.checks || []).length, p = (c.checks || []).filter(k => k.pass).length;
    const link = (c.links || []).map(l => '<div class="link">⋯ ' + esc(l.display) + ' from call ' + callNo(l.from) + ' <span class="inf">' + esc(l.kind) + '</span></div>').join('');
    return link + '<button class="node ' + st + '" data-i="' + i + '" aria-current="' + (i === cur) + '"><span class="verb">' + esc(c.request.method) + '</span><span class="path">' + esc(c.request.path) + '</span><span class="st ' + st + '">' + esc(c.response ? c.response.status : 'ERR') + '</span><span class="sub"><span class="who">' + esc(actorOf(c)) + '</span><span>' + stateWord(st) + ' ' + (n ? p + '/' + n + ' checks' : 'no checks') + '</span><span>' + Math.round(c.durationMs) + ' ms</span></span></button>';
  }).join('');
  return '<div class="stage"><div class="spine">' + items + '</div><div>' + (T.calls.length ? lens(T.calls[cur]) : '<p class="note">No calls.</p>') + '</div></div>';
}

function seq() { return '<div class="lens"><svg id="sq" width="100%" role="img" aria-label="Sequence diagram of the calls"></svg></div>'; }
function drawSeq() {
  const svg = $('sq'); if (!svg) return;
  const actors = [...new Set(T.calls.map(actorOf))], apis = [...new Set(T.calls.map(apiOf))];
  const lanes = [...actors.map(a => ['a', a]), ...apis.map(a => ['s', a])];
  const W = svg.clientWidth || 900, x = k => W * (lanes.findIndex(l => l[0] + l[1] === k) + .5) / lanes.length, row = 58, top = 50, H = top + T.calls.length * row + 20;
  svg.setAttribute('height', H);
  let s = lanes.map(([t, l]) => '<line x1="' + x(t + l) + '" y1="34" x2="' + x(t + l) + '" y2="' + H + '" stroke="var(--line)" stroke-dasharray="' + (t === 's' ? '' : '4 4') + '"/><text x="' + x(t + l) + '" y="22" text-anchor="middle" font-size="13" font-weight="600" fill="var(--ink)">' + esc(short(l, 28)) + '</text>').join('');
  T.calls.forEach((c, i) => {
    const y = top + i * row, a = x('a' + actorOf(c)), b = x('s' + apiOf(c)), st = callState(c), col = st === 'pass' ? 'var(--ok)' : st === 'none' ? 'var(--none)' : 'var(--bad)', fs = W < 520 ? 10 : 12, dir = b > a ? 1 : -1;
    const bad = (c.checks || []).find(k => !k.pass);
    s += '<line x1="' + a + '" y1="' + y + '" x2="' + (b - 6 * dir) + '" y2="' + y + '" stroke="var(--mut)" marker-end="url(#ar)"/><text x="' + (a + b) / 2 + '" y="' + (y - 6) + '" text-anchor="middle" font-size="' + fs + '" fill="var(--ink)">' + esc(c.request.method + ' ' + short(c.request.path, 46)) + '</text>';
    s += '<line x1="' + b + '" y1="' + (y + 22) + '" x2="' + (a + 6 * dir) + '" y2="' + (y + 22) + '" stroke="' + col + '" stroke-width="2" marker-end="url(#ar)"/><text x="' + (a + b) / 2 + '" y="' + (y + 18) + '" text-anchor="middle" font-size="' + fs + '" font-weight="600" fill="' + col + '">' + esc((c.response ? c.response.status : 'ERR') + ' ' + stateWord(st) + (bad ? ' ' + short(bad.failAt || bad.path, 30) : '')) + '</text>';
  });
  svg.innerHTML = '<defs><marker id="ar" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L10 5L0 10z" fill="var(--mut)"/></marker></defs>' + s;
}

function mat() {
  const eps = [...new Set(T.calls.map(c => c.request.method + ' ' + c.request.path))], acts = [...new Set(T.calls.map(actorOf))];
  let gaps = 0;
  const cell = (a, e) => {
    const cs = T.calls.filter(c => actorOf(c) === a && c.request.method + ' ' + c.request.path === e);
    if (!cs.length) { gaps++; return '<span class="note">not tested</span>'; }
    const c = cs[cs.length - 1], st = callState(c), bad = (c.checks || []).find(k => !k.pass);
    return '<span class="cell ' + st + '">' + esc(c.response ? c.response.status : 'ERR') + ' ' + (st === 'pass' ? '✓ as expected' : st === 'none' ? '· not checked' : '✗ ' + esc(bad ? short(fmt(bad.actual), 30) : 'request failed')) + '</span>';
  };
  const rows = eps.map(e => '<tr><td class="c">' + esc(e) + '</td>' + acts.map(a => '<td>' + cell(a, e) + '</td>').join('') + '</tr>').join('');
  return '<div class="lens matrix"><p class="note" style="margin:0">Each actor against each endpoint; the last call of a pair decides its cell. ' + (gaps ? gaps + ' pair' + (gaps > 1 ? 's were' : ' was') + ' not tested.' : 'Every pair was tested.') + '</p><div style="overflow-x:auto"><table><thead><tr><th>Endpoint</th>' + acts.map(a => '<th>' + esc(a) + '</th>').join('') + '</tr></thead><tbody>' + rows + '</tbody></table></div></div>';
}

function show() {
  $('view').innerHTML = view === 'flow' ? flow() : view === 'seq' ? seq() : mat();
  for (const [id, v] of [['v-flow', 'flow'], ['v-seq', 'seq'], ['v-mat', 'mat']]) $(id).setAttribute('aria-pressed', view === v);
  if (view === 'seq') drawSeq();
}
window.addEventListener('resize', () => { if (view === 'seq') drawSeq(); });
$('view').addEventListener('click', e => { const b = e.target.closest('.node'); if (b) { cur = +b.dataset.i; show(); } });
$('v-flow').onclick = () => { view = 'flow'; show(); };
$('v-seq').onclick = () => { view = 'seq'; show(); };
$('v-mat').onclick = () => { view = 'mat'; show(); };

const B = beats(T);
function card(b) {
  if (b.kind === 'title') { const tc = titleCard(T); return '<p class="k">' + esc(tc.kicker) + '</p><h2>' + esc(tc.title) + '</h2><p>' + esc(tc.sub) + '</p>'; }
  const cl = closing(T);
  return '<p class="k">Verdict</p><h2 class="v ' + (cl.outcome === 'failed' ? 'bad' : cl.outcome === 'passed' ? 'ok' : 'none') + '">' + esc(cl.verdict) + '</h2><div class="ea"><b>Expected</b><span>' + esc(cl.expected) + '</span><b>Actual</b><span>' + esc(cl.actual) + '</span></div>';
}
/** Video mode: show beat n (0 = the title card). */
function beat(n) {
  const b = B[n];
  document.body.classList.toggle('carded', b.kind !== 'call');
  if (b.kind === 'call') { view = 'flow'; cur = b.index; show(); $('cap').textContent = b.caption; }
  else { $('card').innerHTML = card(b); $('cap').textContent = ''; }
}
window.__flow = { beats: B, beat, focus: () => { view = 'flow'; cur = focusIndex(T); document.body.classList.remove('carded'); $('cap').textContent = ''; show(); } };
$('play').onclick = () => {
  let n = 0, timer = null;
  document.body.classList.add('video');
  const step = () => { beat(n); timer = setTimeout(() => { n++; if (n < B.length) step(); else { document.body.classList.remove('video', 'carded'); $('cap').textContent = ''; show(); } }, B[n].ms); };
  step();
};
$('badge').textContent = closing(T).verdict.split(';')[0];
$('badge').className = 'pill ' + ({ failed: 'bad', passed: 'ok' }[closing(T).outcome] || '');
// #video: the page opens on the title card, so the very first frame of a recording is the title card.
show();
if (location.hash === '#video') { document.body.classList.add('video'); beat(0); }
`;

/** The whole page for one (already masked) transcript. */
export function pageHtml(t) {
  const data = JSON.stringify(t).replace(/</g, '\\u003c');
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>API flow: ${esc(t.test.title)}</title>
<style>${CSS}</style>
</head>
<body>
<div id="card" role="dialog" aria-live="polite"></div>
<header class="band">
<div class="wrap">
<h1>${esc(t.test.title)}</h1>
<div class="ticket"><span class="pill" id="badge"></span><span class="m">${esc(t.test.file)}${t.test.line ? `:${t.test.line}` : ''}</span>${t.test.project ? `<span>project ${esc(t.test.project)}</span>` : ''}<span>test ${esc(t.test.status)}${t.test.retry ? `, retry ${t.test.retry}` : ''}</span></div>
<div class="tabs" role="toolbar" aria-label="View">
<button id="v-flow" aria-pressed="true">Flow</button>
<button id="v-seq" aria-pressed="false">Sequence</button>
<button id="v-mat" aria-pressed="false">Access matrix</button>
<button id="play" class="play">▶ Play as video</button>
</div>
<div id="view"></div>
<div id="cap" class="caption" aria-live="polite"></div>
<p class="note foot">Each call is coloured by its checks, not its HTTP status. Carried values (dashed, purple) are inferred: a distinctive value from one earlier response found in a later request. Values are redacted (${t.redaction.count} masked by ${esc(t.generator.name)} ${esc(t.generator.version)}; env secrets masked again by achilles-flow).</p>
</div>
</header>
<script type="application/json" id="transcript">${data}</script>
<script>
${MODEL}
${APP}
</script>
</body>
</html>
`;
}
