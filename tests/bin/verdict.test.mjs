import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { actualColour, EXPECTED_COLOUR, manifestVerdictProblem, storyboardVerdict, verdictFromTestInfo, verdictLine, VERDICTS } from '../../cli/lib/verdict.mjs';
import * as captionTrack from '../../cli/caption-track.mjs';
import { closingHtml } from '../../cli/evidence-video.mjs';

const GREEN = '86EFAC'; const RED = 'FCA5A5'; const GREY = 'D1D5DB';

test('the closing card\'s verdict line: passed green, failed red, skipped and blocked grey, a defect\'s reproduction; none when missing', () => {
  assert.deepEqual(VERDICTS.map((v) => [v, verdictLine(v).text, verdictLine(v).colour]), [
    ['passed', '✓ PASSED', GREEN],
    ['failed', '✗ FAILED', RED],
    ['skipped', '⊘ SKIPPED', GREY],
    ['blocked', '⊘ BLOCKED', GREY],
    ['reproduced', '✗ DEFECT REPRODUCED', RED],
    ['not-reproduced', '✓ NOT REPRODUCED', GREEN],
  ]);
  // no recorded outcome: no line at all, never a guess
  for (const v of [undefined, null, '', 'as expected', 'ok']) assert.equal(verdictLine(v), null, String(v));
  // the ACTUAL label follows the verdict (never red on a pass), grey without one; EXPECTED is always neutral
  assert.equal(actualColour('passed'), GREEN);
  assert.equal(actualColour('failed'), RED);
  assert.equal(actualColour('skipped'), GREY);
  assert.equal(actualColour(undefined), GREY);
  assert.equal(EXPECTED_COLOUR, GREY);
});

test('a Playwright test\'s verdict comes from testInfo.status against expectedStatus; a test.fail() sentinel reports its defect', () => {
  const v = (status, expectedStatus = 'passed') => verdictFromTestInfo({ status, expectedStatus });
  assert.equal(v('passed'), 'passed');
  assert.equal(v('failed'), 'failed');
  assert.equal(v('timedOut'), 'failed');
  assert.equal(v('skipped', 'skipped'), 'skipped');
  assert.equal(v('interrupted'), 'blocked');
  assert.equal(v('failed', 'failed'), 'reproduced', 'a sentinel failing as expected: the defect is still there');
  assert.equal(v('timedOut', 'failed'), 'reproduced');
  assert.equal(v('passed', 'failed'), 'not-reproduced', 'a sentinel that passes: the defect is gone');
  assert.equal(verdictFromTestInfo({}), undefined, 'no status, no verdict');
  assert.equal(verdictFromTestInfo(), undefined);
});

test('a storyboard\'s verdict comes from what the run showed, not from what the storyboard says', () => {
  assert.equal(storyboardVerdict('verification', {}), 'passed');
  assert.equal(storyboardVerdict('verification', { unmet: 1 }), 'failed');
  assert.equal(storyboardVerdict('verification', { stopped: true }), 'failed');
  assert.equal(storyboardVerdict('reproduction', {}), 'reproduced');
  assert.equal(storyboardVerdict('reproduction', { unmet: 2 }), 'not-reproduced');
  // a reproduction that stopped before it got there neither reproduced nor ruled the defect out
  assert.equal(storyboardVerdict('reproduction', { stopped: true }), 'blocked');
});

test('a manifest\'s closing card: a verdict passes, none or an unknown one is named', () => {
  assert.equal(manifestVerdictProblem({ closing: { expected: 'e', actual: 'a', verdict: 'passed' } }), null);
  assert.match(manifestVerdictProblem({ closing: { expected: 'e', actual: 'a' } }, 'video.json'), /^video\.json: the closing card shows no verdict \(closing\.verdict is missing\): a reader cannot tell whether the run passed or failed/);
  assert.match(manifestVerdictProblem({ closing: { verdict: 'ok' } }), /"ok" is not one of passed, failed/);
  assert.match(manifestVerdictProblem({}, 'm.json'), /m\.json has no closing card/);
});

