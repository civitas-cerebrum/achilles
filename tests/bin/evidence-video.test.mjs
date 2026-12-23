import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { checkStoryboard, ffmpegBinary, isPhoneSize, matcher, pick, substituter, videoPolicy, videoProblems } from '../../cli/evidence-video.mjs';

const CLI = new URL('../../cli/evidence-video.mjs', import.meta.url).pathname;
const base = { name: 'demo', title: 'Demo', baseURL: 'http://127.0.0.1:1', steps: [{ caption: 'Open the page', goto: '/' }], closing: { expected: 'e', actual: 'a' } };

test('a valid storyboard passes; two actions in one step, a secret in a caption and dangling references are refused', () => {
  assert.deepEqual(checkStoryboard(base), []);
  const errs = checkStoryboard({
    ...base,
    steps: [{ caption: 'Two at once', goto: '/', click: { text: 'x' } }, { caption: 'Log in as ${env:USER_EMAIL}', fill: { target: { label: 'Email' }, value: '${env:USER_EMAIL}' } }, { caption: 'Wait', waitFor: { capture: 'nope' } }],
    evidence: { blocks: [{ heading: 'h', capture: 'missing' }, { heading: 'h2', download: 'none.docx' }, { heading: 'h3', text: 't', capture: 'missing' }] },
  }).join('\n');
  assert.match(errs, /more than one action \(goto, click\)/);
  assert.match(errs, /caption uses \$\{env:…\}/);
  assert.match(errs, /waits for capture "nope"/);
  assert.match(errs, /names capture "missing"/);
  assert.match(errs, /names download "none.docx"/);
  assert.match(errs, /exactly one of text, download, capture/);
  assert.match(checkStoryboard({ ...base, steps: [{ goto: '/' }] }).join('\n'), /caption/);
  assert.match(checkStoryboard({ ...base, auth: { steps: [{ caption: 'Log in', goto: '/login' }] } }).join('\n'), /off camera/);
})

test('${env:…} values are substituted and masked; ${run} is replaced; pick walks a dotted path', () => {
  const { sub, mask } = substituter({ PASS: 's3cret-value' }, 'r1')
  assert.equal(sub('pw=${env:PASS} run=${run}'), 'pw=s3cret-value run=r1')
  assert.equal(mask('the s3cret-value leaked'), 'the [REDACTED] leaked')
  assert.throws(() => sub('${env:NOT_SET_ANYWHERE}'), /is not set/)
  assert.equal(pick({ response: { meta: { m: 'x' } }, list: [{ a: 1 }] }, 'response.meta.m'), 'x')
  assert.equal(pick({ list: [{ a: 1 }] }, 'list.0.a'), 1)
})

test('a page-repository pattern { regex, flags } becomes a RegExp; plain values pass through', () => {
  const m = matcher({ regex: 'Search for location|Zoek', flags: 'i' });
  assert.ok(m instanceof RegExp);
  assert.ok(m.test('zoek een adres'));
  assert.equal(matcher('Save'), 'Save');
  assert.equal(matcher(undefined), undefined);
});

