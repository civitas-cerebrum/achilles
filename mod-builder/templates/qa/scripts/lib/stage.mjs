// Decides which stage a ticket event calls for, from what the tracker and the code host say now and what this
// pipeline already did. Pure: no I/O, so it is unit-tested.
//
// Stages: prework · pr (test the PR build) · pr-fix (re-test after a failing pr run, or a rework item's PR)
//         shared (confirm on the shared environment) · shared-fix (a fix confirmed there) · signoff
//         ask (legacy: a ticket you reported, waiting for yes or no)
// Models: split  a tested ticket (tracker.types.tested) with work items under it; the work items carry the PRs
//         flat   the tested ticket carries its own PR and statuses; the claim's subtask is the ticket itself

const ran = (state, pred) => state.stages.some((s) => s.outcome !== 'blocked' && pred(s));
const onShared = (s) => s.env === 'shared';
const sharedName = (cfg) => cfg.envs?.shared?.name ?? 'the shared environment';
const ownerOf = (cfg, stage) => cfg.stageOwners?.[stage] ?? null;
const mayRun = (cfg, role, stage) => [role, 'any'].includes(ownerOf(cfg, stage));

function chooser(cfg, role, ticket) {
  const skip = (reason) => ({ run: false, ticket: ticket.key, reason });
  const pick = (stage, extra = {}) => {
    const owner = ownerOf(cfg, stage);
    if (owner === null) return skip(`stage ${stage} is off`);
    return mayRun(cfg, role, stage) ? { run: true, stage, ticket: ticket.key, ...extra } : skip(`stage ${stage} belongs to the ${owner} machine`);
  };
  return { skip, pick };
}

// fence.by: tester-field (the ticket's Tester is this person), team (fields.team is teamId), project (any ticket of
// the project). fence.exclude and fence.assignee narrow every kind.
export function inFence(ticket, issue, cfg) {
  const { fence, tracker } = cfg;
  if ((fence.exclude ?? []).includes(ticket.key)) return false;
  const mine = fence.by === 'tester-field' ? Boolean(fence.tester) && ticket.tester === fence.tester
    : fence.by === 'team' ? Boolean(tracker.teamId) && ticket.team === tracker.teamId
    : Boolean(tracker.project) && ticket.key.startsWith(`${tracker.project}-`);
  if (!mine) return false;
  return !fence.assignee || ticket.assignee === fence.assignee || issue.assignee === fence.assignee;
}

// Split: every work item is merged and has a passing shared run recorded here.
export function mergedComplete(ticket, state, cfg) {
  const items = ticket.work ?? [];
  if (!items.length) return false;
  return items.every((w) => cfg.tracker.statuses.merged.includes(w.status)
    && state.stages.filter((r) => r.subtask === w.key && onShared(r)).at(-1)?.outcome === 'pass');
}

// A passing sign-off after the latest shared run: not repeated (matters when statuses.tested is null and the ticket
// does not move).
const signedOff = (state) => state.stages.findLastIndex((s) => s.stage === 'signoff' && s.outcome === 'pass') > state.stages.findLastIndex(onShared);

// The PR build of one item (a split work item, or a flat ticket).
function prStage({ item, prs, state, cfg, pick, skip, rework }) {
  const pr = prs.find((p) => p.isDraft) ?? prs[0];
  if (!pr) return skip(`no open PR for ${item.key} yet`);
  if (!(cfg.code?.prBuildRepos ?? []).includes(pr.repo)) return skip(`${pr.repo} has no PR build: tested on ${sharedName(cfg)} after the merge`);
  if (ran(state, (s) => s.subtask === item.key && s.sha === pr.headRefOid)) return skip(`commit ${pr.headRefOid.slice(0, 7)} already tested`);
  const earlier = state.stages.filter((s) => s.subtask === item.key && s.env === 'pr' && s.outcome !== 'blocked');
  if (!pr.isDraft && earlier.length) return skip(`the PR left draft after it was tested; ${sharedName(cfg)} confirms the rest`);
  return pick(rework || earlier.at(-1)?.outcome === 'fail' ? 'pr-fix' : 'pr', { subtask: item.key, env: 'pr', pr, late: !pr.isDraft });
}

// A ticket the person named (`test <KEY>`): tested on the shared environment now, inside or outside the fence and
// whatever ran before, since they asked for it. A work item is tested on its own (a rework item re-tests its
// defects); a split tested ticket is tested as a whole. Sign-off and pre-work are never targeted.
export function target({ issue, parent, state, cfg, role }) {
  const ticket = parent ?? issue;
  const { skip, pick } = chooser(cfg, role, ticket);
  const { types, statuses, model, label } = cfg.tracker;
  const flat = model === 'flat';
  if (!issue.unread && !issue.isWork && !types.tested.includes(issue.type)) {
    return skip(`${issue.type} is not tested by this pipeline (${types.tested.join(', ')}${flat ? '' : ' or their work items'})`);
  }
  const subtask = issue.isWork || flat ? issue.key : null;
  const last = state.stages.filter((s) => s.subtask === issue.key && onShared(s) && s.outcome !== 'blocked').at(-1);
  const stage = (types.rework && issue.type === types.rework) || (flat && last?.outcome === 'fail') ? 'shared-fix' : 'shared';
  const { merged, test, tested } = statuses;
  const there = issue.isWork ? merged.includes(issue.status)
    : [test, tested, ...merged].filter(Boolean).includes(issue.status) || (issue.work ?? []).some((w) => merged.includes(w.status));
  const warning = issue.unread ? `${issue.key} was not read (${label} has no adapter): check that its change is on ${sharedName(cfg)}`
    : there ? null : `${issue.key} is ${issue.status}: its change may not be on ${sharedName(cfg)} yet`;
  return pick(stage, {
    subtask, env: 'shared', targeted: true,
    firstTest: !ran(state, (s) => s.env === 'pr' && (!subtask || s.subtask === issue.key)),
    ...(warning ? { warning } : {}),
  });
}

