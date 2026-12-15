'use strict';
const readline = require('node:readline');
const { launch, stopProcess } = require('../process-launcher');
function choices(option) { return (option?.options || []).flatMap(x => x.options ? choices(x) : [x]); }
function selectValue(option, candidates) {
  const wanted = candidates.map(x => String(x).toLowerCase());
  return choices(option).find(x => wanted.includes(String(x.value).toLowerCase()) || wanted.includes(String(x.name).toLowerCase()))?.value;
}
function runAgyAcpTurn({ prompt, cwd, bin = 'agy', options = {}, signal, onEvent = () => {}, onPermission = async () => ({ outcome: 'cancelled' }) }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('작업이 중단되었습니다.'));
    let proc; try { proc = launch(bin, ['acp', '--sandbox'], { cwd, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] }); } catch (err) { reject(err); return; }
    const started = Date.now(), pending = new Map(), tools = new Map(), permissionIds = new Set();
    let nextId = 0, sessionId = options.conversationId || '', text = '', stderr = '', final = null, finished = false, prompting = false, aborted = false, shutdownTimer, terminalError = null;
    onEvent({ type: 'command', command: `${bin} acp --sandbox  [ACP JSON-RPC]`, bin, args: ['acp', '--sandbox'] });
    const send = msg => { if (!proc.stdin.destroyed) proc.stdin.write(JSON.stringify(msg) + '\n'); };
    const finish = (err, result) => { if (finished) return; finished = true; clearTimeout(shutdownTimer); signal?.removeEventListener('abort', abort); for (const p of pending.values()) { clearTimeout(p.timer); p.reject(err || new Error('ACP 연결이 종료되었습니다.')); } pending.clear(); err ? reject(err) : resolve(result); };
    const rpc = (method, params, timeout = 15000) => new Promise((res, rej) => {
      const id = ++nextId, timer = timeout ? setTimeout(() => { pending.delete(id); rej(new Error(`AGY ACP 응답 시간 초과 (${method}). CLI 버전·로그인을 확인해 주세요.`)); }, timeout) : null;
      pending.set(id, { resolve: res, reject: rej, timer }); send({ jsonrpc: '2.0', id, method, params });
    });
    const abort = () => { aborted = true; for (const id of permissionIds) send({ jsonrpc: '2.0', id, result: { outcome: { outcome: 'cancelled' } } }); permissionIds.clear(); if (sessionId) send({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } }); stopProcess(proc); };
    signal?.addEventListener('abort', abort, { once: true });
    proc.stdin.on('error', err => { if (!final && !aborted) { terminalError = err; stopProcess(proc); } });
    proc.stderr.setEncoding('utf8'); proc.stderr.on('data', part => { stderr = (stderr + part).slice(-64000); onEvent({ type: 'log', stream: 'stderr', text: part }); });
    proc.on('error', err => finish(new Error(`AGY ACP 연결 실패: ${err.message}`)));
    proc.on('close', () => {
      if (aborted) finish(new Error('사용자에 의해 작업이 중단되었습니다.'));
      else if (terminalError) finish(terminalError);
      else if (final) finish(null, final);
      else finish(new Error(stderr.trim() || 'AGY ACP 연결이 결과 없이 종료되었습니다. agy acp 지원 버전과 로그인을 확인해 주세요.'));
    });
    const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
    rl.on('line', line => {
      let msg; try { msg = JSON.parse(line); } catch { onEvent({ type: 'log', stream: 'stdout', text: line }); return; }
      if (msg.method === 'session/request_permission' && msg.id != null) {
        permissionIds.add(msg.id);
        const req = msg.params || {}, tool = { ...(tools.get(req.toolCall?.toolCallId) || {}), ...req.toolCall };
        (async () => {
          let outcome = { outcome: 'cancelled' };
          if (req.sessionId !== sessionId || signal?.aborted) return outcome;
          if (options.readOnly && (['edit', 'delete', 'move', 'switch_mode'].includes(tool.kind) || /write|edit|delete|remove|move|patch|switch.mode/i.test(tool.name || ''))) {
            onEvent({ type: 'log', stream: 'stderr', text: 'Permission denied by Studio: 상의 모드에서는 파일 수정·삭제·이동 또는 실행 모드 변경을 허용하지 않습니다. 만들기 모드로 전환해 주세요.' });
            const deny = (req.options || []).find(x => x.kind === 'reject_once');
            return deny ? { outcome: 'selected', optionId: deny.optionId } : outcome;
          }
          // Only per-operation choices are exposed. Never grant a permanent allow rule.
          const available = (req.options || []).filter(x => ['allow_once', 'reject_once'].includes(x.kind));
          outcome = await onPermission({ sessionId, toolCall: tool, options: available, readOnly: !!options.readOnly });
          if (signal?.aborted) return { outcome: 'cancelled' };
          const selected = available.find(x => x.optionId === outcome?.optionId);
          if (outcome?.outcome !== 'selected' || !selected) { onEvent({ type: 'log', stream: 'stderr', text: 'Permission denied by user: 권한 요청이 거절되었습니다.' }); return { outcome: 'cancelled' }; }
          if (selected.kind === 'reject_once') onEvent({ type: 'log', stream: 'stderr', text: 'Permission denied by user: 요청한 도구 실행을 사용자가 거부했습니다.' });
          return outcome;
        })().then(outcome => { if (permissionIds.delete(msg.id)) send({ jsonrpc: '2.0', id: msg.id, result: { outcome } }); }).catch(err => { onEvent({ type: 'log', stream: 'stderr', text: err.message }); if (permissionIds.delete(msg.id)) send({ jsonrpc: '2.0', id: msg.id, result: { outcome: { outcome: 'cancelled' } } }); });
        return;
      }
      if (msg.method === 'session/update' && msg.params?.sessionId === sessionId && prompting) {
        const u = msg.params.update || {};
        if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text') { text += u.content.text; onEvent({ type: 'delta', text: u.content.text }); }
        else if (u.sessionUpdate === 'agent_thought_chunk') onEvent({ type: 'activity', state: 'thinking', label: '모델이 내용을 분석 중' });
        else if (['tool_call', 'tool_call_update'].includes(u.sessionUpdate)) {
          const tool = { ...(tools.get(u.toolCallId) || {}), ...u }; tools.set(u.toolCallId, tool);
          const state = tool.status === 'completed' ? 'DONE' : tool.status === 'failed' ? 'ERROR' : tool.status === 'pending' ? 'PENDING' : 'ACTIVE';
          onEvent({ type: 'tool', toolId: tool.toolCallId, toolName: tool.name || tool.kind || tool.title || 'tool', state, parameters: tool.rawInput || {}, output: tool.rawOutput || (tool.content || []).map(c => c.content?.text || '').join('\n'), error: state === 'ERROR' ? tool.rawOutput || '도구 실행 실패' : null });
        }
        return;
      }
      if (msg.id != null && !msg.method) {
        const p = pending.get(msg.id); if (!p) return; pending.delete(msg.id); clearTimeout(p.timer);
        msg.error ? p.reject(new Error(msg.error.message || 'ACP 요청 실패')) : p.resolve(msg.result || {});
      } else if (msg.id != null && msg.method) send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Client capability not advertised: ' + msg.method } });
    });
    (async () => {
      const init = await rpc('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'agent_studio', title: 'AI 교배기', version: '1.6.2' } });
      if (init.protocolVersion !== 1) throw new Error('이 AGY 버전의 ACP 프로토콜을 지원하지 않습니다.');
      let session;
      if (sessionId) {
        if (!init.agentCapabilities?.loadSession) throw new Error('이 AGY 버전은 대화 재개를 지원하지 않습니다. 컨텍스트에서 인계 메모로 새 세션을 시작해 주세요.');
        session = await rpc('session/load', { sessionId, cwd, mcpServers: [] });
      } else { session = await rpc('session/new', { cwd, mcpServers: [] }); sessionId = session.sessionId; }
      if (!sessionId) throw new Error('AGY ACP 세션 ID를 받지 못했습니다.');
      onEvent({ type: 'session', sessionId });
      let config = session.configOptions || [];
      const configure = async (id, value) => { const result = await rpc('session/set_config_option', { sessionId, configId: id, value }); if (result.configOptions) config = result.configOptions; };
      const model = config.find(x => x.id === 'model' || x.category === 'model');
      if (options.model) {
        const selected = selectValue(model, [options.model]);
        if (selected === undefined) throw new Error('AGY가 제공한 모델 목록에서 지정한 모델 ID를 찾지 못했습니다: ' + options.model);
        await configure(model.id, selected);
      }
      const effort = config.find(x => x.id === 'thought_level' || x.id === 'thinking_level' || x.id === 'effort' || x.category === 'thought_level');
      if (effort && options.effort) {
        const selected = selectValue(effort, [options.effort, ({ low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra', max: 'Max' })[options.effort]]);
        if (selected === undefined) throw new Error('선택한 AGY 모델에서 이 추론 강도를 제공하지 않습니다.');
        await configure(effort.id, selected);
      }
      const mode = config.find(x => x.id === 'mode' || x.category === 'mode');
      if (mode) {
        const selected = selectValue(mode, options.readOnly ? ['plan'] : ['auto']);
        const fallback = !options.readOnly ? selectValue(mode, ['default']) : undefined;
        if (selected === undefined && fallback === undefined) throw new Error('이 AGY 버전에서 요청한 상의·만들기 실행 모드를 사용할 수 없습니다.');
        await configure(mode.id, selected === undefined ? fallback : selected);
      } else {
        const modes = session.modes?.availableModes || [];
        const selected = modes.find(m => m.id === (options.readOnly ? 'plan' : 'auto')) || (!options.readOnly && modes.find(m => m.id === 'default'));
        if (!selected) throw new Error('AGY ACP가 실행 모드 정보를 제공하지 않았습니다. CLI 버전을 확인해 주세요.');
        await rpc('session/set_mode', { sessionId, modeId: selected.id });
      }
      prompting = true;
      const result = await rpc('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] }, 0);
      if (signal?.aborted || result.stopReason === 'cancelled') throw new Error('작업이 중단되었습니다.');
      if (result.stopReason !== 'end_turn') { const err = new Error('AGY가 정상 답변 종료 전에 멈췄습니다: ' + (result.stopReason || '종료 이유 없음')); err.studioStatus = 'incomplete'; throw err; }
      final = { agent: 'agy', sessionId, text, status: 'SUCCESS', usage: result.usage || null, durationSeconds: (Date.now() - started) / 1000, command: `${bin} acp --sandbox`, stderr };
      onEvent({ type: 'activity', state: 'finishing', label: 'AGY 답변 수신 · 연결 정리 중' });
      proc.stdin.end(); shutdownTimer = setTimeout(() => stopProcess(proc), 1500); shutdownTimer.unref();
    })().catch(err => { terminalError = err; stopProcess(proc); });
  });
}
module.exports = { runAgyAcpTurn, selectValue };
