// Receives the tracker's automation web request. Bound to localhost; a tunnel exposes it. A wrong path or token
// gets a bodyless 404.
import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';

const KEY = /^[A-Z][A-Z0-9]+-\d+$/;
const same = (a, b) => typeof a === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const text = (v) => typeof v === 'string' && v.length <= 64 && !/[\r\n]/.test(v);

export function validEvent(body, key = KEY) {
  if (!body || typeof body !== 'object' || !key.test(body.key ?? '') || !text(body.status)) return null;
  const parent = key.test(body.parent ?? '') ? body.parent : null;
  return { key: body.key, status: body.status, type: text(body.type) ? body.type : null, parent };
}

export function listen({ port, path, token, key = KEY, onEvent, onError = () => {} }) {
  if (!path || !token) throw new Error('__MOD_ENV___WEBHOOK_PATH and __MOD_ENV___WEBHOOK_TOKEN must both be set to run the webhook listener.');
  const server = createServer((req, res) => {
    const deny = () => { res.writeHead(404).end(); };
    if (req.method !== 'POST' || req.url !== `/${path}` || !same(req.headers['x-qa-token'], token)) return deny();
    let size = 0;
    const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > 8192) { req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      let event;
      try { event = validEvent(JSON.parse(Buffer.concat(chunks).toString('utf8')), key); } catch { event = null; }
      if (!event) return deny();
      try { onEvent(event); res.writeHead(204).end(); } catch (err) { onError(err); res.writeHead(500).end(); }
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}
