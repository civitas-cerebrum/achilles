import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listen, validEvent } from '../scripts/lib/listener.mjs';

test('the listener accepts only the right path, token and shape', async () => {
  const got = [];
  const server = await listen({ port: 0, path: 'secret-path', token: 'tok', onEvent: (e) => got.push(e) });
  const url = `http://127.0.0.1:${server.address().port}`;
  const post = (path, token, body) => fetch(url + path, { method: 'POST', headers: { 'x-qa-token': token, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const ok = { key: 'ACM-1', status: 'Merged', type: 'Task', parent: 'ACM-0' };
    assert.equal((await post('/secret-path', 'tok', ok)).status, 204);
    assert.equal((await post('/wrong', 'tok', ok)).status, 404);
    assert.equal((await post('/secret-path', 'bad', ok)).status, 404);
    assert.equal((await post('/secret-path', 'tok', { key: 'rm -rf', status: 'x' })).status, 404);
    assert.deepEqual(got, [ok]);
  } finally {
    server.close();
  }
});

test('event validation drops anything off-shape, with the configured key pattern', () => {
  assert.equal(validEvent({ key: 'ACM-1', status: 'a\nb' }), null);
  assert.deepEqual(validEvent({ key: 'ACM-1', status: 'Open', parent: '{{issue.parent.key}}' }), { key: 'ACM-1', status: 'Open', type: null, parent: null });
  assert.deepEqual(validEvent({ key: 'web-42', status: 'Open' }, /^[a-z]+-\d+$/), { key: 'web-42', status: 'Open', type: null, parent: null });
  assert.throws(() => listen({ port: 0, path: '', token: 'x' }), /__MOD_ENV___WEBHOOK_PATH/);
});
