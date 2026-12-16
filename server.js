'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { Studio, browse } = require('./src/studio');
const { inspectEnvironment } = require('./src/env-check');
const { ModelCatalog } = require('./src/model-catalog');
const modelCatalog = new ModelCatalog();
const { getQuotas } = require('./src/quota');
const { getWorkspaceGitInfo } = require('./src/git-utils');
const projectGit = require('./src/project-git');
const { createDirectory } = require('./src/file-browser');
const { discoverTailscale, NetworkAccess, networkEnvironment } = require('./src/network-access');
const HOST = '127.0.0.1', PORT = Number(process.env.PORT) || 4318;
const access = new NetworkAccess(PORT);
const listeners = [];
const PUBLIC = path.join(__dirname, 'public');
const studio = new Studio();
const clients = new Set();
studio.on('change', evt => { for (const res of clients) { try { res.write('data: ' + JSON.stringify(evt) + '\n\n'); } catch { clients.delete(res); } } });
function json(res, data, code = 200) { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(data, (key, value) => key === 'abortController' ? undefined : value)); }
function body(req) {
  return new Promise((resolve, reject) => {
    let raw = '', tooLarge = false;
    req.setEncoding('utf8');
    req.on('data', part => { if (tooLarge) return; raw += part; if (raw.length > 2e6) { tooLarge = true; reject(new Error('요청 내용이 너무 큽니다.')); } });
    req.on('end', () => { if (tooLarge) return; try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new Error('요청 형식을 확인해 주세요.')); } }); req.on('error', reject);
  });
}
let quotaCache = null, quotaPending = null;
async function quotas(force = false) {
  if (quotaPending) return quotaPending;
  if (!force && quotaCache && Date.now() - quotaCache.time < 60000) return quotaCache.value;
  quotaPending = getQuotas(studio.state.settings).then(value => { quotaCache = { time: Date.now(), value }; return value; }).finally(() => { quotaPending = null; });
  return quotaPending;
}
const server = http.createServer(async (req, res) => {
  try {
    const denied = access.check(req);
    if (denied) return json(res, { error: denied }, 403);
    const url = new URL(req.url, `http://${HOST}:${PORT}`), route = url.pathname, method = req.method;
    if (route.startsWith('/api/') && ['POST', 'PUT', 'DELETE'].includes(method) && !String(req.headers['content-type'] || '').startsWith('application/json')) return json(res, { error: 'JSON 요청이 필요합니다.' }, 415);
    if (method === 'GET' && route === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write('data: {"type":"connected"}\n\n'); clients.add(res);
      const timer = setInterval(() => res.write(': ping\n\n'), 20000); req.on('close', () => { clearInterval(timer); clients.delete(res); }); return;
    }
    if (method === 'GET' && route === '/api/network') return json(res, access.snapshot());
    if (method === 'GET' && route === '/api/state') return json(res, studio.snapshot());
    if (method === 'GET' && route === '/api/models') { const agent = url.searchParams.get('agent'); if (!['agy','codex','claude'].includes(agent)) throw new Error('모델을 조회할 에이전트를 선택해 주세요.'); const projectId = url.searchParams.get('projectId'); return json(res, await modelCatalog.get(studio.state.settings,agent,projectId ? studio.project(projectId).folder : undefined,url.searchParams.get('refresh') === '1')); }
    if (method === 'GET' && route === '/api/env') return json(res, await inspectEnvironment(studio.state.settings));
    if (method === 'GET' && route === '/api/quotas') return json(res, await quotas(url.searchParams.get('refresh') === '1'));
    if (method === 'GET' && route === '/api/browse') return json(res, await (url.searchParams.get('purpose')==='project'?studio.browseProjectFolder(url.searchParams.get('dir')):browse(url.searchParams.get('dir'))));
    if (method === 'POST' && route === '/api/directories') {const input=await body(req);return json(res,await createDirectory(input.parent,input.name));}
    if (method === 'GET' && route === '/api/git') { const p = studio.project(url.searchParams.get('projectId')); return json(res, await getWorkspaceGitInfo(p.folder)); }
    if (method === 'POST' && route === '/api/settings') { const result = studio.updateSettings(await body(req)); quotaCache = null; return json(res, result); }
    if (method === 'POST' && route === '/api/projects') return json(res, studio.saveProject(await body(req)));
    if (method === 'POST' && route === '/api/git/clone') {
      const input=await body(req); const result=await projectGit.clone(input);
      return json(res,studio.saveProject({name:input.name||input.directory,folder:result.folder}));
    }
    const gitMatch=route.match(/^\/api\/projects\/([^/]+)\/git$/);
    if(gitMatch){
      const project=studio.project(gitMatch[1]);
      if(method==='GET')return json(res,await projectGit.status(project.folder));
      if(method==='POST'){
        if(studio.state.jobs.some(j=>studio.project(j.projectId).folder===project.folder&&['queued','running','waiting_approval','waiting_permission','waiting_decision'].includes(j.status)))throw new Error('AI 작업을 마치거나 중단한 뒤 Git 작업을 실행해 주세요.');
        return json(res,await projectGit.operate(project.folder,await body(req)));
      }
    }
    const knowledgeMatch = route.match(/^\/api\/projects\/([^/]+)\/knowledge$/);
    if (method === 'POST' && knowledgeMatch) return json(res, studio.saveKnowledge(knowledgeMatch[1], await body(req)));
    const projectMatch = route.match(/^\/api\/projects\/([^/]+)$/);
    if (method === 'DELETE' && projectMatch) { studio.deleteProject(projectMatch[1]); return json(res, { ok: true }); }
    if (method === 'POST' && route === '/api/rooms') { const b = await body(req); return json(res, studio.createRoom(b.projectId, b.name)); }
    const roomMatch = route.match(/^\/api\/rooms\/([^/]+)$/);
    if (method === 'POST' && roomMatch) return json(res, studio.updateRoom(roomMatch[1], await body(req)));
    if (method === 'DELETE' && roomMatch) { studio.deleteRoom(roomMatch[1]); return json(res, { ok: true }); }
    if (method === 'GET' && route === '/api/presets/export') return json(res, studio.exportPresets(url.searchParams.get('id')));
    if (method === 'POST' && route === '/api/presets/import') return json(res, studio.importPresets(await body(req)));
    const decisionMatch = route.match(/^\/api\/jobs\/([^/]+)\/decision$/);
    if (method === 'POST' && decisionMatch) return json(res, studio.answerDecision(decisionMatch[1], await body(req)));
    if (method === 'POST' && route === '/api/presets') return json(res, studio.savePreset(await body(req)));
    const presetMatch = route.match(/^\/api\/presets\/([^/]+)$/);
    if (method === 'DELETE' && presetMatch) { studio.deletePreset(presetMatch[1]); return json(res, { ok: true }); }
    if (method === 'POST' && route === '/api/jobs') {const input=await body(req);const room=studio.room(input.roomId);if(projectGit.isBusy(studio.project(room.projectId).folder))throw new Error('Git 작업이 끝난 뒤 AI 요청을 보내 주세요.');return json(res, studio.enqueue(input));}
    const messageMatch = route.match(/^\/api\/jobs\/([^/]+)\/messages$/);
    if (method === 'DELETE' && messageMatch) return json(res, studio.deleteMessage(messageMatch[1], await body(req)));
    const permissionMatch = route.match(/^\/api\/jobs\/([^/]+)\/permissions\/([^/]+)$/);
    if (method === 'POST' && permissionMatch) { const b = await body(req); return json(res, studio.answerPermission(permissionMatch[1], permissionMatch[2], b.optionId ?? null, b.rememberForRoom === true)); }
    const jobMatch = route.match(/^\/api\/jobs\/([^/]+)(?:\/(stop|approve))?$/);
    if (jobMatch) {
      if (method === 'GET' && !jobMatch[2]) return json(res, studio.detail(jobMatch[1]));
      if (method === 'POST' && jobMatch[2] === 'stop') { studio.stop(jobMatch[1]); return json(res, { ok: true }); }
      if (method === 'POST' && jobMatch[2] === 'approve') return json(res, studio.approve(jobMatch[1], await body(req)));
    }
    if (route.startsWith('/api/')) return json(res, { error: '요청 경로를 찾을 수 없습니다.' }, 404);
    if (method !== 'GET') return json(res, { error: '지원하지 않는 요청입니다.' }, 405);
    const full = path.resolve(PUBLIC, '.' + decodeURIComponent(route === '/' ? '/index.html' : route));
    if (!full.startsWith(PUBLIC + path.sep)) return json(res, { error: '잘못된 경로입니다.' }, 403);
    const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
    fs.readFile(full, (err, bytes) => {
      if (err) return json(res, { error: '파일을 찾을 수 없습니다.' }, 404);
      res.writeHead(200, { 'Content-Type': types[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'" }); res.end(bytes);
    });
  } catch (err) { if (!res.headersSent) json(res, { error: err.message || '요청을 처리하지 못했습니다.' }, 400); }
});
async function start(discover = discoverTailscale) {
  const discovery = await discover({env:networkEnvironment(studio.state.settings)}); access.disabled = discovery.disabled; access.mode=discovery.mode||'auto';
  if(discovery.warning) access.warnings.push(discovery.warning);
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(PORT,HOST,resolve);});
  listeners.push(server);
  for(const ip of discovery.addresses) {
    if(discovery.mode==='userspace'){access.add(ip,discovery.names,'userspace');continue;}
    const remote = http.createServer(server.listeners('request')[0]);
    try {
      await new Promise((resolve,reject)=>{remote.once('error',reject);remote.listen({port:PORT,host:ip,ipv6Only:true},resolve);});
      remote.removeAllListeners('error'); remote.on('error',err=>console.error('Tailscale 연결 오류: '+err.message));
      listeners.push(remote);access.add(ip,discovery.names);
    } catch(err) { access.warnings.push('Tailscale '+ip+' 연결 실패 ('+err.code+'). Tailscale 연결 후 프로그램을 다시 실행해 주세요.'); }
  }
  const info=access.snapshot();
  console.log('AI 교배기 1.7.1\n이 실행 기기: '+info.localUrl);
  for(const url of info.tailscaleUrls) console.log('다른 기기: '+url);
  if(!info.tailscaleUrls.length)console.log(info.disabled?'Tailscale 접속이 꺼져 있습니다.':'Tailscale 주소를 찾지 못했습니다. Tailscale 연결 후 프로그램을 다시 실행해 주세요.');
  for(const warning of info.warnings)console.log(warning);
  console.log('이 창을 닫으면 작업이 중단됩니다.');
}
if (require.main === module) {
  start().catch(err=>{console.error(err.code==='EADDRINUSE'?`이미 실행 중입니다. http://${HOST}:${PORT} 를 열어 주세요.`:err.message);process.exit(1);});
  const close = () => { studio.shutdown(); for(const listener of listeners)listener.close(); for (const client of clients) client.end(); setTimeout(() => process.exit(0), 2000).unref(); };
  process.once('SIGINT', close); process.once('SIGTERM', close);
}
module.exports = { server, studio, access, start };
