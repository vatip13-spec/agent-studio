'use strict';
// Private, per-turn MCP permission host. Never reads or changes CLI credential files.
const readline = require('node:readline');
const http = require('node:http');
const [endpoint, token] = process.argv.slice(2);
const send = x => process.stdout.write(JSON.stringify(x) + '\n');
readline.createInterface({ input: process.stdin }).on('line', async line => {
  let msg; try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined) return;
  let result;
  if (msg.method === 'initialize') result = { protocolVersion: msg.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'studio-permissions', version: '1.6.2' } };
  else if (msg.method === 'ping') result = {};
  else if (msg.method === 'tools/list') result = { tools: [{ name: 'approve', description: 'Ask the user in AI 교배기 for permission to run this tool.', inputSchema: { type: 'object', properties: { tool_name: { type: 'string' }, input: { type: 'object', additionalProperties: true }, tool_use_id: { type: 'string' } }, required: ['tool_name', 'input'] } }] };
  else if (msg.method === 'tools/call' && msg.params?.name === 'approve') {
    const decision = await new Promise(resolve => {
      const req = http.request(endpoint, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' } }, res => { let raw = ''; res.on('data', x => raw += x); res.on('end', () => { try { resolve(JSON.parse(raw)); } catch { resolve({ behavior: 'deny', message: 'Permission host unavailable' }); } }); });
      req.on('error', () => resolve({ behavior: 'deny', message: 'Permission host disconnected' }));
      req.end(JSON.stringify(msg.params.arguments));
    });
    result = { content: [{ type: 'text', text: JSON.stringify(decision) }] };
  } else { send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } }); return; }
  send({ jsonrpc: '2.0', id: msg.id, result });
});
