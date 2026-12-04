// The pipeline's files under <workspace>/.achilles/__MOD__/:
//   inbox.jsonl     events from the webhook, the poll and the developer hook (hints, never facts)
//   cursor.json     how far the consumer has read the inbox
//   current.json    the one stage run in flight on this machine
//   watch.json      the poll's last view of statuses and PR heads, and its heartbeat
//   tickets/<KEY>.json  per ticket: stages run, defects fixed, questions answered, writes made
//   log.jsonl       every decision, skipped or run
//   reported.json   your answer per ticket you reported: yes (test it) or no
//   headsups.json   the notices (heads-up, reply, PR) already shown, by event id
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

export function store(dir) {
  mkdirSync(join(dir, 'tickets'), { recursive: true });
  const at = (name) => join(dir, name);
  const read = (name, fallback) => (existsSync(at(name)) ? JSON.parse(readFileSync(at(name), 'utf8')) : fallback);
  const write = (name, value) => {
    writeFileSync(`${at(name)}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
    renameSync(`${at(name)}.tmp`, at(name));
  };
  const lines = (name) => (existsSync(at(name)) ? readFileSync(at(name), 'utf8').split('\n').filter(Boolean) : []);

  return {
    append(event) {
      const e = { id: randomUUID(), at: new Date().toISOString(), ...event };
      appendFileSync(at('inbox.jsonl'), `${JSON.stringify(e)}\n`);
      return e;
    },
    events: () => lines('inbox.jsonl').flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } }),
    cursor: () => read('cursor.json', { offset: 0 }).offset,
    setCursor: (offset) => write('cursor.json', { offset }),
    log: (entry) => appendFileSync(at('log.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`),
    current: () => read('current.json', null),
    setCurrent: (value) => write('current.json', value),
    clearCurrent: () => rmSync(at('current.json'), { force: true }),
    watch: () => read('watch.json', { statuses: {}, heads: {} }),
    setWatch: (value) => write('watch.json', value),
    ticket: (key) => read(`tickets/${key}.json`, { ticket: key, stages: [], fixed: [], answered: [], writes: [] }),
    // Tickets this pipeline has posted on or filed: their replies are watched.
    written: () => readdirSync(at('tickets')).filter((f) => f.endsWith('.json'))
      .map((f) => read(`tickets/${f}`, { writes: [] })).filter((t) => t.writes?.length)
      // the ticket written on, plus any ticket a write created or pointed at (a filed ticket is recorded on its parent)
      .flatMap((t) => [t.ticket, ...t.writes.flatMap((w) => [...`${w.where ?? ''} ${w.what ?? ''}`.matchAll(/\b[A-Z][A-Z0-9]+-\d+\b/g)].map((m) => m[0]))])
      .filter((k, i, all) => all.indexOf(k) === i),
    saveTicket: (state) => write(`tickets/${state.ticket}.json`, state),
    reported: () => read('reported.json', {}),
    setReported: (key, answer) => write('reported.json', { ...read('reported.json', {}), [key]: answer }),
    headsups: () => read('headsups.json', {}),
    setHeadsup: (id, at) => write('headsups.json', { ...read('headsups.json', {}), [id]: at }),
  };
}
