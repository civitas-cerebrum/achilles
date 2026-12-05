// The profile as the files the engines read. Shape: docs/config-contract.md.

import { containerOf, mentionsOn, unreadable } from './context.mjs';

// The Claude Code version the mod templates were proven on; a profile's mod.minClaudeCode replaces it.
export const MIN_CLAUDE_CODE = '2.1.292';
export const ACHILLES = { name: 'achilles', repo: 'civitas-cerebrum/achilles' };

// The claude.ai connector that reaches each tracker kind: the pattern of its MCP server names and its name in
// Settings, Connectors. A kind without one is not checked.
export const CONNECTORS = { jira: { pattern: 'atlassian', name: 'Atlassian' }, linear: { pattern: 'linear', name: 'Linear' }, github: { pattern: 'github', name: 'GitHub' } };
// Where a person makes an API token of their own, for the trackers the watchers read.
const TOKENS = { jira: { url: 'https://id.atlassian.com/manage-profile/security/api-tokens', where: 'id.atlassian.com, Security, API tokens' } };

const uniq = (xs) => [...new Set(xs.filter(Boolean))];
const isRepo = (s) => typeof s === 'string' && /^[\w.-]+\/[\w.-]+$/.test(s);
export const legacyEnv = (p) => Object.fromEntries((p.mod.legacyEnv ?? []).map((r) => [r.from, r.to]));

export function pipeline(c) {
  const { p } = c;
  const t = p.tracker;
  const limits = p.reporting.brevity;
  return {
    mod: { name: c.qaName, envPrefix: c.tokens.__MOD_ENV__, role: 'qa', title: p.mod.title, legacyEnv: legacyEnv(p) },
    tracker: {
      kind: c.watched ? 'jira' : 'manual',
      label: t.label,
      connector: CONNECTORS[t.kind]?.pattern ?? null,
      site: t.site ?? null,
      project: t.project ?? null,
      keyPattern: t.keyPattern,
      model: t.model,
      types: { tested: t.types.tested, work: c.work, rework: t.types.rework ?? null, bug: t.types.bug, container: containerOf(p) },
      fields: { tester: t.fields?.tester ?? null, team: t.fields?.team ?? null, readiness: t.fields?.readiness ?? null },
      teamId: t.teamId ?? null,
      readyValue: t.readyValue ?? null,
      statuses: { development: t.statuses.development, merged: t.statuses.merged, test: t.statuses.test ?? null, tested: t.statuses.tested ?? null, ignored: t.statuses.ignored },
    },
    code: {
      host: c.prWatched ? 'github' : 'manual',
      repos: p.code.repos.map((r) => r.name),
      prBuildRepos: p.code.repos.filter((r) => r.prBuild).map((r) => r.name),
    },
    envs: { pr: { name: c.prName }, shared: { name: c.sharedName } },
    fence: {
      note: `Per machine, from ~/.config/${c.qaName}/env: tester = ${c.tokens.__MOD_ENV__}_TESTER, assignee = ${c.tokens.__MOD_ENV__}_ASSIGNEE (optional), exclude = ${c.tokens.__MOD_ENV__}_EXCLUDE (comma-separated keys the mod never touches).`,
      by: t.fence, tester: null, assignee: null, exclude: [],
    },
    stageOwners: { ...c.owners, ask: 'any' },
    follow: { reported: p.posting.follow.reported, headsUp: p.posting.follow.headsUp, replies: p.posting.follow.replies, mentions: mentionsOn(p) },
    writes: { qa: p.posting.writes?.qa ?? [], dev: p.posting.writes?.dev ?? [] },
    poll: { minutes: p.posting.pollMinutes },
    listener: { port: 17091 },
    posting: { mode: p.posting.mode },
    outbound: {
      unreadablePaths: unreadable(p),
      refuseAutomationTalk: p.reporting.refuseAutomationTalk,
      brevity: { 'ticket-comment': limits.ticketComment, 'pr-comment': limits.prComment },
      templates: Object.fromEntries(p.reporting.templates.map((x) => [x.type, {
        required: x.required, allowed: x.allowed, maxWords: x.maxWords ?? null,
        summaryHeading: x.summaryHeading ?? null, summaryMaxWords: x.summaryMaxWords ?? null, noCodeIdentifiers: x.noCodeIdentifiers,
      }])),
    },
    signoff: { minReceiptScore: 13 },
  };
}

