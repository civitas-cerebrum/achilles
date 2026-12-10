// A mod's prompt starts a turn once the session is idle. A hook the session is waiting on (the typed
// command, a tool call) that awaits such a prompt never returns, and the command is reported as
// unanswered. These tests hold the templates to the two safe forms: consent in the command's own hook,
// and no awaited prompt in code that a command or a tool call reaches.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEMPLATES = join(dirname(fileURLToPath(import.meta.url)), '..', 'templates');
const dev = readFileSync(join(TEMPLATES, 'dev/hooks/register.tsx'), 'utf8');
const qa = readFileSync(join(TEMPLATES, 'qa/hooks/register.ts'), 'utf8');

/** The source of one top-level function, or of the hook registered with `opener`, up to its closing line. */
function block(source, opener, closer) {
  const start = source.indexOf(opener);
  assert.notEqual(start, -1, `not found: ${opener}`);
  const end = source.indexOf(closer, start);
  assert.notEqual(end, -1, `no end for: ${opener}`);
  return source.slice(start, end);
}
const submits = text => text.split('\n').filter(line => line.includes('$.prompt.submit('));

test('the developer mod: every prompt its command submits carries consent', () => {
  const hook = block(dev, "on('command.run'", '\n  })');
  const lines = submits(hook);
  assert.ok(lines.length >= 2, 'the setup and handover forms submit a prompt');
  for (const line of lines) assert.match(line, /consent: `Typed \/\$\{COMMAND\}/, line.trim().slice(0, 80));
});

test('the developer mod: following reported tickets never awaits a prompt', () => {
  const follow = block(dev, 'async function follow(', '\n}\n');
  assert.doesNotMatch(follow, /\$\.prompt\.submit\(/, 'follow() queues its prompts');
  assert.match(follow, /queue\(\$, askPrompt/);
  assert.match(follow, /queue\(\$, offerPrompt/);
  assert.match(block(dev, 'function queue(', '\n}\n'), /void \$\.prompt\.submit\(\{ text \}\)\.catch/);
});

test('the QA mod: the test command and its tool queue the claim prompt without awaiting it', () => {
  const testTicket = block(qa, 'async function testTicket(', '\n}\n');
  for (const line of submits(testTicket)) assert.match(line, /^\s*void \$\.prompt\.submit\(/, line.trim().slice(0, 80));
  assert.equal(submits(testTicket).length, 1);
});
