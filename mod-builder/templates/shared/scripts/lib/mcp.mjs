// Reads `claude mcp list`, which prints one "<name>: <url or command> - <status>" line per server
// (✔ Connected, ! Needs authentication, ✗ Failed to connect, ⏸ Pending approval).
const state = (raw) => {
  const status = raw.replace(/^[^A-Za-z]+/, '').trim();
  return { status, connected: /^Connected\b/i.test(status) };
};

export function mcpServers(text) {
  return text.split('\n').flatMap((line) => {
    const m = /^(.+?): .+ - (.+)$/.exec(line.trim());
    if (!m) return [];
    return [{ name: m[1], ...state(m[2]) }];
  });
}

// The servers that reach the tracker: names matching tracker.connector (case-insensitive). None when it is null.
export const trackerServers = (servers, connector) => (connector ? servers.filter((s) => new RegExp(connector, 'i').test(s.name)) : []);

// Reads `claude mcp get <name>`, whose "Status:" line carries the same states.
export const mcpServerStatus = (text) => state(/Status:\s*(.+)/.exec(text)?.[1] ?? 'unknown');