export const grants = (c) => ({
  note: `The only ticket moves the mod may make. Delete a line to revoke it.${c.split ? ` No ${c.work.join(' or ')} is ever moved;` : ''} nothing moves to ${c.p.tracker.statuses.merged.join(', ')}. Nothing else is ever moved.`,
  transitions: c.p.posting.grants.map(({ issueTypes, from, to, transition }) => ({ issueTypes, from, to, transition })),
});

// The test project as onboarding finds, clones and names it.
export function testProject(c) {
  const tests = c.p.code.tests;
  const path = /^[\w.~/-]+$/.test(tests.project) ? tests.project : null;
  const repo = tests.cloneRepo ?? null;
  return {
    name: tests.project,
    dirName: tests.dirName ?? (path ? path.split('/').filter(Boolean).at(-1) : null),
    clone: repo ? { repo, submodule: tests.cloneSubmodule ?? null, into: tests.cloneInto ?? `~/${repo.split('/')[1]}` } : null,
    // "until X" in the profile reads "until until X" where the text says "until": the word is the renderer's.
    temporary: tests.temporary ? tests.temporary.replace(/^\s*until\s+/i, '') : null,
  };
}

// config/onboard.json: what a machine's onboarding checks and installs. `role` is the mod it ships in.
export function onboarding(c, role) {
  const { p } = c;
  const repos = p.code.repos.map((r) => r.name);
  const tp = testProject(c);
  const market = isRepo(p.mod.marketplace) ? p.mod.marketplace : null;
  const own = role === 'dev' ? c.devName : c.qaName;
  const state = (r) => (r.state ? { from: `.achilles/${r.state}`, to: `.achilles/${own}` } : null);
  return {
    note: 'What onboarding checks and installs on this machine. Rendered from the profile; a hand edit is overwritten by the next build.',
    minClaudeCode: p.mod.minClaudeCode ?? MIN_CLAUDE_CODE,
    achilles: ACHILLES,
    // The marketplace this mod is installed from: its name (the one marketplace.json carries) and where it lives.
    marketplace: { name: p.mod.name, repo: market },
    replaces: (p.mod.replaces ?? []).filter((r) => r.role === role).map((r) => ({ plugin: r.plugin, settings: r.settings ?? {}, state: state(r) })),
    connector: CONNECTORS[p.tracker.kind] ?? null,
    token: c.watched ? TOKENS.jira : null,
    // The developer's machine also installs this mod from its marketplace and may clone the test project.
    access: role === 'dev' ? uniq([...repos, market, tp.clone?.repo]) : repos,
    testProject: tp,
    productRepos: p.code.repos.map((r) => r.name.split('/').at(-1)),
    accounts: Object.fromEntries(c.prEnvs.filter((e) => e.needsAccount).map((e) => [e.id, e.account])),
  };
}

// What the developer mod's config/stage.json says about the test project beyond its note: whether running there is
// temporary, and how a machine without a checkout gets one. Also the reported types without repeats.
export function stageExtras(c, st) {
  const tp = testProject(c);
  const until = tp.temporary ? tp.temporary.replace(/\.$/, '') : null;
  const how = tp.clone
    ? `clone ${tp.clone.repo}${tp.clone.submodule ? ` with its ${tp.clone.submodule} submodule` : ''} (the onboarding script offers it), then set workspace in /config`
    : `set workspace in /config to your ${tp.name} checkout`;
  return {
    ...st,
    tracker: { ...st.tracker, reportedTypes: uniq(st.tracker.reportedTypes) },
    workspace: {
      ...st.workspace,
      ...(until && st.workspace.note ? { note: `Temporary arrangement, until ${until}: ${st.workspace.note}` } : {}),
      temporary: until ?? '',
      setup: st.workspace.inRepo ? '' : how,
    },
  };
}
