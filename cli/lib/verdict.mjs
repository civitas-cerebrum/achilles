// verdict.mjs — the verdict an evidence video's closing card states first, for every kind of evidence video.
//
// The closing card of a video (achilles-video's storyboard videos, achilles-caption's device and other recordings)
// opens with the run's outcome in large type, before Expected and Actual: a reader should not have to compare two
// paragraphs to learn whether the test passed. The outcome is always the one the run recorded (Playwright's
// testInfo.status against its expectedStatus, achilles-video's own steps and expectations, a reproducer's result),
// never inferred from Expected and Actual reading alike. A card with no recorded outcome shows no verdict line, and
// the checks (achilles-caption, achilles-watch --check) refuse it as evidence, and the sign-off hook notes it.
//
// Rules: skills/evidence-capture/references/evidence-video.md §"The verdict on the closing card".

/** Every verdict a closing card can state. */
export const VERDICTS = ['passed', 'failed', 'skipped', 'blocked', 'reproduced', 'not-reproduced'];

// green, red and grey as the cards draw them on navy (Tailwind 300s: readable on #111827)
const GREEN = '86EFAC';
const RED = 'FCA5A5';
const GREY = 'D1D5DB';

// The mark is part of the words a reader reads; it is drawn as a shape (libass and the browser card), never as a
// glyph: Arial has no ✓, ✗ or ⊘, and a font without them draws a box or nothing.
const LINES = {
  passed: { mark: 'check', words: 'PASSED', colour: GREEN },
  failed: { mark: 'cross', words: 'FAILED', colour: RED },
  skipped: { mark: 'none', words: 'SKIPPED', colour: GREY },
  blocked: { mark: 'none', words: 'BLOCKED', colour: GREY },
  reproduced: { mark: 'cross', words: 'DEFECT REPRODUCED', colour: RED },
  'not-reproduced': { mark: 'check', words: 'NOT REPRODUCED', colour: GREEN },
};
const SYMBOL = { check: '✓', cross: '✗', none: '⊘' };

/**
 * What the closing card draws for a verdict: { verdict, mark (check|cross|none), symbol, words, text ("✓ PASSED"),
 * colour (hex, no #) }, or null when there is no recorded verdict (the card then shows none, rather than guess).
 */
export function verdictLine(verdict) {
  const v = LINES[verdict];
  return v ? { verdict, ...v, symbol: SYMBOL[v.mark], text: `${SYMBOL[v.mark]} ${v.words}` } : null;
}

/** The ACTUAL label's colour: the verdict's, neutral grey without one (never red on a passed run). */
export const actualColour = (verdict) => verdictLine(verdict)?.colour ?? GREY;
/** The EXPECTED label's colour: neutral, whatever the verdict (green would read as "passed"). */
export const EXPECTED_COLOUR = GREY;

/**
 * A Playwright test's verdict, from its recorded result (testInfo.status and testInfo.expectedStatus, in a fixture's
 * teardown). A test.fail() sentinel (expectedStatus failed) states the defect it guards: failing as expected is
 * "reproduced", passing is "not-reproduced" (the defect is gone and the sentinel must go). Interrupted is "blocked".
 * Returns undefined when there is no status: no verdict is guessed.
 */
export function verdictFromTestInfo({ status, expectedStatus } = {}) {
  if (!status) return undefined;
  if (status === 'skipped') return 'skipped';
  if (status === 'interrupted') return 'blocked';
  if (expectedStatus === 'failed') return status === 'passed' ? 'not-reproduced' : 'reproduced';
  return status === 'passed' ? 'passed' : 'failed';
}

/**
 * A storyboard video's verdict (achilles-video), from what the run showed: a verification passes when every step ran
 * and every expectation held, and fails otherwise; a reproduction reproduces the defect when it showed it, does not
 * when an expectation did not hold, and is blocked when a step stopped the run before it got there.
 */
export function storyboardVerdict(kind, { stopped = false, unmet = 0 } = {}) {
  if (kind === 'verification') return stopped || unmet > 0 ? 'failed' : 'passed';
  if (stopped) return 'blocked';
  return unmet > 0 ? 'not-reproduced' : 'reproduced';
}

/**
 * The verdict a captioned or storyboard video's manifest records for its closing card (manifest.closing.verdict),
 * or a problem saying what is missing. Used by achilles-watch and the sign-off hook.
 */
export function manifestVerdictProblem(manifest, file = 'the manifest') {
  const v = manifest?.closing?.verdict;
  if (!manifest?.closing) return `${file} has no closing card`;
  if (!v) return `${file}: the closing card shows no verdict (closing.verdict is missing): a reader cannot tell whether the run passed or failed. Record the run's outcome (${VERDICTS.join(', ')}) in the captions file's closing.verdict and caption the recording again (achilles-caption), or record the storyboard again with this Achilles (achilles-video)`;
  if (!LINES[v]) return `${file}: closing.verdict "${v}" is not one of ${VERDICTS.join(', ')}`;
  return null;
}
