// Picks the tracker adapter by cfg.tracker.kind. Each adapter's open(cfg) returns:
//   kind, reads (false: nothing can be read from the tracker), myself() → { id, name }, read(key) → ticket,
//   reported() → tickets, attach(key, files); and when reads: get, search, fenced(me), children(keys), column(),
//   updatedSince(iso) → keys, comments(key, max) → { id, authorId, author, created, parentId, text, mentions }.
// A ticket: { key, summary, type, isWork, status, parent, parentType, assignee, reporter, tester, team, readiness,
//   work: [{ key, status, type }] }, plus unread: true when the adapter could not read it.
import * as jira from './trackers/jira.mjs';
import * as manual from './trackers/manual.mjs';

const ADAPTERS = { jira, manual };

export function openTracker(cfg, fetchImpl) {
  const adapter = ADAPTERS[cfg.tracker.kind];
  if (!adapter) throw new Error(`tracker.kind "${cfg.tracker.kind}" has no adapter; use one of ${Object.keys(ADAPTERS).join(', ')}.`);
  return adapter.open(cfg, fetchImpl);
}