test('the device card\'s ASS: the verdict drawn first as a shape and words, ACTUAL in its colour; no line without a verdict', () => {
  const size = { width: 1080, height: 2400 };
  const caps = (verdict) => ({ title: 't', steps: [{ caption: 'a', atMs: 0 }], closing: { expected: 'PayPal is offered.', actual: 'It is not listed.', ...(verdict ? { verdict } : {}) } });
  const closing = (verdict) => {
    const { cues } = captionTrack.layoutCues(caps(verdict), 10000);
    return captionTrack.toAss(cues, size, captionTrack.bandFor(cues, size)).split('\n').find((l) => l.includes(',Closing,'));
  };
  const ass = (hex) => `&H00${hex.slice(4, 6)}${hex.slice(2, 4)}${hex.slice(0, 2)}`;
  // failed: a red cross and FAILED, then EXPECTED grey, ACTUAL red
  assert.match(closing('failed'), new RegExp(`Closing,\\{\\\\fs\\d+\\\\c${ass(RED)}&\\\\p1[^}]*\\}m [\\d ml]+\\{\\\\p0\\} FAILED\\\\N\\\\N.*${ass(GREY)}&\\}EXPECTED.*${ass(RED)}&\\}ACTUAL`));
  // skipped: a grey slashed ring (a drawing with curves) and SKIPPED, ACTUAL grey
  assert.match(closing('skipped'), new RegExp(`\\\\c${ass(GREY)}&\\\\p1[^}]*\\}m [\\d ]+ b [^{]+\\{\\\\p0\\} SKIPPED.*${ass(GREY)}&\\}ACTUAL`));
  // the verdict line is the largest text on the card: 1.36 times the body size, its mark scaled with it
  const fs = [...closing('passed').matchAll(/\\fs(\d+)/g)].map((m) => Number(m[1]));
  assert.equal(fs[0], Math.max(...fs));
  assert.equal(captionTrack.VERDICT_SCALE, 1.36);
  assert.equal(fs[0], Math.round(1.36 * fs.at(-1)));
  const markH = Math.max(...[...closing('passed').matchAll(/\\p1[^}]*\}m ([\d ml]+)\{/g)][0][1].split(/[ ml]+/).filter(Boolean).map(Number));
  assert.equal(markH, Math.round(Math.round(fs[0] * 0.74)), 'the mark about a capital\'s height of the verdict line');
  // no verdict recorded: Expected and Actual only, no line, no mark, nothing green or red
  const none = closing(undefined);
  assert.ok(!/\\p1/.test(none) && !/PASSED|FAILED|SKIPPED/.test(none), none);
  assert.ok(!none.includes(ass(RED)) && !none.includes(ass(GREEN)));
  assert.match(none, /Closing,\{[^}]*\}EXPECTED/, 'the card opens with EXPECTED');
  // a glyph is never relied on: no ✓ ✗ ⊘ in the drawn text (Arial has none); the .vtt keeps them
  for (const v of VERDICTS) assert.ok(!/[✓✗⊘]/.test(closing(v)), v);
});

