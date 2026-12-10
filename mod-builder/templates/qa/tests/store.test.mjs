import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { store } from '../scripts/lib/store.mjs';

test('the store keeps the inbox, cursor, claim, ticket state and answers', () => {
  const st = store(join(mkdtempSync(join(tmpdir(), 'qa-store-')), 'state'));
  const e = st.append({ source: 'manual', kind: 'status', key: 'ACM-1' });
  assert.ok(e.id && e.at);
  assert.deepEqual(st.events().map((x) => x.key), ['ACM-1']);
  assert.equal(st.cursor(), 0);
  st.setCursor(1);
  assert.equal(st.cursor(), 1);
  assert.equal(st.current(), null);
  st.setCurrent({ stage: 'shared', ticket: 'ACM-1' });
  assert.equal(st.current().stage, 'shared');
  st.clearCurrent();
  assert.equal(st.current(), null);
  assert.deepEqual(st.ticket('ACM-1'), { ticket: 'ACM-1', stages: [], fixed: [], answered: [], writes: [] });
  assert.deepEqual(st.watch(), { statuses: {}, heads: {} });
  st.setReported('ACM-3', 'no');
  assert.deepEqual(st.reported(), { 'ACM-3': 'no' });
  st.setHeadsup('e1', 't');
  assert.deepEqual(st.headsups(), { e1: 't' });
});

test('written tickets: the ones posted on, plus any ticket a write created or pointed at', () => {
  const st = store(mkdtempSync(join(tmpdir(), 'qa-store-')));
  st.saveTicket({ ticket: 'ACM-1', stages: [], fixed: [], answered: [], writes: [{ what: 'filed rework ACM-7', where: 'https://acme.example/browse/ACM-8' }] });
  st.saveTicket({ ticket: 'ACM-2', stages: [], fixed: [], answered: [], writes: [] });
  assert.deepEqual(st.written(), ['ACM-1', 'ACM-8', 'ACM-7']);
});
