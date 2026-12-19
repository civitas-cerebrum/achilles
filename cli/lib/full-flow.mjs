// full-flow.mjs — an evidence video shows the full flow it demonstrates, never only its end state.
//
// A defect's video is its full reproduction, from a clean start (the app or page opened, signed in as needed) through
// every step to the wrong result; a pass video is the full successful flow ending on the expected result. A video
// that only opens the result page and looks at it, or shows data or an API response proving the result, is refused:
// a reproduction video that only opened an existing unpaid order's page, instead of checkout, PayPal, cancel and then
// the order page claiming "Paid by PayPal", proved nothing about how the order got there (owner review, 2026-12-19).
//
// What is checked, from the steps the tools already record (no vision): the first step is the start; some later step
// acts (a storyboard's click, fill, press, select, check, uncheck, upload or download; a device caption that is not
// worded as an observation); and a storyboard's first action is followed by a step showing its outcome, unless the run
// stopped on that action (its failure is then the outcome on screen); a caption may name its outcome with its action. A later `goto` opens a page by its address, which no user
// does to get through a flow, so it is not an action. Device captions carry no verb: only one worded as looking
// (verify, check, observe, see, ...) is taken as an observation, so a caption-only video that opens the result screen
// through other "open" steps still passes here; achilles-watch's frames and the reviewer catch that.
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
/** A caption's part in the flow, when no verb was recorded: observe when worded as looking, otherwise act. */
export const captionKind = (caption) => (OBSERVES.test(stripStep(caption)) ? 'observe' : 'act');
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

/**
 * Why `steps` ([{ caption, kind, failed?, worded?, outcome? }]) do not show the full flow, or undefined when they do.
 * A step read from a caption (`worded`) may name its outcome with its action, and a step that looks after acting under
 * the same caption (`outcome`) shows it, so only a recorded action that ends the video with neither is refused as a
 * trigger with no outcome after it.
 */
export function flowProblem(steps) {
  if (!steps || !steps.length) return undefined;
  const first = steps.findIndex((s, i) => i > 0 && s.kind === 'act');
  const short = (s) => `"${String(s.caption).split('\n')[0].slice(0, 100)}"`;
  let why;
  if (steps.length === 1) why = `it shows only its first step (${short(steps[0])}): no step acts to bring about the result it shows`;
  else if (first < 0) why = `after its first step (${short(steps[0])}) it only observes or opens pages by their address (${steps.length} step${steps.length > 1 ? 's' : ''}): no step acts to bring about the result it shows`;
  else if (first === steps.length - 1 && !steps[first].failed && !steps[first].worded && !steps[first].outcome) why = `it ends on the step that triggers the outcome (${short(steps[first])}) and shows no step after it with the outcome`;
  return why && `the video does not show the full flow: ${why}. ${RULE_TEXT} (${FULL_FLOW_RULE})`;
}

/** flowProblem for a video's manifest, prefixed with the manifest's name; undefined when it shows the flow or is not judged. */
export function manifestFlowProblem(m, name = 'the manifest') {
  const p = flowProblem(manifestFlowSteps(m));
  return p && `${name}: ${p}`;
}