test('the storyboard card\'s HTML: the verdict first, as an svg mark and words; ACTUAL never red on a pass; nothing without a verdict', () => {
  const pass = closingHtml('it saves', 'it saved', 'passed');
  assert.ok(pass.indexOf('data-verdict="passed"') < pass.indexOf('>Expected<'), 'the verdict comes first');
  assert.match(pass, /<div class="verdict" data-verdict="passed" style="color:#86EFAC"><svg[^>]*>.*<\/svg><span>PASSED<\/span><\/div>/);
  assert.match(pass, /color:#86EFAC">Actual</);
  assert.ok(!pass.includes(RED), 'no red on a passed card');
  // 1.36 times the 26 px text, the svg mark scaled with it
  assert.match(pass, /\.close \.verdict\{[^}]*font-size:35px/);
  assert.match(pass, /\.close \.verdict svg\{width:32px;height:32px/);
  // a long unbroken key wraps inside the card instead of running off it (live, 2026-12-18)
  assert.match(pass, /\.close p\{[^}]*overflow-wrap:anywhere/);
  assert.match(closingHtml('e', 'a', 'reproduced'), /<span>DEFECT REPRODUCED<\/span>.*color:#FCA5A5">Actual</);
  assert.match(closingHtml('e', 'a', 'blocked'), /<span>BLOCKED<\/span>.*color:#D1D5DB">Actual</);
  const none = closingHtml('e', 'a', undefined);
  assert.ok(!/class="verdict"/.test(none));
  assert.match(none, /color:#D1D5DB">Actual</);
});

// The documented fixture (platform-steps.md §"Captioned recording") is run as written, from its verdict to the
// captions file it writes, with the file write stubbed: the verdict is the test's recorded result.
test('the documented captioned fixture writes closing.verdict from testInfo.status and expectedStatus, as written', () => {
  const doc = readFileSync(new URL('../../skills/platform-testing/references/platform-steps.md', import.meta.url), 'utf8');
  const block = [...doc.matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]).find((b) => b.includes('achilles-caption'));
  assert(block, 'the recipe is in platform-steps.md');
  // TypeScript's parameter types are the only TS in these lines
  const verdictOf = /const verdictOf = \(([^)]*)\) =>\n([\s\S]*?);\n/.exec(block);
  assert(verdictOf, 'the recipe has verdictOf');
  const params = verdictOf[1].replace(/:\s*string \| undefined/g, '');
  const write = /(    const ann = [\s\S]*?writeFileSync\(join\(dir, 'captions\.json'\)[\s\S]*?\}\)\);)/.exec(block)?.[1];
  assert(write, 'the recipe writes captions.json');
  const body = `const verdictOf = (${params}) =>\n${verdictOf[2]};\n${write.replace(/\(type: string\)/g, '(type)')}`;
  const run = (status, expectedStatus, extra = {}) => {
    let written;
    const testInfo = { status, expectedStatus, title: 'T', error: status === 'passed' ? undefined : { message: '\nexpect(x).toBe(false)\nmore' }, annotations: [{ type: 'expected', description: 'E' }, { type: 'actual', description: 'A' }], ...extra };
    new Function('testInfo', 'steps', 'endMs', 'dir', 'join', 'writeFileSync', body)(testInfo, [{ caption: 's', atMs: 0 }], 10, '/d', (...p) => p.join('/'), (f, t) => { written = { f, c: JSON.parse(t) }; });
    return written;
  };
  for (const [status, expectedStatus, verdict] of [['passed', 'passed', 'passed'], ['failed', 'passed', 'failed'], ['timedOut', 'passed', 'failed'], ['skipped', 'skipped', 'skipped'], ['interrupted', 'passed', 'blocked'], ['failed', 'failed', 'reproduced'], ['passed', 'failed', 'not-reproduced']]) {
    const w = run(status, expectedStatus);
    assert.equal(w.f, '/d/captions.json');
    assert.equal(w.c.closing.verdict, verdict, `${status} / ${expectedStatus}`);
    assert.equal(w.c.closing.verdict, verdictFromTestInfo({ status, expectedStatus }), 'the recipe and achilles agree');
    assert.deepEqual(captionTrack.checkCaptions(w.c), [], 'the file it writes validates');
  }
  // the actual: the annotation on a pass and a reproduced defect, the error's first line on a failure
  assert.equal(run('passed', 'passed').c.closing.actual, 'A');
  assert.equal(run('failed', 'failed').c.closing.actual, 'A');
  assert.equal(run('failed', 'passed').c.closing.actual, 'expect(x).toBe(false)');
  // a passed test whose Expected and Actual differ is still PASSED: the verdict never compares the texts
  assert.equal(run('passed', 'passed', { annotations: [{ type: 'expected', description: 'one thing' }, { type: 'actual', description: 'another' }] }).c.closing.verdict, 'passed');
  // no recorded status: no verdict written, so the card shows none and the check refuses it
  const none = run(undefined, 'passed');
  assert.equal(none.c.closing.verdict, undefined);
  assert.match(captionTrack.evidenceProblems(none.c).join('\n'), /closing\/verdict is missing/);
});

test('the sign-off hook knows the same verdicts as the tools', () => {
  const hook = readFileSync(new URL('../../claude-code/hooks/signoff.ts', import.meta.url), 'utf8');
  const list = /const VIDEO_VERDICTS = \[([^\]]*)\]/.exec(hook)?.[1];
  assert(list, 'signoff.ts lists VIDEO_VERDICTS');
  assert.deepEqual(list.split(',').map((x) => x.trim().replace(/^'|'$/g, '')), VERDICTS);
  const schema = JSON.parse(readFileSync(new URL('../../schemas/caption-track.schema.json', import.meta.url), 'utf8'));
  assert.deepEqual(schema.properties.closing.properties.verdict.enum, VERDICTS);
});

test('a two-line verdict (DEFECT REPRODUCED on a phone) is counted as two lines when the card\'s text is sized', () => {
  const size = { width: 1080, height: 2400 };
  const long = 'word '.repeat(50).trim();
  const fs = (verdict) => {
    const { cues } = captionTrack.layoutCues({ title: 't', steps: [{ caption: 'a', atMs: 0 }], closing: { expected: long, actual: long, ...(verdict ? { verdict } : {}) } }, 10000);
    return captionTrack.closingFontSize(cues.at(-1), size, captionTrack.bandFor(cues, size));
  };
  assert.ok(fs('passed') <= fs(undefined));
  assert.ok(fs('reproduced') <= fs('passed'), `${fs('reproduced')} <= ${fs('passed')}`);
});
