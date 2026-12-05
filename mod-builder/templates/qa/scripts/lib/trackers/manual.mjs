// The manual tracker (tracker.kind "manual"): this mod has no adapter that reads or writes the tracker. Nothing is
// polled from it; a ticket is claimed only when the person names it (`test <KEY>`), and everything on the tracker
// (reading tickets, comments, attachments, moves) is done by the person through the tracker's connector.
export const noAdapter = (cfg, what) => `${cfg.tracker.label} has no adapter in this mod (tracker.kind manual): ${what} through the ${cfg.tracker.label} connector.`;

export function open(cfg) {
  const refuse = (what) => async () => { throw new Error(noAdapter(cfg, what)); };
  return {
    kind: 'manual',
    reads: false,
    myself: async () => ({ id: cfg.fence.tester ?? null, name: null }),
    // A ticket that was not read: the targeted claim says so instead of guessing its type or status.
    read: async (key) => ({ key, unread: true, summary: null, type: null, isWork: false, status: null, parent: null, work: [] }),
    reported: refuse('list the open tickets you reported'),
    attach: refuse('attach the files to the ticket'),
  };
}
