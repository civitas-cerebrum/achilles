// The developer mod's team file (config/stage.json) and its plugin settings. Shape: docs/config-contract.md.
import { briefRules } from './skills.mjs';

const devEnvs = (c) => c.prEnvs.filter((e) => e.machine !== 'qa');

export function stage(c) {
  const { p } = c;
  const t = p.tracker;
  const envs = devEnvs(c).map((e) => ({
    id: e.id, name: e.name, description: [e.access, e.data].filter(Boolean).join('; ') || e.name,
    appUrl: e.appUrlDefault ?? e.url ?? '', needsAccount: Boolean(e.needsAccount), notes: [...(e.rules ?? []), e.account ? `Account: ${c.lower(e.account)}` : null].filter(Boolean),
  }));
  return {
    tracker: {
      kind: c.watched ? 'jira' : 'manual', label: t.label, site: c.watched ? t.site : null, project: c.watched ? t.project : null, keyPattern: t.keyPattern,
      reportedTypes: [...new Set([...c.tested, ...c.work, t.types.rework].filter(Boolean))], followReported: c.watched && p.posting.follow.reported,
    },
    code: { host: 'github', repos: p.code.repos.map((r) => r.name) },
    envs,
    defaultEnv: envs[0]?.id ?? null,
    workspace: {
      note: p.code.tests.inRepo ? '' : `QA runs in ${p.code.tests.project}, and kept tests land there, not in the product repository.`,
      inRepo: p.code.tests.inRepo,
      specStyle: p.code.tests.style ?? '',
    },
    brief: {
      rules: briefRules(c, { machine: 'dev' }).filter((r) => r.id !== 'data').map(({ id, title, text }) => ({ id, title, text })),
      dataRule: `${p.testData.strategy} ${p.testData.create}`,
    },
    comment: { maxQuestions: p.reporting.brevity.prComment.maxQuestions, maxWords: p.reporting.brevity.prComment.maxWords, keepPolicy: p.stages.keepPolicy },
    handover: { requireDraft: p.code.prFlow.draftFirst, readyWarning: true },
    poll: { minutes: Math.min(p.posting.pollMinutes, 10) },
  };
}

// Where QA runs, in the team's own words, for the handover convention (the text, not the config key that holds it).
export function workspaceText(st) {
  const w = st.workspace;
  if (w.inRepo) return 'QA runs in the product repository itself, and kept tests land there.';
  return [w.note, `The developer points the \`workspace\` setting at that checkout${w.setup ? `; to get one, ${w.setup}` : ''}.`,
    w.temporary ? 'When that changes, the handover convention stays the same.' : null].filter(Boolean).join(' ');
}

// The team's brief rules as the developer reads them in the handover convention: the same text the QA session gets.
export function handoverRules(c, st = stage(c)) {
  return [
    '', '## This team\'s rules', '',
    'The QA session is given these with every handover, as written here; they decide what a run does and what comes back.', '',
    ...st.brief.rules.map((r) => `- **${r.title}.** ${r.text}`),
    ...(st.brief.dataRule.trim() ? [`- **Test data.** ${st.brief.dataRule.trim()}`] : []),
    '',
  ].join('\n');
}

export function userConfig(c, st = stage(c)) {
  const label = st.tracker.label;
  const need = st.envs.filter((e) => e.needsAccount).map((e) => e.name);
  const text = (title, description, extra = {}) => ({ type: 'string', title, description, default: '', ...extra });
  return {
    workspace: text('QA workspace', `Absolute path of the checkout QA runs in.${st.workspace.inRepo ? ' Empty: QA runs in the repository you work in.' : ` ${st.workspace.note}`}`),
    env: text('Where the PR build runs', st.envs.map((e) => `${e.id}: ${e.description}`).join(' · '), { options: st.envs.map((e) => e.id), default: st.defaultEnv ?? '' }),
    appUrl: text('App URL of the PR build', "Where the browser opens your PR build; empty uses your environment's default."),
    ...(need.length ? {
      testEmail: text('Test account email', `Needed for ${need.join(', ')}: a test account of your own.`),
      testPassword: text('Test account password', 'Kept in secure storage; handed to the QA session as an environment variable and never printed.', { sensitive: true }),
    } : {}),
    ...(st.tracker.followReported ? {
      trackerEmail: text(`${label} email`, `Optional: your ${label} email, to follow the tickets you reported. QA asks once per ticket whether to test it.`),
      trackerToken: text(`${label} API token`, 'Optional, with the email: your own API token. Kept in secure storage; used only to read the tickets you reported.', { sensitive: true }),
    } : {}),
  };
}
