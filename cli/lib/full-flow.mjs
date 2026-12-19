import { readFileSync } from 'node:fs';

// full-flow.mjs — an evidence video shows the full flow it demonstrates, never only its end state.
//
// A defect's video is its full reproduction, from a clean start (the app or page opened, signed in as needed) through
// every step to the wrong result; a pass video is the full successful flow ending on the expected result. A video
// that only opens the result page a user reaches by acting, and looks at it, or shows data or an API response proving the result, is refused:
// a reproduction video that only opened an existing unpaid order's page, instead of checkout, PayPal, cancel and then
// the order page claiming "Paid by PayPal", proved nothing about how the order got there (owner review, 2026-12-19).
//
// What is checked, from the steps the tools record (no vision), against the steps the video demonstrates as written
// (the reproduction's `steps`, where the check has them: the sign-off hook): the video acts (a storyboard's click,
// fill, press, select, check, uncheck, upload or download, never a `goto`; a caption that is not worded as opening,
// looking or describing) in at least as many steps as the reproduction does, and shows at least as many steps. A
// reproduction that only navigates and looks (a static-page defect) is shown by that navigation; one that acts is never
// shown by opening its result by its address. Without the reproduction (achilles-video --check, achilles-caption,
// achilles-watch) only the video is judged: a storyboard whose action ends it, with no outcome after it, is refused.
// What the reproduction says the caption-only check cannot: the watcher and the reviewer compare the frames with it.
//
// API flow videos (achilles-flow) are not judged: their flow is the API calls, each one a beat.
//
// Rules: skills/evidence-capture/references/evidence-video.md §"The full flow, from a clean start".

export const FULL_FLOW_RULE = 'skills/evidence-capture/references/evidence-video.md §"The full flow, from a clean start"';
const RULE_TEXT = 'an evidence video shows the whole flow it demonstrates, from a clean start (the app or page opened, signed in as needed) through every step to the outcome: a defect\'s full reproduction ending on the wrong result, a pass\'s full flow ending on the expected result; a video of only the end state, or of data or an API response proving it, is refused. Record the flow again from its first step';

const ACTS = new Set(['click', 'fill', 'press', 'select', 'check', 'uncheck', 'upload', 'download']);
const LOOKS = new Set(['expect', 'waitFor']);
// a caption worded as looking at the screen, not acting on it ("Step 2: verify ...", "observe ...", "see ...")
// ("check out with PayPal", "check the box", "view basket" and "read the code and enter it" act: "check that" looks)
const OBSERVES = /^(verify|verifies|observe|observes|see|sees|expect|expects|assert|asserts|note|notice|look|inspect|compare|wait|confirm that|checks? that)\b/i;
const stripStep = (t) => String(t).replace(/^step\s*\d+\s*[:.)-]?\s*/i, '').trim();