export function decide({ issue, parent, prs = [], state, cfg, role, me = null, reported = {}, event = null }) {
  const ticket = parent ?? issue;
  const { skip, pick } = chooser(cfg, role, ticket);
  const { types, statuses, readyValue, model } = cfg.tracker;
  const { development, merged, test, tested, ignored } = statuses;
  const where = sharedName(cfg);

  // A ticket you reported is followed outside the fence (follow.reported), whatever its refinement state, until you
  // answer no (`track <KEY> no`). You wrote it, so it gets no pre-work and no sign-off here: it is tested when it is
  // ready to test. Only tested-type work counts: a tested ticket, or a work item under one.
  const product = types.tested.includes(ticket.type);
  const yours = cfg.follow?.reported && me && product ? [issue, parent].filter((t) => t?.reporter === me).map((t) => t.key) : [];
  const adopted = !inFence(ticket, issue, cfg);
  if (adopted) {
    if (!yours.length || (cfg.fence.exclude ?? []).includes(ticket.key)) return skip(`outside the fence (fence.by ${cfg.fence.by}, assignee or exclude)`);
    if (yours.every((k) => reported[k] === 'no')) return skip(`you reported ${yours.join(' and ')} and chose not to test it`);
  }
  const rework = Boolean(types.rework) && issue.type === types.rework;

  if (!issue.isWork) {
    if (!types.tested.includes(issue.type)) return skip(`${issue.type} is not tested by this pipeline`);
    // Pre-work: readiness set to readyValue, or the ticket entering its first development status. A ticket already
    // tested (any stage on record) that comes back to development gets none.
    const early = ![test, tested, ...merged].filter(Boolean).includes(issue.status);
    const ready = (readyValue != null && issue.readiness === readyValue) || (development.length > 0 && issue.status === development[0]);
    if (early && ready && !ran(state, () => true)) {
      if (model !== 'flat') return adopted ? skip('you reported it: no pre-work, tested once it is ready to test') : pick('prework');
      // Flat: a machine that does not run pre-work goes on to the PR build of the same ticket.
      if (!adopted && mayRun(cfg, role, 'prework')) return pick('prework');
    }
    return model === 'flat' ? flatStage() : splitTested();
  }

  // Split: a work item.
  if (development.includes(issue.status)) return prStage({ item: issue, prs, state, cfg, pick, skip, rework });
  if (merged.includes(issue.status)) {
    if (ran(state, (s) => s.subtask === issue.key && onShared(s))) return skip(`already confirmed on ${where}`);
    const firstTest = !ran(state, (s) => s.subtask === issue.key && s.env === 'pr');
    return pick(rework ? 'shared-fix' : 'shared', { subtask: issue.key, env: 'shared', firstTest });
  }
  return skip(`work item in ${issue.status}`);

  function splitTested() {
    // Sign-off: in the test status (or, with no test status, anywhere not ignored) once every work item passed.
    const waiting = test ? issue.status === test : !ignored.includes(issue.status);
    if (waiting && mergedComplete(issue, state, cfg)) {
      if (adopted) return skip(`confirmed on ${where}; sign-off belongs to the ticket's own QA`);
      if (signedOff(state)) return skip('already signed off after the latest shared run');
      return pick('signoff');
    }
    // A tested ticket reaching the test status with work items merged and never tested there: one at a time. Any
    // shared record (blocked included) leaves the item to its own events, so a blocked run does not loop.
    const untested = test && issue.status === test && (issue.work ?? []).find((w) => merged.includes(w.status)
      && !state.stages.some((r) => r.subtask === w.key && onShared(r)));
    if (untested) {
      const firstTest = !ran(state, (s) => s.subtask === untested.key && s.env === 'pr');
      return pick(types.rework && untested.type === types.rework ? 'shared-fix' : 'shared', { subtask: untested.key, env: 'shared', firstTest });
    }
    return skip(`nothing to do for a ${issue.type} in ${issue.status}`);
  }

  function flatStage() {
    const key = issue.key;
    if (development.includes(issue.status)) return prStage({ item: issue, prs, state, cfg, pick, skip, rework });
    const atShared = merged.includes(issue.status) || (test != null && issue.status === test);
    if (!atShared) return skip(`nothing to do for a ${issue.type} in ${issue.status}`);
    const env = { subtask: key, env: 'shared' };
    const last = state.stages.filter((s) => s.subtask === key && onShared(s) && s.outcome !== 'blocked').at(-1);
    if (!last) return pick('shared', { ...env, firstTest: !ran(state, (s) => s.subtask === key && s.env === 'pr') });
    if (last.outcome === 'fail') {
      // Back on shared after a failed run: a status change the tracker reported after that run.
      const back = event?.kind === 'status' && event.source !== 'internal' && Boolean(event.status) && Date.parse(event.at) > Date.parse(last.at);
      return back ? pick('shared-fix', { ...env, firstTest: false }) : skip(`failed on ${where}; waits for the fix to come back`);
    }
    const waiting = test ? issue.status === test : merged.includes(issue.status);
    if (!waiting) return skip(`confirmed on ${where}; sign-off waits for ${test}`);
    if (adopted) return skip(`confirmed on ${where}; sign-off belongs to the ticket's own QA`);
    if (signedOff(state)) return skip('already signed off after the latest shared run');
    return pick('signoff');
  }
}