test('run through a symlink (as npx runs node_modules/.bin), the command still runs', () => {
  const d = mkdtempSync(join(tmpdir(), 'ev-link-'));
  const link = join(d, 'achilles-video');
  symlinkSync(CLI, link);
  const r = spawnSync(process.execPath, [link, '--help'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout + r.stderr, /storyboard/);
});

test('--check validates without a browser; --help exits 0', () => {
  const d = mkdtempSync(join(tmpdir(), 'ev-'))
  const flow = [{ caption: 'Open the page', goto: '/' }, { caption: 'Pay', click: { text: 'Pay' } }, { caption: 'It says Paid', expect: { text: 'Paid' } }]
  writeFileSync(join(d, 'ok.json'), JSON.stringify({ ...base, steps: flow }))
  writeFileSync(join(d, 'bad.json'), JSON.stringify({ ...base, steps: [{ caption: 'x', goto: '/', click: { text: 'y' } }] }))
  assert.equal(spawnSync(process.execPath, [CLI, join(d, 'ok.json'), '--check'], { encoding: 'utf8' }).status, 0)
  // valid, but it ends on its trigger with no outcome after it: not evidence (exit 1)
  writeFileSync(join(d, 'end.json'), JSON.stringify({ ...base, steps: [{ caption: 'Open checkout', goto: '/checkout' }, { caption: 'Pay', click: { text: 'Pay' } }] }))
  const end = spawnSync(process.execPath, [CLI, join(d, 'end.json'), '--check'], { encoding: 'utf8' })
  assert.equal(end.status, 1)
  // --steps: held to the reproduction's steps; the result page opened by its address skips its actions
  writeFileSync(join(d, 'record.json'), JSON.stringify({ steps: ['Open checkout', 'Pay with PayPal, then cancel', 'See the order page'] }))
  writeFileSync(join(d, 'deep.json'), JSON.stringify({ ...base, steps: [{ caption: 'Open the order page', goto: '/orders/1' }, { caption: 'It says Paid', expect: { text: 'Paid' } }] }))
  const deep = spawnSync(process.execPath, [CLI, join(d, 'deep.json'), '--check', '--steps', join(d, 'record.json')], { encoding: 'utf8' })
  assert.equal(deep.status, 1, deep.stderr)
  assert.match(deep.stderr, /shows no step for these steps of the reproduction, in order: "Open checkout", "Pay with PayPal, then cancel" \(an action\)/)
  assert.equal(spawnSync(process.execPath, [CLI, join(d, 'deep.json'), '--check'], { encoding: 'utf8' }).status, 0, 'without the steps, opening a page and looking is a static flow')
  writeFileSync(join(d, 'flow.json'), JSON.stringify({ ...base, steps: [{ caption: 'Open checkout', goto: '/checkout' }, { caption: 'Pay with PayPal, then cancel', click: { text: 'PayPal' } }, { caption: 'The order page says Paid', expect: { text: 'Paid' } }] }))
  assert.equal(spawnSync(process.execPath, [CLI, join(d, 'flow.json'), '--check', '--steps', join(d, 'record.json')], { encoding: 'utf8' }).status, 0)
  assert.match(end.stderr, /valid storyboard, 2 steps, but not evidence:\n  - the video does not show the full flow: it ends on the step that triggers the outcome \("Step 2: Pay"\)/)
  const bad = spawnSync(process.execPath, [CLI, join(d, 'bad.json'), '--check'], { encoding: 'utf8' })
  assert.equal(bad.status, 2)
  assert.match(bad.stderr, /more than one action/)
  assert.equal(spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' }).status, 0)
})

test('evidence videos are on unless ACHILLES_EVIDENCE_VIDEO says off; --policy prints the setting', () => {
  assert.deepEqual(videoPolicy({}), { required: true, setting: 'on' })
  assert.equal(videoPolicy({ ACHILLES_EVIDENCE_VIDEO: 'on' }).required, true)
  assert.equal(videoPolicy({ ACHILLES_EVIDENCE_VIDEO: 'yes-please' }).required, true)
  for (const v of ['off', 'OFF', '0', 'false', 'no']) assert.deepEqual(videoPolicy({ ACHILLES_EVIDENCE_VIDEO: v }), { required: false, setting: 'off', reason: 'opted out: ACHILLES_EVIDENCE_VIDEO=off' })
  const on = spawnSync(process.execPath, [CLI, '--policy'], { encoding: 'utf8', env: { ...process.env, ACHILLES_EVIDENCE_VIDEO: '' } })
  assert.equal(on.status, 0)
  assert.equal(on.stdout.trim(), 'on')
  const off = spawnSync(process.execPath, [CLI, '--policy'], { encoding: 'utf8', env: { ...process.env, ACHILLES_EVIDENCE_VIDEO: 'off' } })
  assert.match(off.stdout, /^off \(opted out: ACHILLES_EVIDENCE_VIDEO=off\)/)
})

test('an evidence MP4 is H.264, decodes and is at least HD unless phone-size; a storyboard viewport below HD is refused', () => {
  assert.deepEqual(videoProblems({ decoded: true, codec: 'h264', width: 1920, height: 1080 }), [])
  assert.deepEqual(videoProblems({ decoded: true, codec: 'h264', width: 1280, height: 720 }), [])
  assert.match(videoProblems({ decoded: true, codec: 'vp8', width: 1920, height: 1080 }).join(), /not h264/)
  assert.match(videoProblems({ decoded: true, codec: 'h264', width: 1024, height: 576 }).join(), /below 1280x720/)
  assert.deepEqual(videoProblems({ decoded: true, codec: 'h264', width: 390, height: 844 }, { phone: true }), [])
  assert.match(videoProblems({ decoded: false, reason: 'moov atom not found' }).join(), /does not decode \(moov atom not found\)/)
  // captions only as a subtitle track are not on the picture: --verify refuses the file
  assert.match(videoProblems({ decoded: true, codec: 'h264', width: 390, height: 844, subtitles: 1 }, { phone: true }).join(), /carries a subtitle track \(1 stream\).*render the captions into the picture with npx --no-install achilles-caption/)
  assert.equal(isPhoneSize({ width: 390, height: 844 }), true)
  assert.equal(isPhoneSize({ width: 1024, height: 768 }), false)
  assert.equal(isPhoneSize({ width: 320, height: 568 }), false)
  assert.match(videoProblems({ decoded: true, codec: 'h264', width: 100, height: 100 }, { phone: true }).join(), /portrait and at least 360 px wide/)
  assert.deepEqual(checkStoryboard({ ...base, viewport: { width: 390, height: 844 } }), [])
  assert.deepEqual(checkStoryboard({ ...base, viewport: { width: 1280, height: 720 } }), [])
  assert.match(checkStoryboard({ ...base, viewport: { width: 1024, height: 768 } }).join(), /below HD/)
  assert.deepEqual(checkStoryboard({ ...base, kind: 'verification' }), [])
  assert.match(checkStoryboard({ ...base, kind: 'demo' }).join(), /kind/)
})

test('--verify passes a Full HD H.264 MP4 and refuses one below HD, a .webm and a missing file', { skip: !ffmpegBinary() && 'no ffmpeg' }, () => {
  const d = mkdtempSync(join(tmpdir(), 'ev-verify-'))
  const make = (name, size, codec = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p']) => {
    const r = spawnSync(ffmpegBinary(), ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `testsrc=size=${size}:rate=10:duration=1`, ...codec, join(d, name)], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    return join(d, name)
  }
  const verify = (...args) => spawnSync(process.execPath, [CLI, '--verify', ...args], { encoding: 'utf8' })
  const hd = verify(make('hd.mp4', '1920x1080'))
  assert.equal(hd.status, 0, hd.stdout + hd.stderr)
  assert.equal(JSON.parse(hd.stdout).codec, 'h264')
  assert.equal(JSON.parse(hd.stdout).width, 1920)
  const small = verify(make('small.mp4', '640x360'))
  assert.equal(small.status, 1)
  assert.match(small.stdout, /below 1280x720/)
  assert.equal(verify(make('phone.mp4', '390x844'), '--phone').status, 0)
  assert.match(verify(make('clip.webm', '1920x1080', ['-c:v', 'libvpx'])).stdout, /is not an \.mp4/)
  assert.match(verify(join(d, 'nope.mp4')).stdout, /does not exist/)
})

// A live recording against a small local app: a form that posts and shows the backend's error, and a download.
const APP = `<!doctype html><html><body><h1>Templates</h1>
<label>Template name <input id="name"></label> <button id="save">Create template</button>
<p id="msg"></p><a id="dl" href="/file.txt" download="file.txt">Download</a>
<script>document.getElementById('save').onclick=async()=>{const r=await fetch('/api/save',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:document.getElementById('name').value,drawn:getComputedStyle(document.getElementById('name')).webkitTextSecurity,token:sessionStorage.getItem('t')})});const j=await r.json();document.getElementById('msg').textContent=j.meta.status_message}</script></body></html>`

function serve() {
  return new Promise(res => {
    const s = createServer((req, rsp) => {
      if (req.url === '/api/save') {
        let b = ''
        req.on('data', c => (b += c))
        req.on('end', () => { rsp.writeHead(400, { 'content-type': 'application/json' }); rsp.end(JSON.stringify({ meta: { status_message: 'A variable with this name already exists.' }, echo: JSON.parse(b) })) })
        return
      }
      if (req.url === '/file.txt') { rsp.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="file.txt"' }); rsp.end('Article 2\nThe contract runs for a fixed period.\nArticle 3\nOther text.'); return }
      rsp.writeHead(200, { 'content-type': 'text/html' }); rsp.end(APP)
    })
    s.listen(0, '127.0.0.1', () => res(s))
  })
}

const hasChromium = (() => {
  try { return spawnSync(process.execPath, ['-e', "require('@playwright/test').chromium.executablePath()&&process.exit(require('fs').existsSync(require('@playwright/test').chromium.executablePath())?0:1)"], { encoding: 'utf8' }).status === 0 } catch { return false }
})()

test('a storyboard plays into a captioned webm and mp4, with captures, downloads, expectations and no secret in the manifest', { skip: !hasChromium && 'no Playwright Chromium installed', timeout: 120000 }, async () => {
  const server = await serve()
  const d = mkdtempSync(join(tmpdir(), 'ev-live-'))
  const board = {
    name: 'NAME-CLASH-demo', title: 'Demo: the save fails on a duplicate name', baseURL: `http://127.0.0.1:${server.address().port}`,
    // every wait short, the reading time per word and the settling too: at their defaults this storyboard waits 86 s
    pace: { actionMs: 50, captionMs: 200, wordMs: 20, settleMs: 100, evidenceMs: 400, closingMs: 300 },
    auth: { steps: [{ goto: '/' }, { click: { text: 'Remind me later' }, optional: true, timeoutMs: 300 }] },
    capture: [{ id: 'save', url: '/api/save', method: 'POST' }],
    steps: [
      { caption: 'Open the templates page', goto: '/' },
      { caption: 'Type a template name', fill: { target: { label: 'Template name' }, value: 'demo-${run}-${env:EV_SECRET}' } },
      { caption: 'Bring the button into view', scroll: { css: 'button#save[data-run="${run}"], button#save' } },
      { caption: 'Click Create template', click: { role: 'button', name: 'Create template' } },
      { caption: 'Wait for the save to answer', waitFor: { capture: 'save' } },
      { caption: 'The error names the duplicate', expect: { text: 'already exists' } },
      { caption: 'A message that is not there', expect: { text: 'Template saved' }, timeoutMs: 1000 },
      { caption: 'No "Not found" text on the page', expect: { notText: 'Not found' } },
      { caption: 'The button reads Create template', expect: { target: { role: 'button', name: 'Create template' }, text: 'Create template' } },
      { caption: 'The button reads something it does not', expect: { target: { role: 'button', name: 'Create template' }, text: 'Delete everything' }, timeoutMs: 1000 },
      { caption: 'Click Download to save the file', download: { click: { text: 'Download' }, as: 'file.txt' } },
      { caption: 'An optional dialog that never appears', click: { text: 'Dismiss' }, optional: true, timeoutMs: 300 },
    ],
    evidence: { blocks: [
      { heading: 'Save response', capture: 'save', pick: 'response.meta.status_message', highlight: ['already exists'], bad: true },
      { heading: 'Request body', capture: 'save', pick: 'request' },
      { heading: 'Downloaded file, Article 2', download: 'file.txt', match: 'fixed period', highlight: ['fixed period'] },
    ] },
    closing: { expected: 'the template saves', actual: 'the save fails with a 400' },
  }
  writeFileSync(join(d, 'board.json'), JSON.stringify(board))
  // Asynchronous: the app under test runs in this process, so a blocking spawn would starve it.
  const r = await new Promise(res => {
    const child = spawn(process.execPath, [CLI, join(d, 'board.json')], { env: { ...process.env, EV_SECRET: 'hunter2-secret' } })
    let stdout = '', stderr = ''
    child.stdout.on('data', c => (stdout += c))
    child.stderr.on('data', c => (stderr += c))
    child.on('close', status => res({ status, stdout, stderr }))
  })
  server.close()
  assert.equal(r.status, 0, r.stderr + r.stdout)
  const manifest = JSON.parse(readFileSync(join(d, 'NAME-CLASH-demo.json'), 'utf8'))
  assert.equal(manifest.status, 'ok')
  assert.equal(manifest.steps.length, 12)
  assert.equal(manifest.steps[0].caption, 'Step 1: Open the templates page')
  assert.ok(manifest.steps.every((s, i) => i === 0 || s.atMs >= manifest.steps[i - 1].atMs))
  assert.ok(manifest.steps[11].skipped, 'the optional step is skipped, not failed')
  // a target with a text holds only when the target shows that text (step 10's button does not)
  assert.deepEqual(manifest.expectations.map(e => e.held), [true, false, true, true, false])
  assert.equal(manifest.captures[0].status, 400)
  assert.match(manifest.captures[0].request.name, /\[REDACTED\]/)
  // a field filled from the environment is drawn as dots on camera, and still sends its value
  assert.equal(manifest.captures[0].request.drawn, 'disc')
  assert.ok(!readFileSync(join(d, 'NAME-CLASH-demo.json'), 'utf8').includes('hunter2-secret'))
  assert.ok(existsSync(join(d, 'downloads', 'file.txt')))
  assert.ok(existsSync(manifest.video.webm.file) && manifest.video.webm.bytes > 0)
  // One expectation did not hold, so the closing card must not claim the scripted actual.
  assert.equal(manifest.closing.shown, false)
  assert.match(manifest.closing.actual, /^Not shown in this recording: the checks at steps 7, 10 did not hold/)
  // and its verdict is what the run showed: a reproduction whose check did not hold did not reproduce the defect
  assert.equal(manifest.closing.verdict, 'not-reproduced')
  // A second run with the same name refuses to overwrite.
  const again = spawnSync(process.execPath, [CLI, join(d, 'board.json')], { encoding: 'utf8' })
  assert.equal(again.status, 2)
  assert.match(again.stderr, /never overwritten/)
  // The MP4 is not optional: always written, H.264, Full HD by default.
  assert.ok(manifest.video.mp4?.file && existsSync(manifest.video.mp4.file), 'the MP4 is written')
  assert.equal(manifest.video.mp4.decoded, true)
  assert.equal(manifest.video.mp4.codec, 'h264')
  assert.deepEqual([manifest.video.mp4.width, manifest.video.mp4.height], [1920, 1080])
  assert.equal(manifest.video.mp4.problems, undefined)
})

test('a routes module sets up the recorded context: its notice is on the title card and in the manifest, and a finish() that throws fails the recording', { skip: !hasChromium && 'no Playwright Chromium installed', timeout: 120000 }, async () => {
  const server = await serve()
  const d = mkdtempSync(join(tmpdir(), 'ev-routes-'))
  // the stand-in answers /api/save itself; finish() throws when RS_FAIL is set (a guard that something reached the network)
  writeFileSync(join(d, 'routes.mjs'), `export default async function ({ context, storyboard, env }) {
  let answered = 0
  await context.route('**/api/save', route => { answered++; return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ meta: { status_message: 'Saved by the stand-in.' } }) }) })
  return { notice: 'The save is answered by a stand-in (' + storyboard.name + ').', finish: async () => { if (env.RS_FAIL) throw new Error('guard: a request reached the network'); if (answered !== 1) throw new Error('the stand-in answered ' + answered + ' times') } }
}
`)
  const board = {
    name: 'ROUTES-demo', title: 'Demo: a stand-in answers the save', baseURL: `http://127.0.0.1:${server.address().port}`, routes: './routes.mjs',
    pace: { actionMs: 50, captionMs: 200, wordMs: 20, settleMs: 100, evidenceMs: 300, closingMs: 300 },
    capture: [{ id: 'save', url: '/api/save', method: 'POST' }],
    steps: [
      { caption: 'Open the templates page', goto: '/' },
      { caption: 'Type a template name', fill: { target: { label: 'Template name' }, value: 'demo' } },
      { caption: 'Click Create template', click: { role: 'button', name: 'Create template' } },
      { caption: 'Wait for the save to answer', waitFor: { capture: 'save' } },
    ],
    closing: { expected: 'the template saves', actual: 'the stand-in answers' },
  }
  writeFileSync(join(d, 'board.json'), JSON.stringify(board))
  assert.deepEqual(checkStoryboard(board), [])
  const play = env => new Promise(res => {
    const child = spawn(process.execPath, [CLI, join(d, 'board.json'), '--force'], { env: { ...process.env, ...env } })
    let out = ''
    child.stdout.on('data', c => (out += c))
    child.stderr.on('data', c => (out += c))
    child.on('close', status => res({ status, out }))
  })
  const ok = await play({})
  assert.equal(ok.status, 0, ok.out)
  const manifest = JSON.parse(readFileSync(join(d, 'ROUTES-demo.json'), 'utf8'))
  assert.equal(manifest.status, 'ok')
  assert.deepEqual(manifest.routes, { module: './routes.mjs', notice: 'The save is answered by a stand-in (ROUTES-demo).', finish: 'ok' })
  assert.equal(manifest.captures[0].status, 200, 'the stand-in answered, not the server (which says 400)')
  const failed = await play({ RS_FAIL: '1' })
  server.close()
  assert.equal(failed.status, 1, failed.out)
  const m2 = JSON.parse(readFileSync(join(d, 'ROUTES-demo.json'), 'utf8'))
  assert.equal(m2.status, 'failed')
  assert.equal(m2.routes.finish, 'guard: a request reached the network')
})
