// burned.mjs — an evidence video's captions are drawn into its picture, never only carried as a subtitle track.
//
// Test Lab, Jira and browser players do not draw an mp4's subtitle track (mov_text). Six PAYEX-3357 "captioned"
// videos carried their captions only as a track, their manifests said `captionTrack: true`, every check passed, and
// their readers saw bare frames (re-caption job, 2026-12-18). achilles-caption draws the captions into the picture
// and proves it by reading the pixels (`checks.captionsBurned`); these are the checks that refuse anything less.
//
// Rules: skills/evidence-capture/references/evidence-video.md §"Device recordings".

const FIX = 'render them into the picture with npx --no-install achilles-caption';

/** The problem with a video that carries `n` subtitle streams, or null. */
export function subtitleTrackProblem(n, what = 'the video') {
  return n > 0 ? `${what} carries its captions as a subtitle track (${n} stream${n > 1 ? 's' : ''}), which Test Lab, Jira and browser players do not draw: ${FIX}, which draws them in a band under the footage and writes no track` : null;
}

/**
 * The problem with an achilles-caption manifest that does not show the captions burned into the picture, or null:
 * `checks.captionsBurned` must be true (the band's pixels carried text during every cue).
 */
export function burnedManifestProblem(manifest, name = 'the manifest') {
  if (manifest?.checks?.captionsBurned === true) return null;
  const old = manifest?.checks && 'captionTrack' in manifest.checks ? '; it records only the old captionTrack check' : '';
  return `${name} does not show the captions burned into the picture (checks.captionsBurned is not true${old}): ${FIX} again`;
}
