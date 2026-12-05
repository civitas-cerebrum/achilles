// The fixture team's config for tests: a fictional project (ACM on acme.example). Tests never read the mod's own
// config/pipeline.json, which differs per team.
import { readFileSync } from 'node:fs';
import { configFrom } from '../../scripts/lib/config.mjs';

export const fixtureDir = new URL('.', import.meta.url).pathname;
export const pipeline = JSON.parse(readFileSync(new URL('./pipeline.json', import.meta.url)));
export const grants = JSON.parse(readFileSync(new URL('./grants.json', import.meta.url)));
export const QA = 'user-qa';

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
export const merge = (a, b) => (isObj(a) && isObj(b) ? Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((k) => [k, k in b ? merge(a[k], b[k]) : a[k]])) : b);

// The fixture config with `over` merged in, loaded as a machine with `env` would load it.
export function config(over = {}, env = {}) {
  return configFrom(merge(pipeline, over), grants, { __MOD_ENV___WORKSPACE: '/tmp/ws', __MOD_ENV___TESTER: QA, ...env });
}
