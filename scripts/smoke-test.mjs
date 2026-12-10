/* Smoke test: starts the server over stdio and exercises both tools. */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const client = new Client({ name: 'smoke-test', version: '1' });
await client.connect(
  new StdioClientTransport({ command: process.execPath, args: [join(root, 'src', 'index.js')], cwd: root })
);
console.log('handshake OK');

const { tools } = await client.listTools();
console.log('tools:', tools.map((t) => t.name).join(', '));
for (const t of tools) {
  console.log('  -', t.name, '| params:', Object.keys(t.inputSchema?.properties ?? {}).join(', ') || '(none)');
}

console.log('\n--- get_rate_limit_history ---');
const h = await client.callTool({ name: 'get_rate_limit_history', arguments: { since_days: 60, limit: 5 } });
console.log(h.content[0].text.slice(0, 1000));

console.log('\n--- get_usage_limits ---');
const u = await client.callTool({ name: 'get_usage_limits', arguments: {} });
console.log('isError:', Boolean(u.isError));
console.log(u.content[0].text.slice(0, 600));

await client.close();