/** A storyboard action verb's part in the flow: open (goto), act, observe (expect, waitFor) or other (scroll, pause). */
export function actionKind(action) {
  if (action === 'goto') return 'open';
  if (ACTS.has(action)) return 'act';
  if (LOOKS.has(action)) return 'observe';
  return 'other';
}
const SIGN_IN = /^(sign|log)[ -]?in\b|^login\b/i;
// An explicit action a user takes, as the first word of a clause: a step acts only when it says one. Anything else
// (opening a page, looking, describing what is on screen: 'Payment summary on the same page: "Paid by PayPal"') observes.
// Bare "check" is left out: "Check Checkout for no claim" looks; a checkbox is ticked.
const ACT_VERBS = /^(check out|click|clicks|tap|taps|double-tap|long-press|press|presses|fill|fills|type|types|enter|enters|select|selects|choose|chooses|pick|picks|add|adds|remove|removes|submit|submits|drag|drags|drop|swipe|swipes|toggle|toggles|tick|ticks|untick|uncheck|upload|uploads|download|downloads|pay|pays|cancel|cancels|confirm|confirms|place|places|buy|apply|applies|save|saves|delete|deletes|edit|edits|change|changes|set|sets|accept|accepts|decline|declines|approve|approves|reject|rejects|send|sends|search|searches|sort|scan|close|closes|dismiss|dismisses|expand|collapse|answer|answers|leave|leaves|reload|refresh|log out|sign out|go back)\b/i;
const clauses = (text) => stripStep(text).split(/\s*(?:\band\b|\bthen\b|[;,:(])\s*/i).map((c) => c.trim()).filter(Boolean);
/**
 * Whether a step, as a reproduction or a caption words it, acts: some clause of it starts with an explicit action
 * ("click", "tap", "choose", "pick", "cancel", "close", ...) and is not worded as looking ("confirm that ..."). "Pick a
 * restaurant, add an item and go to checkout" acts; "Open the order page; it says Paid" does not.
 */
export function stepActs(text) {
  return clauses(text).some((c) => ACT_VERBS.test(c) && !OBSERVES.test(c));
}
/** A caption's part in the flow, when no verb was recorded: act (an explicit action), otherwise observe. */
export const captionKind = (caption) => (stepActs(caption) ? 'act' : 'observe');
// a caption's step, which may name its action and its outcome in one ("tap Pay; the order shows Paid")
const fromCaption = (caption) => ({ caption: String(caption), kind: captionKind(caption), worded: true });

const numbered = (caption, i) => (/^step\s*\d+/i.test(caption) ? caption : `Step ${i + 1}: ${caption}`);
/**
 * One step per caption: a step that needs several actions repeats its caption exactly (evidence-video.md), so a run of
 * the same caption is one step. It acts when any of its actions acts, and shows its outcome when it looks after acting.
 */
function distinct(steps) {
  const out = [];
  for (const s of steps) {
    const prev = out.at(-1);
    if (!prev || prev.caption !== s.caption) { out.push({ ...s }); continue; }
    if (prev.kind === 'act' && s.kind === 'observe') prev.outcome = true;
    if (s.kind === 'act') prev.kind = 'act';
    if (s.failed) prev.failed = true;
    if (!s.worded) delete prev.worded;
  }
  return out;
}

/** A storyboard's steps (schemas/evidence-video.schema.json), as the flow sees them. */
export function storyboardFlowSteps(board) {
  const verbs = [...ACTS, ...LOOKS, 'goto', 'scroll', 'pause'];
  return distinct((board?.steps ?? []).map((s, i) => ({ caption: numbered(String(s.caption ?? ''), i), kind: actionKind(verbs.find((v) => s[v] !== undefined)) })));
}

/** A captions file's steps (schemas/caption-track.schema.json); closing.failedStep marks the step the run failed at. */
export function captionsFlowSteps(c) {
  return distinct((c?.steps ?? []).map((s, i) => ({ ...fromCaption(s.caption), ...(c.closing?.failedStep === i + 1 ? { failed: true } : {}) })));
}

/**
 * A video manifest's steps: achilles-video's <name>.json (steps with their recorded action), achilles-caption's
 * <base>.captions.json (the step cues, one step per "Step N" line). Null for an API flow video (achilles-flow) and for
 * a manifest that records no steps: nothing to judge.
 */
export function manifestFlowSteps(m) {
  if (!m || m.schema === 'achilles/flow-video@1') return null;
  if (Array.isArray(m.steps) && m.steps.length) {
    return distinct(m.steps.filter((s) => s.caption).map((s) => ({ ...(s.action ? { caption: String(s.caption), kind: actionKind(s.action) } : fromCaption(s.caption)), ...(s.error ? { failed: true } : {}) })));
  }
  if (Array.isArray(m.cues)) {
    const out = [];
    for (const q of m.cues.filter((x) => (x.kind ?? 'step') === 'step')) {
      const lines = String(q.text ?? '').split('\n');
      const parts = [];
      for (const l of lines) if (!parts.length || /^step\s+\d+/i.test(l)) parts.push(l); else parts[parts.length - 1] += `\n${l}`;
      parts.forEach((p, i) => out.push({ ...fromCaption(p), ...(q.failedCheck && i === parts.length - 1 ? { failed: true } : {}) }));
    }
    return out.length ? distinct(out) : null;
  }
  return null;
}

// The words that say what a step is about ("restaurant", "basket", "checkout", "PayPal", "cancel"): no stop words,
// no verbs of navigating, looking or clicking, which every step shares.
const STOP = new Set('the a an and or then to on of in at with as for from by it its this that these those is are was be been not no without into onto over under after before again same now still only just your you our their his her my me we via one page step click clicks tap taps press select choose pick add enter type fill submit open opens opened go goes navigate visit launch load see sees shows show says verify check observe look find read view inspect'.split(' '));
const stem = (w) => w.replace(/ies$/, 'y').replace(/(?<=[a-z]{3})(es|s)$/, '');
export const stepWords = (t) => new Set(stripStep(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').split(' ').filter((w) => w.length > 2 && !STOP.has(w)).map(stem));

/**
 * The reproduction's steps (`listed`, sign-in aside) that no video step shows, matching in order: each is matched by
 * the first video step at or after the previous match that shares a word of what the step is about, and acts when the
 * step acts. So the actions come before the outcome, and a video that clicks its way to the result page through other
 * controls, or opens it and looks, leaves the reproduction's actions unmatched.
 */
export function unmatchedSteps(steps, listed) {
  return matchSteps(steps, listed).filter((m) => m.at < 0).map((m) => m.step);
}
function matchSteps(steps, listed) {
  const out = [];
  let j = 0;
  for (const r of listed) {
    const words = stepWords(r);
    if (!words.size) continue;
    const acts = stepActs(r);
    let k = j;
    while (k < steps.length && !(([...stepWords(steps[k].caption)].some((w) => words.has(w))) && (!acts || steps[k].kind === 'act'))) k += 1;
    out.push({ step: r, acts, at: k === steps.length ? -1 : k });
    if (k < steps.length) j = k;
  }
  return out;
}

/**
 * The reproduction's actions the video shows only after it first shows the outcome: the first video step that
 * observes and shares at least half the words of the reproduction's last step (when that step does not act).
 */
export function actionsAfterOutcome(steps, listed) {
  const last = listed.at(-1);
  if (!last || stepActs(last)) return { at: -1, actions: [] };
  const words = stepWords(last);
  const need = Math.max(Math.min(2, words.size), Math.ceil(words.size / 2));
  const at = steps.findIndex((s) => s.kind !== 'act' && [...stepWords(s.caption)].filter((w) => words.has(w)).length >= need);
  return { at, actions: at < 0 ? [] : matchSteps(steps, listed).filter((m) => m.acts && m.at > at).map((m) => m.step) };
}

// a caption or closing card that says the outcome is not in the video ("the return to Checkout is not on camera")
const OFF_CAMERA = /\bnot (?:shown |visible )?on camera\b|\bnot (?:shown |visible )?in the (?:recording|video)\b|\bnot recorded\b|\b(?:recording|video) (?:then )?cuts to\b/i;
/** Why a video does not end on its outcome: its last step or closing card says the outcome is not on camera. */
export function outcomeProblem(steps, closing) {
  const last = steps?.at(-1)?.caption;
  const where = last && OFF_CAMERA.test(last) ? `its last step says the outcome is not on camera ("${String(last).split('\n')[0].slice(0, 140)}")`
    : closing?.actual && OFF_CAMERA.test(closing.actual) ? `its closing card says the outcome is not on camera ("${String(closing.actual).slice(0, 140)}")` : undefined;
  return where && `the video does not end on its outcome: ${where}. A pass video ends on the expected result, a defect's on the wrong result, on camera: record it again through to the outcome (${FULL_FLOW_RULE})`;
}

/**
 * Why `steps` ([{ caption, kind, failed?, worded?, outcome? }]) do not show the full flow, or undefined when they do.
 * Held to `reproduction`, the steps the video demonstrates as written (a defect's `steps`, a scenario's steps; a
 * sign-in aside, since it is off camera): every step is matched in order by a video step (unmatchedSteps), and the
 * video shows at least as many steps. A reproduction that only navigates and looks (a static-page defect) is shown by
 * that navigation. Without a reproduction only the video itself is judged: a recorded action that ends it, with no step
 * after it, is a trigger with no outcome. With `closing`, a video that says its outcome is not on camera is refused.
 */
export function flowProblem(steps, reproduction, closing) {
  if (!steps || !steps.length) return undefined;
  const short = (s) => `"${String(s.caption ?? s).split('\n')[0].slice(0, 100)}"`;
  const first = steps.findIndex((s, i) => i > 0 && s.kind === 'act');
  const listed = Array.isArray(reproduction) ? reproduction.filter((x) => typeof x === 'string' && !SIGN_IN.test(stripStep(x))) : [];
  const missing = unmatchedSteps(steps, listed);
  let why; let late;
  if (missing.length) why = `the video shows no step for these steps of the reproduction, in order: ${missing.map((r) => `${short(r)}${stepActs(r) ? ' (an action)' : ''}`).join(', ')}: each step appears, in order, and an action as an action, before the outcome`;
  else if ((late = actionsAfterOutcome(steps, listed)).actions.length) why = `it shows the outcome (${short(steps[late.at])}) before the actions that lead to it: ${late.actions.map(short).join(', ')}`
  else if (steps.length < listed.length) why = `it shows ${steps.length} step${steps.length > 1 ? 's' : ''}, but the reproduction lists ${listed.length} (sign-in aside): every step of the reproduction appears in its video, one caption each`;
  else if (first > 0 && first === steps.length - 1 && !steps[first].failed && !steps[first].worded && !steps[first].outcome) why = `it ends on the step that triggers the outcome (${short(steps[first])}) and shows no step after it with the outcome`;
  if (why) return `the video does not show the full flow: ${why}. ${RULE_TEXT} (${FULL_FLOW_RULE})`;
  return outcomeProblem(steps, closing);
}

/** flowProblem for a video's manifest, prefixed with the manifest's name; undefined when it shows the flow or is not judged. */
export function manifestFlowProblem(m, name = 'the manifest', reproduction) {
  const p = flowProblem(manifestFlowSteps(m), reproduction, m?.closing);
  return p && `${name}: ${p}`;
}

/**
 * The steps a record lists, for --steps: a JSON array of strings, or an object whose `steps` is one (a reproducer's
 * defect-repro block, a scenario's steps). Throws with the reason when the file holds neither.
 */
export function readSteps(file, read = (f) => readFileSync(f, 'utf8')) {
  let v;
  try { v = JSON.parse(read(file)); } catch (e) { throw Object.assign(new Error(`--steps ${file}: ${e.message}`), { exit: 2 }); }
  const steps = Array.isArray(v) ? v : v?.steps;
  if (!Array.isArray(steps) || !steps.length || !steps.every((x) => typeof x === 'string' && x.trim())) throw Object.assign(new Error(`--steps ${file}: no steps (a JSON array of strings, or an object with a "steps" array of strings: the defect-repro block, the scenario's steps)`), { exit: 2 });
  return steps;
}
