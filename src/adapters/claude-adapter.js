'use strict';
const { launch, stopProcess } = require('../process-launcher');
const readline = require('node:readline');
const http = require('node:http');
const crypto = require('node:crypto');
const path = require('node:path');

function buildClaudeArgs(options = {}) {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--disable-slash-commands', '--permission-mode', options.readOnly ? 'plan' : 'default', '--tools', options.readOnly ? 'Read,Glob,Grep' : 'Read,Glob,Grep,Bash,Edit,Write,NotebookEdit'];
  if (options.model) args.push('--model', options.model);
  if (options.effort) args.push('--effort', options.effort);
  if (options.sessionId) args.push('--resume', options.sessionId);
  if (options.mcpConfig) args.push('--strict-mcp-config', '--mcp-config', options.mcpConfig, '--permission-prompt-tool', 'mcp__studio_permissions__approve');
  else args.push('--strict-mcp-config');
  return args;
}
async function runClaudeTurn({ prompt, cwd, bin = 'claude', options = {}, signal, onEvent = () => {}, onPermission = async () => ({ outcome: 'cancelled' }) }) {
  if (signal?.aborted) throw new Error('작업이 중단되었습니다.');
  const token = crypto.randomBytes(32).toString('hex');
  const sockets = new Set();
  const host = http.createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/permission' || req.headers.authorization !== 'Bearer ' + token) { res.writeHead(403); res.end(); return; }
    let raw = ''; try {
      for await (const chunk of req) { raw += chunk; if (raw.length > 262144) throw new Error('권한 요청이 너무 큽니다.'); }
      const request = JSON.parse(raw);
      let allow = false;
      // Read-only runs expose only file-reading tools, and cannot approve shell/edit requests.
      if (!options.readOnly && !signal?.aborted) {
        const decision = await onPermission({ readOnly: false, toolCall: { title: request.tool_name, name: request.tool_name, rawInput: request.input }, options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }] });
        allow = decision.outcome === 'selected' && decision.optionId === 'allow';
      }
      res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(allow ? { behavior: 'allow', updatedInput: request.input } : { behavior: 'deny', message: '사용자가 허용하지 않았거나 상의 모드에서 사용할 수 없는 도구입니다.' }));
    } catch { if (!res.destroyed) { res.writeHead(400); res.end('{}'); } }
  });
  host.on('connection', socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise((resolve, reject) => { host.once('error', reject); host.listen(0, '127.0.0.1', resolve); });
  const mcpConfig = JSON.stringify({ mcpServers: { studio_permissions: { command: process.execPath, args: [path.join(__dirname, 'claude-permission-mcp.js'), `http://127.0.0.1:${host.address().port}/permission`, token] } } });
  const args = buildClaudeArgs({ ...options, mcpConfig });
  // Configuration contains a short-lived secret: only show the non-sensitive command preview.
  const command = bin + ' -p --output-format stream-json [프로젝트별 권한 연동] < stdin';
  try {
    return await new Promise((resolve, reject) => {
      let proc; try { proc = launch(bin, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true }); } catch (err) { reject(err); return; }
      let sessionId = options.sessionId || '', result, stderr = '', text = '', done = false;
      const finish = (err, data) => { if (done) return; done = true; signal?.removeEventListener('abort', abort); err ? reject(err) : resolve(data); };
      const abort = () => stopProcess(proc);
      signal?.addEventListener('abort', abort, { once: true }); if (signal?.aborted) abort();
      onEvent({ type: 'command', command });
      const started = Date.now(), tools = new Map();
      const rl = readline.createInterface({ input: proc.stdout });
      rl.on('line', line => {
        let x; try { x = JSON.parse(line); } catch { onEvent({ type: 'log', stream: 'stdout', text: line }); return; }
        if (x.session_id && x.session_id !== sessionId) { sessionId = x.session_id; onEvent({ type: 'session', sessionId }); }
        if (x.parent_tool_use_id) return;
        if (x.type === 'stream_event') {
          if (x.event?.delta?.type === 'text_delta') { const delta = x.event.delta.text || ''; text += delta; onEvent({ type: 'delta', text: delta }); }
          else onEvent({ type: 'activity', state: 'thinking', label: 'Claude Code 처리 중' });
        }
        if (x.type === 'assistant') for (const block of x.message?.content || []) {
          if (block.type === 'tool_use') { tools.set(block.id, block); onEvent({ type: 'tool', state: 'ACTIVE', toolId: block.id, toolName: block.name, parameters: block.input }); }
        }
        if (x.type === 'user') for (const block of x.message?.content || []) {
          if (block.type === 'tool_result') { const tool = tools.get(block.tool_use_id); onEvent({ type: 'tool', state: 'DONE', toolId: block.tool_use_id, toolName: tool?.name || '도구', parameters: tool?.input, output: typeof block.content === 'string' ? block.content : JSON.stringify(block.content), error: block.is_error ? '도구 실행 실패' : null }); }
        }
        if (x.type === 'result') { result = x; onEvent({ type: 'activity', state: 'finishing', label: 'Claude Code 실행 종료 확인 중' }); }
        if (x.type === 'system' && x.subtype === 'permission_denied') onEvent({ type: 'log', stream: 'stderr', text: 'permission denied: ' + JSON.stringify(x) });
      });
      proc.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-64000); onEvent({ type: 'log', stream: 'stderr', text: String(chunk) }); });
      proc.stdin.on('error', err => { if (!signal?.aborted) { stopProcess(proc); finish(err); } });
      proc.on('error', err => finish(new Error('Claude Code 연결 실패: ' + err.message)));
      proc.on('close', code => {
        rl.close();
        if (signal?.aborted) return finish(new Error('작업이 중단되었습니다.'));
        if (code !== 0 || !result || result.is_error) return finish(new Error(result?.errors?.join('\n') || stderr || (!result ? 'Claude Code에서 완료 결과를 받지 못했습니다.' : 'Claude Code 실행 실패')));
        if (result.permission_denials?.length) onEvent({ type: 'log', stream: 'stderr', text: 'permission denied: ' + JSON.stringify(result.permission_denials) });
        finish(null, { agent: 'claude', sessionId, text: result.result || text, usage: result.usage, durationSeconds: (Date.now() - started) / 1000, command });
      });
      proc.stdin.end(prompt);
    });
  } finally { for (const socket of sockets) socket.destroy(); host.close(); }
}
module.exports = { buildClaudeArgs, runClaudeTurn };
