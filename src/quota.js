'use strict';
const { launch, capture, stopProcess } = require('./process-launcher');
const readline = require('node:readline');

function codexQuota(bin) {
  return new Promise((resolve, reject) => {
    let proc;
    try { proc = launch(bin, ['app-server'], { detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (err) { reject(err); return; }
    let done = false, stderr = '';
    const timer = setTimeout(() => finish(new Error('Codex 사용량 조회 시간이 초과되었습니다.')), 12000);
    const finish = (err, value) => {
      if (done) return; done = true; clearTimeout(timer); stopProcess(proc); rl.close();
      err ? reject(err) : resolve(value);
    };
    const send = x => { if (!proc.stdin.destroyed) proc.stdin.write(JSON.stringify(x) + '\n'); };
    const rl = readline.createInterface({ input: proc.stdout });
    proc.stderr.on('data', x => { stderr = (stderr + x).slice(-4000); });
    proc.stdin.on('error', err => finish(err));
    proc.on('error', err => finish(err));
    proc.on('close', () => finish(new Error(stderr || '사용량을 받기 전에 Codex 연결이 종료되었습니다.')));
    rl.on('line', line => {
      let msg; try { msg = JSON.parse(line); } catch { return; }
      if (msg.error && (msg.id === 1 || msg.id === 2)) return finish(new Error(msg.error.message || '사용량 조회 실패'));
      if (msg.id === 1) {
        send({ method: 'initialized' });
        send({ id: 2, method: 'account/rateLimits/read' });
      } else if (msg.id === 2) finish(null, msg.result);
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'agent_studio', title: 'AI 교배기', version: '1.6.2' } } });
  });
}
async function getQuotas(settings) {
  const checkedAt = new Date().toISOString();
  const agents = settings.enabledAgents || ['agy', 'codex'];
  const sources = await Promise.allSettled(agents.map(async agent => {
    if (agent === 'claude') throw new Error('Claude Code 비대화형 실행에서 구독 잔여량을 조회하는 공식 명령을 연결하지 않았습니다. 설정에서 잔여량·초기화 예정 시각을 입력할 수 있습니다.');
    if (agent === 'codex') return codexQuota(settings.codexPath || 'codex');
    return capture(settings.agyPath || 'agy', ['usage', '--json']).then(text => {
      try { return JSON.parse(text); } catch { throw new Error('Antigravity가 사용량 JSON을 반환하지 않았습니다.'); }
    });
  }));
  return Object.fromEntries(sources.map((result, i) => [agents[i], result.status === 'fulfilled'
    ? { ok: true, checkedAt, data: result.value }
    : { ok: false, checkedAt, error: result.reason.message }]));
}
module.exports = { getQuotas, codexQuota };
