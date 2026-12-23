import { existsSync, readFileSync } from 'node:fs';

// Check 17 — the baseline-reproduction rule keeps both of its sides and its one home.
// The rule (every defect found on a change is reproduced on the main build) lives in
// one reference; it must give the web how-to and the device how-to, the return schema
// must carry the origin for both kinds of target, and the files that dispatch, run,
// report, file and review a defect must point at the rule rather than drop it.
export const RULE = 'skills/achilles-orchestrator/references/baseline-reproduction.md';
const SCHEMA = 'schemas/subagent-returns/defect-repro.schema.json';

// Each side of the rule: a heading-like lead and the steps that make it a how-to.
const SIDES = {
  web: [/\*\*Web UI\.\*\*/, /environment or deployment without the change/, /never replayed on production/],
  platform: [/\*\*Platform \(iOS, Android\)\.\*\*/, /debug build of the main branch/, /Reinstall the change build and verify its identity/],
};
// The files that must cite the rule, and for some, the side they must name.
const CITERS = [
  ['skills/defect-confirmation/SKILL.md', ['web', 'platform']],
  ['agents/achilles-reproducer.md', ['web', 'platform']],
  ['skills/achilles-orchestrator/references/verify-change/phase-7a-defect-confirmation.md', ['web', 'platform']],
  ['skills/achilles-orchestrator/workflows/verify-change.md', ['web', 'platform']],
  ['skills/achilles-orchestrator/references/verify-change/reporting.md', []],
  ['skills/bug-report/SKILL.md', []],
  ['skills/review/SKILL.md', []],
  ['skills/platform-testing/SKILL.md', ['platform']],
];
const NAMES = { web: /\b(on the web|web UI|the main environment|environment without the change)\b/i, platform: /\b(on a device|main-branch debug build|debug build of the main branch)\b/i };

export function run(report) {
  const detail = [];
  if (!existsSync(RULE)) {
    report(`baseline-reproduction rule (${RULE} missing)`, false, [`${RULE} is missing`]);
    return;
  }
  const rule = readFileSync(RULE, 'utf8');
  for (const [side, patterns] of Object.entries(SIDES))
    for (const re of patterns) if (!re.test(rule)) detail.push(`${RULE}: the ${side} how-to lost ${re}`);
  const name = RULE.split('/').pop();
  for (const [file, sides] of CITERS) {
    if (!existsSync(file)) { detail.push(`${file} is missing`); continue; }
    const text = readFileSync(file, 'utf8');
    // The side has to be named where the rule is cited, not anywhere in the file.
    const citing = text.split('\n').filter((l) => l.includes(name)).join('\n');
    if (!citing) detail.push(`${file} does not cite ${name}`);
    else for (const side of sides) if (!NAMES[side].test(citing)) detail.push(`${file} cites ${name} without naming its ${side} side`);
  }
  const schema = existsSync(SCHEMA) ? JSON.parse(readFileSync(SCHEMA, 'utf8')) : {};
  const baseline = schema.properties?.baseline?.properties ?? {};
  for (const p of ['web', 'android', 'ios']) if (!(baseline.platform?.enum ?? []).includes(p)) detail.push(`${SCHEMA}: baseline.platform does not allow ${p}`);
  for (const o of ['introduced', 'worsened', 'goal-not-met', 'pre-existing', 'undetermined', 'not-applicable']) if (!(baseline.origin?.enum ?? []).includes(o)) detail.push(`${SCHEMA}: baseline.origin does not allow ${o}`);
  if (!baseline.restored) detail.push(`${SCHEMA}: baseline has no restored field (the device side's reinstall)`);
  if (!baseline['install-grant']) detail.push(`${SCHEMA}: baseline has no install-grant field (the device side's grant)`);
  if (!schema.properties?.['cross-platform']?.properties?.checks) detail.push(`${SCHEMA}: no cross-platform record (where else the defect happens)`);
  if (!/## Other platforms: where else it happens/.test(rule)) detail.push(`${RULE}: the cross-platform section is missing`);
  if (!baseline['main-commit-source'] || !baseline.criterion) detail.push(`${SCHEMA}: baseline has no main-commit-source or criterion field`);
  if (!baseline['main-verified'] || !baseline.drift) detail.push(`${SCHEMA}: baseline has no main-verified or drift field (the proof the main build is main)`);
  // Which builds they are: both recorded as builds tied to a commit, the change build to the PR under test.
  const cb = baseline['change-build'] ?? {};
  const mb = baseline['main-build'] ?? {};
  if (cb.type !== 'object' || !['commit', 'source', 'under-test', 'head', 'head-check', 'target'].every((k) => (cb.required ?? []).includes(k)) || !cb.properties?.['merge-ref'])
    detail.push(`${SCHEMA}: baseline.change-build is not a build record (commit, source, under-test, head, head-check, target required; merge-ref allowed)`);
  if (mb.type !== 'object' || !(mb.required ?? []).includes('commit') || !mb.properties?.target) detail.push(`${SCHEMA}: baseline.main-build is not a build record (commit required, target allowed)`);
  for (const k of ['build-job', 'deploy-job', 'served-version']) if (!baseline['main-commit-source']?.properties?.[k]) detail.push(`${SCHEMA}: main-commit-source has no ${k} (ci-metadata on the web)`);
  if (!cb.properties?.['merge-ref-parents'] || !cb.properties?.['merge-ref-verified']) detail.push(`${SCHEMA}: change-build has no merge-ref-parents or merge-ref-verified (the merge ref's parents, checked)`);
  const xbuild = schema.properties?.['cross-platform']?.properties?.checks?.items?.properties?.build ?? {};
  if (!['commit', 'source', 'verified'].every((k) => (xbuild.required ?? []).includes(k))) detail.push(`${SCHEMA}: a cross-platform check's build lacks the main build's proof (commit, source, verified)`);
  if (JSON.stringify(schema.allOf ?? []).includes('"required":["cross-platform"]')) detail.push(`${SCHEMA}: the schema refuses a bug with no cross-platform record, while the rule records it with a note and refuses at sign-off and filing`);
  if (!/`device-unavailable`: [^\n]*no grant/.test(rule)) detail.push(`${RULE}: reason-kind device-unavailable does not say it covers no grant to use a device`);
  if (!baseline['outside-git'] || !baseline['target-mismatch']) detail.push(`${SCHEMA}: baseline has no outside-git or target-mismatch field`);
  for (const re of [/\*\*Which build each one is\.\*\*/, /\*\*Drift outside git\.\*\*/]) if (!re.test(rule)) detail.push(`${RULE}: lost ${re}`);
  const ladder = 'skills/achilles-orchestrator/references/verify-change/phase-8-negative-control.md';
  if (!existsSync(ladder) || !/staging environment built from main's tip/.test(readFileSync(ladder, 'utf8'))) detail.push(`${ladder}: the web ladder has no staging built from main's tip`);
  report(`baseline-reproduction rule: web and platform how-to, schema origin, ${CITERS.length} citing files`, detail.length === 0, detail);
}
