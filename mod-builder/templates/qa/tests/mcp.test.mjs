import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mcpServerStatus, mcpServers, trackerServers } from '../scripts/lib/mcp.mjs';

const list = `Checking MCP server health…

claude.ai Google Docs: https://docs.example/mcp - ✔ Connected
claude.ai Atlassian MCP: https://mcp.atlassian.example/v2/mcp - ! Needs authentication
claude.ai Linear: https://mcp.linear.example/mcp - ✗ Failed to connect
local: node ./server.mjs --port 3000 - ⏸ Pending approval
`;

test('claude mcp list is read into names, statuses and whether each is connected', () => {
  assert.deepEqual(mcpServers(list), [
    { name: 'claude.ai Google Docs', status: 'Connected', connected: true },
    { name: 'claude.ai Atlassian MCP', status: 'Needs authentication', connected: false },
    { name: 'claude.ai Linear', status: 'Failed to connect', connected: false },
    { name: 'local', status: 'Pending approval', connected: false },
  ]);
});

test('the tracker\'s servers are the ones matching tracker.connector', () => {
  assert.deepEqual(trackerServers(mcpServers(list), 'atlassian').map((s) => s.name), ['claude.ai Atlassian MCP']);
  assert.deepEqual(trackerServers(mcpServers(list), 'linear').map((s) => s.name), ['claude.ai Linear']);
  assert.deepEqual(trackerServers(mcpServers(list), null), []);
  assert.deepEqual(trackerServers(mcpServers('No MCP servers configured.'), 'atlassian'), []);
});

test('claude mcp get is read the same way', () => {
  assert.deepEqual(mcpServerStatus('x:\n  Scope: claude.ai config\n  Status: ✔ Connected\n'), { status: 'Connected', connected: true });
  assert.deepEqual(mcpServerStatus('x:\n  Status: ! Needs authentication'), { status: 'Needs authentication', connected: false });
  assert.equal(mcpServerStatus('').connected, false);
});
