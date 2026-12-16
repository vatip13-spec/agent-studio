'use strict';
const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const Activity = window.StudioActivity;
const names = { agy: 'AGY', codex: 'Codex', claude: 'Claude Code' };
const enabledAgents = () => state.data?.settings.enabledAgents || ['agy', 'codex'];
const agentOptions = () => enabledAgents().map(a => [a, names[a]]);
const resolvedAgent = a => enabledAgents().includes(a) ? a : enabledAgents()[0];
const runtimeStep = s => ({ ...s, agent: resolvedAgent(s.agent), model: enabledAgents().includes(s.agent) ? s.model : '' });
const statusNames = { queued: '대기 중', running: '진행 중', waiting_approval: '확인 필요', waiting_decision: '사용자 의견 대기', waiting_permission: '권한 확인 필요', completed: '완료', needs_changes: '보완 필요', aborted: '중단됨', interrupted: '종료로 중단됨', error: '오류', incomplete: '미완료', blocked: '실행 제한' };
const roleNames = { plan: '분석·설계', uiux: 'UI/UX 구성', build: '제작', review: '검수', fix: '자동 보완', direct: '대화' };
const isActive = j => ['queued', 'running', 'waiting_approval', 'waiting_permission', 'waiting_decision'].includes(j.status);
const state = { data: null, projectId: sessionStorage.getItem('studio-project') || '', roomId: sessionStorage.getItem('studio-room') || '', mode: 'agy', drafts: {}, composerStates: {}, displayedRoom: '', quotas: {}, picker: null, files: [], editPreset: null, roomRename: null, scrollRoom: '', contextDirty: false, execution: {}, executionDraft: null, models: {}, modelsLoading: {} };
let composerSave = Promise.resolve();
let toastTimer, refreshTimer, renderTimer, fetching = false, refreshAgain = false, sending = false, changingComposer = false;
async function api(url, data, method = data === undefined ? 'GET' : 'POST') {
  const res = await fetch(url, { method, headers: data !== undefined || method !== 'GET' ? { 'Content-Type': 'application/json' } : {}, body: method === 'GET' ? undefined : JSON.stringify(data ?? {}) });
  const value = await res.json(); if (!res.ok) throw new Error(value.error || '요청에 실패했습니다.'); return value;
}
async function copyText(value) {
  if(navigator.clipboard?.writeText) {try {await navigator.clipboard.writeText(value);return;}catch {}}
  const previous=document.activeElement, input=document.createElement('textarea');
  input.value=value;input.style.cssText='position:fixed;left:-9999px;top:0';input.setAttribute('readonly','');document.body.append(input);
  try {input.select();input.setSelectionRange(0,input.value.length);if(!document.execCommand('copy'))throw new Error('복사하지 못했습니다. 답변을 길게 눌러 텍스트를 복사해 주세요.');}
  finally {input.remove();previous?.focus();}
}
const compactLayout = () => window.matchMedia?.('(max-width: 900px)').matches ?? (window.innerWidth <= 900);
function compactControlLabels() {
  const compact=compactLayout();
  for(const [value,short,full] of [['compare','비교','의견 비교'],['pipeline','협업','단계별 협업']]) $('#composer-task').querySelector('option[value='+value+']').textContent=compact?short:full;
  for(const [value,short,full] of [['consult','결정묻기','결정할 때 상의'],['auto','자동진행','자동 진행']]) $('#composer-policy').querySelector('option[value='+value+']').textContent=compact?short:full;
  const claude=$('#composer-agent').querySelector('option[value=claude]');if(claude)claude.textContent=compact?'Claude':'Claude Code';
}
function quotaCountdown(reset) {const value=window.StudioQuota.countdown(reset);return compactLayout()?value.replace(/^초기화까지\s*/, ''):value;}
let viewportBaseline=window.innerHeight||0, viewportWidth=window.innerWidth||0, previousCompact;
function updateViewport() {
  const compact=compactLayout(), app=$('#app');
  if(compact) {
    const view=window.visualViewport, height=view?.height||window.innerHeight;
    const focused=['TEXTAREA','INPUT'].includes(document.activeElement?.tagName);
    if(viewportWidth!==window.innerWidth||!focused)viewportBaseline=Math.max(height||0,window.innerHeight||0);
    viewportWidth=window.innerWidth;
    if(height)app.style?.setProperty('--app-height',Math.round(height)+'px');
    app.classList.toggle('keyboard-open',focused&&viewportBaseline-height>120);
  } else {app.style?.removeProperty('--app-height');app.classList.remove('keyboard-open');}
  if(state.data && previousCompact!==compact){renderComposer();renderQuotas();updateLiveClocks();}
  previousCompact=compact;resizeComposer();
}
window.visualViewport?.addEventListener('resize',updateViewport);
window.addEventListener?.('resize',updateViewport);
document.addEventListener('focusin',updateViewport);
document.addEventListener('focusout',()=>setTimeout(updateViewport,0));
function toast(message) { $('#toast').textContent = message; $('#toast').classList.remove('hidden'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').classList.add('hidden'), 5000); }
function currentProject() { return state.data?.projects.find(p => p.id === state.projectId); }
function currentRoom() { return state.data?.rooms.find(r => r.id === state.roomId); }
function jobsForRoom() { return state.data?.jobs.filter(j => j.roomId === state.roomId) || []; }
function badge(status) { return `<span class="job-status ${esc(status)}">${esc(statusNames[status] || status)}</span>`; }
function options(items, selected) { return items.map(([v, label]) => `<option value="${esc(v)}"${v === selected ? ' selected' : ''}>${esc(label)}</option>`).join(''); }
const effortSets = { agy: ['low','medium','high','xhigh','max'], codex: ['minimal','low','medium','high','xhigh'], claude: ['low','medium','high','xhigh','max','ultracode'] };
function effortChoices(agent, model, selected = 'medium') {
  const supported = state.models[agent]?.models?.find(m => m.id === model)?.efforts;
  const levels = supported?.length ? supported : effortSets[agent];
  const rows = levels.map(e => [e,e]); if (selected && !levels.includes(selected)) rows.push([selected,selected+' · 지원 여부 확인']); return options(rows,selected);
}
function modelConfig(agent, model = '', effort = 'medium', kind = 'runtime', id = '') {
  const known = state.models[agent]?.models?.some(m => m.id === model), manual = !!model && !known;
  const attr = kind === 'preset' ? 'data-field' : kind === 'runtime' ? 'data-runtime' : 'data-value';
  const defaultName = kind === 'settings' ? 'CLI 기본 모델' : '연결 기본값' + (state.data?.settings[agent+'Model'] ? ' · '+state.data.settings[agent+'Model'] : '');
  if(kind === 'composer') return `<div class="model-config toolbar-model-config" data-model-kind="composer" data-agent="${agent}" data-room="${esc(state.roomId)}">${state.mode === 'compare' ? '<span class="toolbar-model-agent">'+esc(names[agent])+'</span>' : ''}<select data-model-choice aria-label="${esc(names[agent])} 모델" title="${esc(model || defaultName)}">${options([['','기본 모델'],...(state.models[agent]?.models || []).map(m=>[m.id,m.name]),['__custom__','ID 직접 입력…']],manual?'__custom__':model)}</select><select class="model-effort" data-value="effort" aria-label="${esc(names[agent])} 추론 강도" title="추론 강도">${effortChoices(agent,model,effort)}</select><button type="button" class="model-refresh" data-action="refresh-models" data-agent="${agent}" title="모델 목록 새로고침" aria-label="${esc(names[agent])} 모델 목록 새로고침">↻</button><input class="model-custom ${manual?'':'hidden'}" data-model-value data-value="model" maxlength="150" value="${esc(model)}" placeholder="전체 모델 ID 입력" aria-label="${esc(names[agent])} 모델 ID 직접 입력"><small class="model-status hidden"></small></div>`;
  return `<div class="model-config ${kind === 'composer' ? 'inline-model-config' : ''}" data-model-kind="${kind}" data-agent="${agent}"><div class="model-value"><label ${id ? `for="${id}-choice"` : ''}>${kind === 'composer' ? esc(names[agent])+' 모델' : '모델'}</label><div class="model-select-line"><select data-model-choice ${id ? `id="${id}-choice"` : ''} aria-label="${esc(names[agent])} 모델">${options([['',defaultName],...(state.models[agent]?.models || []).map(m=>[m.id,m.name]),['__custom__','모델 ID 직접 입력…']],manual?'__custom__':model)}</select><button type="button" class="model-refresh" data-action="refresh-models" data-agent="${agent}" title="${esc(names[agent])} 모델 목록 새로고침" aria-label="${esc(names[agent])} 모델 목록 새로고침">↻</button></div><input class="model-custom ${manual?'':'hidden'}" data-model-value ${attr}="model" ${id?`id="${id}"`:''} maxlength="150" value="${esc(model)}" placeholder="전체 모델 ID 입력" aria-label="${esc(names[agent])} 모델 ID 직접 입력"><small class="model-status">${state.modelsLoading[agent] ? '목록을 불러오는 중…' : state.models[agent]?.error ? '조회 실패 · 직접 입력 가능' : state.models[agent]?.source === 'documented-aliases' ? '공식 별칭 · 계정별 사용 가능 여부는 CLI에서 확인' : !state.models[agent] ? '목록 새로고침 또는 ID 직접 입력' : ''}</small></div><div class="model-effort-field"><label ${id?`for="${id}-effort"`:''}>추론 강도</label><select class="model-effort" ${attr}="effort" ${id?`id="${id}-effort"`:''} aria-label="${esc(names[agent])} 추론 강도">${effortChoices(agent,model,effort)}</select></div></div>`;
}
function refreshModelPickers() {
  $$('.model-config').forEach(root => {
    const a = root.dataset.agent, value = root.querySelector('[data-model-value]'), chooser = root.querySelector('[data-model-choice]'), effort = root.querySelector('.model-effort');
    const manual = chooser.value === '__custom__' || !!value.value && !state.models[a]?.models?.some(m=>m.id===value.value);
    const defaultName = root.dataset.modelKind === 'composer' ? '기본 모델' : root.dataset.modelKind === 'settings' ? 'CLI 기본 모델' : '연결 기본값' + (state.data.settings[a+'Model'] ? ' · '+state.data.settings[a+'Model'] : '');
    chooser.innerHTML = options([['',defaultName],...(state.models[a]?.models || []).map(m=>[m.id,m.name]),['__custom__','모델 ID 직접 입력…']],manual?'__custom__':value.value);
    effort.innerHTML = effortChoices(a,value.value,effort.value);
    root.querySelector('.model-status').textContent = state.modelsLoading[a] ? '목록을 불러오는 중…' : state.models[a]?.error ? '조회 실패 · 직접 입력 가능' : state.models[a]?.source === 'documented-aliases' ? '공식 별칭 · 계정별 사용 가능 여부는 CLI에서 확인' : '';
  });
}
async function refreshModels(agent, force = false) {
  const projectId = state.projectId;
  const agents = agent ? [agent] : enabledAgents();
  await Promise.all(agents.map(async a => { if (state.modelsLoading[a]) return; state.modelsLoading[a]=true;refreshModelPickers();try { const result=await api('/api/models?agent='+a+(projectId?'&projectId='+encodeURIComponent(projectId):'')+(force?'&refresh=1':'')); if (state.projectId === projectId) state.models[a]=result; } catch(err) {state.models[a]={ok:false,models:[],error:err.message};}finally{state.modelsLoading[a]=false;refreshModelPickers();renderComposerModels();if(state.projectId!==projectId)refreshModels(a).catch(()=>{});} }));
}
function composerModelSelection(agent) {
  const saved = currentRoom()?.agentOptions?.[agent] || {};
  const once = state.execution[executionKey()]?.agentOptions?.[agent] || {};
  return { model: saved.model || '', effort: saved.effort || state.data.settings[agent+'Effort'] || 'medium', ...once };
}
function renderComposerModels() {
  const room = currentRoom(), node = $('#composer-models'); if (!room) return;
  node.classList.toggle('hidden',state.mode === 'pipeline');
  if(state.mode === 'pipeline') return;
  const agents = state.mode === 'compare' ? enabledAgents() : [state.mode];
  const key=JSON.stringify([room.id,state.mode,agents.map(a=>[a,composerModelSelection(a),state.data.settings[a+'Model']])]);
  if(node.dataset.selection===key) return;
  node.dataset.selection=key;node.dataset.agents=String(agents.length);
  node.innerHTML=agents.map(agent=>{const selected=composerModelSelection(agent);return modelConfig(agent,selected.model,selected.effort,'composer');}).join('');
}
function saveComposerModel(root) {
  const roomId=root.dataset.room, agent=root.dataset.agent;
  const selected={model:root.querySelector('[data-model-value]').value.trim(),effort:root.querySelector('.model-effort').value};
  const key=executionKey();
  composerSave=composerSave.catch(()=>{}).then(async()=>{
    await api('/api/rooms/'+roomId,{agentOptions:{[agent]:selected}});
    const adjustment=state.execution[key];
    if(adjustment?.agentOptions) {delete adjustment.agentOptions[agent];if(!Object.keys(adjustment.agentOptions).length)delete state.execution[key];}
    await refresh();
  });
  return composerSave;
}
function presetOptions(selected) { return state.data.presets.length ? options(state.data.presets.map(p => [p.id, p.name]), selected) : '<option value="">프리셋 없음 · 가져오기 또는 새로 만들기</option>'; }
function fmt(x) { return Number(x || 0).toLocaleString('ko-KR'); }
function date(x) { return x ? new Date(x).toLocaleString('ko-KR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''; }
function modal(title, html, eyebrow = 'AI 교배기') { $('#modal-title').textContent = title; $('#modal-eyebrow').textContent = eyebrow; $('#modal-body').innerHTML = html; if (!$('#modal').open) $('#modal').showModal(); }
async function refresh() {
  if (fetching) { refreshAgain = true; return; } fetching = true;
  try {
    state.data = await api('/api/state');
    if (!currentProject()) state.projectId = state.data.projects[0]?.id || '';
    if (!currentRoom() || currentRoom().projectId !== state.projectId) state.roomId = state.data.rooms.find(r => r.projectId === state.projectId)?.id || '';
    render();
  } catch (err) { toast(err.message); } finally { fetching = false; if (refreshAgain) { refreshAgain = false; scheduleRefresh(); } }
}
function scheduleRefresh() { clearTimeout(refreshTimer); refreshTimer = setTimeout(refresh, 160); }
function render() {
  if (state.displayedRoom !== state.roomId) {
    rememberDraft();
    if (state.displayedRoom) state.composerStates[state.displayedRoom] = { mode: state.mode, write: $('#allow-write').checked, preset: $('#preset-select').value };
    const saved = state.composerStates[state.roomId];
    state.mode = saved?.mode || 'agy'; $('#allow-write').checked = saved?.write || false;
    $('#message').value = state.drafts[state.roomId] || '';
    state.displayedRoom = state.roomId; state.contextDirty = false;
    if (saved?.preset) { $('#preset-select').innerHTML = presetOptions(saved.preset); $('#preset-select').dataset.room = state.roomId; }
  }
  sessionStorage.setItem('studio-project', state.projectId); sessionStorage.setItem('studio-room', state.roomId);
  if (Object.hasOwn(names, state.mode) && !enabledAgents().includes(state.mode) || state.mode === 'compare' && enabledAgents().length < 2) state.mode = enabledAgents()[0];
  const agentsKey = enabledAgents().join(',');
  if ($('#composer-agent').dataset.agents !== agentsKey) { $('#composer-agent').innerHTML = options(agentOptions(), Object.hasOwn(names,state.mode) ? state.mode : enabledAgents()[0]); $('#composer-agent').dataset.agents = agentsKey; }
  renderQuotas();
  renderSidebar(); renderHeader(); renderTimeline(); renderComposer(); renderAgentActivity();
  if (!state.contextDirty) renderContext(); renderPermissionPolicy(); resizeComposer();
}
function renderSidebar() {
  if(state.roomRename?.location==='sidebar'&&!state.roomRename.saving&&document.activeElement?.matches?.('.sidebar-rename-form [data-room-name]'))return;
  const query = $('#project-search').value.trim().toLowerCase();
  $('#project-count').textContent = state.data.projects.length;
  $('#project-list').innerHTML = state.data.projects.filter(p => p.name.toLowerCase().includes(query)).map(p => {
    const rooms = state.data.rooms.filter(r => r.projectId === p.id), current = p.id === state.projectId;
    const busy = state.data.jobs.find(j => j.projectId === p.id && isActive(j));
    return `<div class="project-block"><div class="project-row ${current ? 'current' : ''}"><button class="project-button" data-action="select-project" data-id="${esc(p.id)}"><span class="project-icon">▱</span><span class="project-name">${esc(p.name)}</span>${busy ? `<span class="status-dot ${esc(busy.status)}" title="${esc(statusNames[busy.status])}"></span>` : ''}</button><button class="project-menu" data-action="edit-project" data-id="${esc(p.id)}" aria-label="${esc(p.name)} 프로젝트 설정" title="프로젝트 설정">⋯</button></div>${current ? `<div class="rooms">${rooms.map(r => {
      const rJobs = state.data.jobs.filter(j => j.roomId === r.id), latest = rJobs.find(isActive) || rJobs.at(-1), selected = state.roomId === r.id;
      if(state.roomRename?.id===r.id && state.roomRename.location==='sidebar')return `<div class="room-row"><form class="room-rename-form sidebar-rename-form" data-room="${esc(r.id)}"><input data-room-name maxlength="100" required aria-label="${esc(r.name)} 대화방 새 이름" value="${esc(state.roomRename.name)}" ${state.roomRename.saving?'disabled':''}><button type="submit" aria-label="이름 저장" title="저장" ${state.roomRename.saving?'disabled':''}>✓</button><button type="button" data-action="cancel-room-rename" aria-label="이름 변경 취소" title="취소" ${state.roomRename.saving?'disabled':''}>×</button></form></div>`;
      return `<div class="room-row ${selected ? 'active' : ''}"><button class="room-button ${selected ? 'active' : ''}" data-action="select-room" data-id="${esc(r.id)}" ${selected ? 'aria-current="page"' : ''}><span>◌</span><span class="room-name">${esc(r.name)}</span>${latest ? `<span class="status-dot ${esc(latest.status)}" title="${esc(statusNames[latest.status])}"></span>` : ''}</button><button class="room-rename" data-action="rename-room" data-location="sidebar" data-id="${esc(r.id)}" aria-label="${esc(r.name)} 대화방 이름 변경" title="이름 변경">✎</button><button class="room-delete" data-action="delete-room" data-id="${esc(r.id)}" aria-label="${esc(r.name)} 대화방 삭제" title="대화방 삭제">×</button></div>`;
    }).join('')}<button class="room-button" data-action="new-room" data-project="${esc(p.id)}">＋ 새 대화</button></div>` : ''}</div>`;
  }).join('') || '<p class="help">프로젝트를 추가해 주세요.</p>';
  $('#queue-count').textContent = state.data.jobs.filter(isActive).length;
}
function startRoomRename(id, location='header') {
  if(state.roomRename?.saving)return;
  const room=state.data.rooms.find(r=>r.id===id);if(!room)return;
  state.roomRename={id,name:room.name,location,saving:false};renderSidebar();renderHeader();
  const input=location==='sidebar'?$('.sidebar-rename-form [data-room-name]'):$('#room-title-name');input?.focus();input?.select?.();
}
function cancelRoomRename(){if(state.roomRename?.saving)return;state.roomRename=null;renderSidebar();renderHeader();}
async function saveRoomRename(){
  const edit=state.roomRename;if(!edit||edit.saving)return;
  const name=edit.name.trim();if(!name)throw new Error('대화방 이름을 입력해 주세요.');
  edit.saving=true;renderSidebar();renderHeader();
  try{await api('/api/rooms/'+edit.id,{name});if(state.roomRename===edit)state.roomRename=null;await refresh();}
  catch(err){edit.saving=false;renderSidebar();renderHeader();throw err;}
}
function renderHeader() {
  const p = currentProject(), r = currentRoom();
  $('#breadcrumb').innerHTML = p ? `<b>${esc(p.name)}</b> <span> / ${esc(r?.name || '새 대화')}</span>` : '내 작업실';
  const editing=state.roomRename?.id===r?.id&&state.roomRename?.location==='header';
  $('#room-title').classList.toggle('hidden',editing);$('#rename-room-button').classList.toggle('hidden',editing);$('#room-title-edit').classList.toggle('hidden',!editing);$('.room-header').dataset.renaming=editing?'true':'false';
  if(editing){if($('#room-title-name').value!==state.roomRename.name)$('#room-title-name').value=state.roomRename.name;$('#room-title-name').disabled=!!state.roomRename.saving;}
  $('#room-title').textContent = r?.name || (p ? p.name : 'AI 교배기');
  $('#room-subtitle').textContent = p ? p.folder : '프로젝트를 추가하거나 선택해 주세요.';
  $('#room-subtitle').title = p?.folder || '';
  $('#project-git').disabled = !p; $('#new-room').disabled = !p; $('#room-options').disabled = !r; $('#rename-room-button').disabled = !r; $('#context-toggle').disabled = !r;
  const demo = state.data.settings.executionMode === 'simulation';
  $('#mode-badge').textContent = demo ? '체험 실행 · 파일 변경 없음' : '실제 실행'; $('#mode-badge').classList.toggle('demo', demo);
}
function markdown(raw) {
  const chunks = String(raw || '').split(/```studio-decision/i)[0].replace(/^\s*VERDICT:\s*(APPROVED|CHANGES_REQUESTED)\s*\n?/i, '').split(/```[^\n]*\n([\s\S]*?)(?:```|$)/g);
  return chunks.map((x, i) => i % 2 ? `<pre><code>${esc(x)}</code></pre>` : `<div class="prose">${esc(x).replace(/^#{1,4} (.+)$/gm, '<h3>$1</h3>').replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/`([^`\n]+)`/g, '<code>$1</code>')}</div>`).join('');
}
function renderTimeline() {
  const box = $('#timeline'), nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 100, changedRoom = state.scrollRoom !== state.roomId;
  const gateNotes = new Map($$('.gate textarea').map(el => [el.id, el.value]));
  const gateFocused = document.activeElement?.closest('.gate') ? document.activeElement.id : '';
  const priorTop = box.scrollTop; state.scrollRoom = state.roomId;
  const p = currentProject(), r = currentRoom(), jobs = jobsForRoom();
  if (!p || !r || !jobs.length) {
    box.innerHTML = !p ? '<div class="empty"><h2>프로젝트가 없습니다</h2><button class="primary" data-action="new-project">＋ 프로젝트 추가</button></div>' : !r ? '<div class="empty"><button class="primary" data-action="new-room">＋ 새 대화</button></div>' : '';
    return;
  }
  const roomBusy = jobs.some(isActive);
  box.innerHTML = '<div class="timeline-inner">' + jobs.map(job => {
    const content = job.steps.filter(s => !s.deleted).map(s => `<article class="assistant-message"><div class="message-head"><span class="agent-logo ${s.agent === 'agy' ? 'neon' : 'sol'}">${s.agent === 'agy' ? 'A' : s.agent === 'claude' ? 'C' : 'X'}</span><b>${esc(names[s.agent])}</b><small>${esc(s.label)}</small><span class="step-status">${s.verdict === 'APPROVED' ? '✓ 검수 통과' : s.verdict === 'CHANGES_REQUESTED' ? '보완점 발견' : esc(statusNames[s.status] || '진행 중')}</span></div>${renderStepActivity(job, s)}<div class="message-body">${(s.decisions || []).length ? '<details class="decision-history"><summary>반영한 사용자 결정 ' + s.decisions.length + '개</summary>' + s.decisions.map(d => '<p><b>' + esc(d.question) + '</b><br>' + esc(d.answer) + '</p>').join('') + '</details>' : ''}${s.text ? markdown(s.text) : job.pendingDecision?.stepId === s.id ? '' : '<span class="help">응답을 기다리고 있습니다…</span>'}${s.error ? `<div class="error-box">${esc(s.error)}</div>` : ''}</div><div class="message-footer"><button class="text-button" data-action="copy-step" data-job="${esc(job.id)}" data-step="${esc(s.id)}">복사</button><button class="text-button" data-action="step-detail" data-job="${esc(job.id)}" data-step="${esc(s.id)}">전달 내용·실행 기록</button><button class="text-button delete-message" data-action="delete-message" data-target="output" data-job="${esc(job.id)}" data-step="${esc(s.id)}" ${roomBusy ? 'disabled title="이 대화방의 작업을 마치거나 중단한 뒤 삭제할 수 있습니다"' : ''}>답변 삭제</button>${s.usage ? `<span class="tokens">${job.simulation ? '체험 수치 · ' : ''}입력 ${fmt(s.usage.input_tokens || s.usage.inputTokens || s.usage.promptTokenCount)} · 출력 ${fmt(s.usage.output_tokens || s.usage.outputTokens || s.usage.candidatesTokenCount)}</span>` : ''}</div></article>`).join('');
    return `<section class="job" data-job="${esc(job.id)}">${job.inputDeleted ? '' : `<div class="user-message"><div class="user-bubble">${esc(job.task)}</div><button class="text-button delete-message" data-action="delete-message" data-target="input" data-job="${esc(job.id)}" ${roomBusy ? 'disabled title="이 대화방의 작업을 마치거나 중단한 뒤 삭제할 수 있습니다"' : ''}>입력 삭제</button></div>`}<div class="job-meta">${badge(job.status)}${job.simulation ? '<span class="pill demo">체험 실행</span>' : ''}<span>${job.mode === 'pipeline' ? esc(job.preset?.name) : job.mode === 'compare' ? '선택한 에이전트 의견 비교' : job.mode === 'project-summary' ? '프로젝트 정리 갱신' : job.mode === 'summary' ? '요약 후 새 세션' : esc(names[job.mode])}</span><time>${date(job.createdAt)}</time><button class="text-button delete-message" data-action="delete-message" data-target="pair" data-job="${esc(job.id)}" ${roomBusy ? 'disabled' : ''}>입력·답변 모두 삭제</button>${isActive(job) ? `<button class="text-button" data-action="stop" data-id="${esc(job.id)}">${job.status === 'queued' ? '대기 취소' : '중단'}</button>` : ''}</div>${job.status === 'queued' ? '<div class="notice">다른 작업이 끝나면 시작합니다. 같은 폴더의 작업은 순서대로 진행합니다.</div>' : ''}${content}${renderDecision(job)}${renderPermissions(job)}${!isActive(job) && Object.hasOwn(names, job.mode) && !job.write ? `<div class="continue-building"><button class="quiet" data-action="switch-workmode" data-workmode="build" data-agent="${esc(job.mode)}">이 대화에서 만들기로 전환 →</button></div>` : ''}${job.error ? `<div class="error-box">${esc(job.error)}${['error', 'interrupted', 'incomplete', 'blocked'].includes(job.status) ? `<br><button class="quiet" data-action="retry" data-id="${esc(job.id)}">같은 요청 다시 보내기</button>` : ''}</div>` : ''}${job.status === 'needs_changes' ? '<div class="notice">설정한 보완 횟수에 도달했습니다. 검수 지적을 확인하고 추가 수정을 요청해 주세요.</div>' : ''}${job.status === 'waiting_approval' ? `<div class="gate"><h3>다음 단계로 넘기기 전에 확인해 주세요.</h3><textarea id="note-${esc(job.id)}" placeholder="다음 담당 AI에게 추가로 전할 내용 (선택)" aria-label="다음 단계 추가 요청"></textarea><div class="gate-actions"><button class="primary" data-action="approve" data-id="${esc(job.id)}">확인 · 계속 진행</button><button class="quiet" data-action="step-detail" data-job="${esc(job.id)}" data-step="${esc(job.steps.at(-1)?.id)}">전달 내용 확인</button><button class="quiet" data-action="stop" data-id="${esc(job.id)}">여기서 중단</button></div></div>` : ''}</section>`;
  }).join('') + '</div>';
  for (const [id, value] of gateNotes) { const el = document.getElementById(id); if (el) el.value = value; }
  if (gateFocused && document.getElementById(gateFocused)) document.getElementById(gateFocused).focus({ preventScroll: true });
  if (changedRoom || nearBottom) box.scrollTop = box.scrollHeight; else box.scrollTop = priorTop;
}
function renderDecision(job) {
  const q = job.pendingDecision; if (!q) return '';
  return `<section class="gate decision-gate" aria-label="사용자 결정 질문"><div class="decision-heading"><span class="question-icon">?</span><div><small>${esc(names[q.agent])} · 사용자 의견 대기</small><h3>${esc(q.question)}</h3></div></div>${q.scope ? `<p class="help">결정할 범위: ${esc(q.scope)}</p>` : ''}${q.recommendation ? `<p class="decision-recommendation">${esc(q.recommendation)}</p>` : ''}<div class="decision-options">${q.options.map((option,i) => `<button class="quiet" data-action="decision-choice" data-job="${esc(job.id)}" data-index="${i}">${esc(option)}</button>`).join('')}</div><textarea id="note-decision-${esc(job.id)}" rows="3" aria-label="질문에 대한 사용자 의견" placeholder="선택지를 누르거나 원하시는 방향을 직접 적어 주세요. 수정·추가 의견도 가능합니다."></textarea><div class="gate-actions"><button class="primary" data-action="answer-decision" data-job="${esc(job.id)}" data-id="${esc(q.id)}">의견 보내고 계속</button><button class="quiet" data-action="decision-mode" data-policy="auto">자동 진행으로 전환</button><button class="text-button" data-action="stop" data-id="${esc(job.id)}">작업 중단</button></div></section>`;
}
function renderPermissions(job) {
  return (job.pendingPermissions || []).map(p => `<section class="permission-card" role="region" aria-label="명령 실행 권한 확인"><h3>${esc(names[p.agent])}가 실행 허용을 기다리고 있습니다</h3><p>${esc(p.toolCall.title || p.toolCall.name || '도구 실행')}</p><pre class="raw-output">${esc(JSON.stringify(p.toolCall.rawInput || p.toolCall, null, 2))}</pre><p class="help">${p.readOnly ? '상의 모드입니다. 파일을 변경하지 않는 확인 명령인지 검토하고 허용해 주세요. 파일 수정·삭제·이동 도구는 만들기 모드에서 요청할 수 있습니다.' : '만들기 모드입니다. 실행할 명령·파일 변경 내용을 확인해 주세요.'}</p><div class="button-row">${p.options.map(o => `<button class="${o.kind === 'allow_once' ? 'primary' : 'quiet'}" data-action="permission-answer" data-job="${esc(job.id)}" data-id="${esc(p.id)}" data-option="${esc(o.optionId)}">${o.kind === 'allow_once' ? '한 번 허용' : '거부'}</button>`).join('')}${p.options.some(o => o.kind === 'allow_once') ? `<button class="quiet" data-action="permission-answer" data-job="${esc(job.id)}" data-id="${esc(p.id)}" data-option="${esc(p.options.find(o => o.kind === 'allow_once').optionId)}" data-remember="true">현재 대화에서 항상 허용</button>` : ''}${p.options.some(o => o.kind === 'reject_once') ? '' : `<button class="quiet" data-action="permission-answer" data-job="${esc(job.id)}" data-id="${esc(p.id)}">이 요청 거절</button>`}</div></section>`).join('');
}
function renderStepActivity(job, s) {
  const working = s.status === 'running' && job.status === 'running';
  const permission = job.status === 'waiting_permission' && (job.pendingPermissions || []).some(p => p.stepId === s.id);
  const waiting = job.status === 'waiting_approval' && s.status === 'running';
  const tools = Activity.recentTools(s.tools);
  const activity = s.activity || { label: '모델이 요청을 처리 중', at: s.startedAt };
  const banner = working ? `<div class="live-status" role="status"><span class="spinner" aria-hidden="true"></span><div><b>${esc(names[s.agent])} · ${esc(activity.label)}</b>${activity.detail ? '<span>' + esc(activity.detail) + '</span>' : ''}<small>총 <span data-step-clock="${esc(s.startedAt)}">${Activity.elapsed(s.startedAt)}</span> · <span data-signal-clock="${esc(activity.at || s.startedAt)}">최근 신호 수신</span></small></div></div>` : permission ? '<div class="notice">명령 실행 권한을 확인해 주세요. 아래 허용·거부 버튼에서 선택하면 이 대화가 이어집니다.</div>' : waiting ? '<div class="notice">다음 단계로 넘기기 전 사용자 확인을 기다립니다.</div>' : '';
  return banner + (tools.length ? `<div class="tool-feed" aria-label="실제 도구 실행 기록">${tools.map(tool => `<div class="tool-line"><span class="tool-symbol">${tool.error ? '!' : Activity.terminal(tool.state) ? '✓' : working && Activity.running(tool.state) ? '◌' : '·'}</span><span>${esc(Activity.toolLabel(tool))}${Activity.toolDetail(tool) ? '<small>' + esc(Activity.toolDetail(tool)) + '</small>' : ''}</span><small>${tool.error ? '오류' : tool.state === 'PENDING' ? '승인·실행 대기' : Activity.terminal(tool.state) ? '종료 확인' : working ? '처리 중' : '종료 미확인'}</small></div>`).join('')}</div>` : '');
}
function renderAgentActivity() {
  if (!state.data) return;
  for (const agent of enabledAgents()) {
    const count = state.data.jobs.filter(j => j.status === 'running').flatMap(j => j.steps).filter(s => s.agent === agent && s.status === 'running').length;
    const card = $('#quota-' + agent); if (!card) continue; let badge = card.querySelector('.agent-busy-badge');
    if (!badge) { badge = document.createElement('span'); badge.className = 'agent-busy-badge'; card.append(badge); }
    badge.textContent = count ? '처리 중 ' + count : ''; badge.classList.toggle('hidden', !count);
  }
}
function updateLiveClocks() {
  $$('[data-reset-clock]').forEach(el => { el.textContent = quotaCountdown(el.dataset.resetClock); });
  $$('[data-step-clock]').forEach(el => { el.textContent = Activity.elapsed(el.dataset.stepClock); });
  $$('[data-signal-clock]').forEach(el => { const seconds = (Date.now() - new Date(el.dataset.signalClock).getTime()) / 1000; el.textContent = seconds < 4 ? '최근 신호 수신' : '마지막 신호 ' + Activity.elapsed(el.dataset.signalClock) + ' 전' + (seconds >= 20 ? ' · 완료 신호 대기 중' : ''); });
}
function scheduleTimeline() {
  if (renderTimer) return;
  renderTimer = setTimeout(() => { renderTimer = null; renderTimeline(); renderComposer(); renderAgentActivity(); updateLiveClocks(); }, 100);
}
function renderComposer() {
  const r = currentRoom(), p = currentProject(); $('#composer-area').classList.toggle('hidden', !r);
  if (!r) return;
  const pipeline = state.mode === 'pipeline', compare = state.mode === 'compare';
  $('.compose-controls').dataset.mode=state.mode;
  $('#allow-write').checked = r.workMode === 'build';
  $('#composer-task').querySelector('option[value=compare]').disabled = enabledAgents().length < 2;
  $('#composer-task').value = pipeline ? 'pipeline' : compare ? 'compare' : r.workMode || 'discuss';
  $('#composer-agent-label').classList.toggle('hidden', pipeline || compare);
  if (Object.hasOwn(names,state.mode)) $('#composer-agent').value = state.mode;
  $('#composer-policy').value = r.decisionMode || 'auto';
  $('#composer-task').disabled = changingComposer; $('#composer-agent').disabled = changingComposer;
  $('#composer-policy').disabled = compare || changingComposer;
  $('#composer-policy').title = compare ? '의견 비교는 선택한 AI가 읽기 전용으로 답합니다.' : '새로운 선택을 사용자와 상의할지 AI가 판단할지 선택합니다.';
  $('#preset-row').classList.toggle('hidden', !pipeline);
  const selected = $('#preset-select').dataset.room === r.id ? $('#preset-select').value : p.presetId;
  $('#preset-select').innerHTML = presetOptions(selected); $('#preset-select').dataset.room = r.id;
  const previewPreset = state.data.presets.find(x => x.id === $('#preset-select').value);
  $('#preset-row').querySelector('[data-action=presets]').textContent = state.data.presets.length ? '프리셋 관리' : '가져오기·만들기';
  $('#preset-row').querySelector('[data-action=execution-settings]').disabled = !previewPreset;
  $('.compose-settings').disabled = pipeline && !previewPreset;
  const overview = $('#run-overview'); overview.classList.toggle('hidden', !pipeline || !previewPreset);
  if (pipeline && previewPreset) {
    let rows = previewPreset.steps.map(runtimeStep);
    if (previewPreset.autoAssign) { const agents = enabledAgents(), build = agents.includes('codex') ? 'codex' : agents.includes('claude') ? 'claude' : agents[0], review = agents.includes('claude') && build !== 'claude' ? 'claude' : agents.find(a => a !== build) || build; rows = rows.map(s => ({ ...s, agent: ({ plan: agents.includes('agy') ? 'agy' : agents[0], uiux: agents.includes('agy') ? 'agy' : agents[0], build, review, fix: build })[s.role] || agents[0] })); }
    const overrides = state.execution[executionKey()]?.stages || [];
    overview.innerHTML = rows.map(s => ({ ...s, ...(overrides.find(x => x.id === s.id) || {}) })).filter(s => s.enabled !== false).map((s,i) => `<span class="stage-chip"><b>${i+1} · ${esc(s.name)}</b><small>${esc(names[s.agent])}</small></span>`).join('');
  } else overview.innerHTML = '';
  $('#composer-hint').textContent = pipeline ? (previewPreset ? '선택한 단계로 제작·검수 진행' : '프리셋을 가져오거나 만들어 주세요') : compare ? enabledAgents().map(a => names[a]).join(' · ') + ' 의견 비교 · 파일 변경 없음' : $('#allow-write').checked ? '만들기 · 프로젝트 파일 수정 가능' : '상의 · 파일 변경 없음';
  $('#message').placeholder = pipeline ? '함께 만들 기능과 원하는 결과를 적어 주세요.' : compare ? 'AI들의 의견을 비교할 질문을 적어 주세요.' : $('#allow-write').checked ? '만들거나 수정할 작업을 적어 주세요.' : '상의할 내용이나 궁금한 점을 적어 주세요.';
  const pending = jobsForRoom().filter(isActive), running = pending.find(j => j.status !== 'queued');
  const currentJob = running || pending[0];
  const waiting = currentJob?.status === 'waiting_decision';
  $('#queue-note').innerHTML = currentJob ? `<span class="queue-status-message"><span class="${waiting || ['waiting_permission','waiting_approval'].includes(currentJob.status) ? 'wait-dot' : 'spinner'}" aria-hidden="true"></span>${esc(waiting ? '진행 방향에 대한 답변을 기다리고 있습니다.' : currentJob.status === 'waiting_permission' ? '도구 실행 권한을 확인해 주세요.' : currentJob.status === 'waiting_approval' ? '다음 단계 진행 확인을 기다리고 있습니다.' : currentJob.status === 'queued' ? '앞선 작업이 끝나면 시작합니다.' : currentJob.steps.find(s => s.status === 'running')?.activity?.label || '요청을 처리하고 있습니다.')}${pending.length > 1 ? `<small>대기 ${pending.length-1}개</small>` : ''}</span><span class="queue-status-actions">${waiting || ['waiting_permission','waiting_approval'].includes(currentJob.status) ? `<button type="button" class="text-button" data-action="jump-job" data-id="${esc(currentJob.id)}">${waiting ? '질문으로 이동' : currentJob.status === 'waiting_permission' ? '권한 확인' : '진행 확인'}</button>` : ''}<button type="button" class="text-button stop-button" data-action="stop" data-id="${esc(currentJob.id)}">${currentJob.status === 'queued' ? '대기 취소' : '중단'}</button></span>` : '';
  $('#queue-note').classList.toggle('hidden', !currentJob);
  const adjustment = state.execution[executionKey()];
  $('.execution-button').title = adjustment?.stages ? '이번 실행 · ' + adjustment.stages.filter(s => s.enabled !== false).length + '단계 선택됨' : adjustment ? '이번 실행 설정 변경됨' : '이번 실행의 모델·단계 설정';
  $('.execution-button').classList.toggle('adjusted', !!adjustment);
  $('#send-button').disabled = sending || changingComposer || !$('#message').value.trim() || pending.some(j => j.status === 'waiting_decision') || (pipeline && !state.data.presets.length);
  renderComposerModels();
  const sendLabel=pending.some(j=>j.status==='waiting_decision')?'답변 대기':pending.length?'대기열 추가 ↑':pipeline?'협업 시작 ↑':'보내기 ↑';
  $('#send-button').innerHTML='<span class="send-label">'+esc(sendLabel)+'</span><span class="send-icon" aria-hidden="true">↑</span>';
  $('#send-button').setAttribute('aria-label',sendLabel);$('#send-button').title=sendLabel;compactControlLabels();
}
function renderContext() {
  const r = currentRoom(), p = currentProject();
  if (!r || !p) { $('#context-content').innerHTML = '<p class="help">대화방을 먼저 선택해 주세요.</p>'; return; }
  state.files = [...r.files];
  const count = jobsForRoom().length, sessions = Object.keys(r.sessions).length;
  $('#context-content').innerHTML = `<section class="project-knowledge"><h3>프로젝트 구조·내용</h3><p class="help">${p.knowledge ? fmt(p.knowledge.length) + '자 · 갱신 ' + date(p.knowledgeUpdatedAt) : '저장된 정리 문서가 없습니다.'}</p><button class="quiet full" data-action="knowledge">열기·편집·갱신</button><label class="check-label"><input id="use-project-knowledge" type="checkbox" ${r.useProjectKnowledge ? 'checked' : ''}> 다음 요청에 정리 문서 포함</label><p class="help">아래 컨텍스트 저장으로 적용합니다. 필요할 때만 포함하세요.</p></section><div class="context-info">대화방의 지침·요약·참고 파일과 프로젝트 정리 문서를 관리합니다.</div><div class="context-stats">저장된 요청 <b>${count}개</b> · 유지 중인 AI 세션 <b>${sessions}개</b><br>새 세션 기준점 이후 <b>${Math.max(0, count - r.contextFrom)}개</b> 요청<br>참고 자료·지침 약 <b>${fmt(r.summary.length + r.pinned.length + p.instructions.length + (r.useProjectKnowledge ? (p.knowledge || '').length : 0))}자</b> · 실제 내부 토큰 수와 다릅니다.</div><section class="room-permission-policy"><b id="permission-policy-state"></b><p class="help">AGY ACP·Claude Code의 권한 요청에 적용합니다. 다른 대화방과 CLI 전역 규칙은 바뀌지 않으며, 상의 모드의 수정 제한은 유지됩니다.</p><button class="quiet full" id="permission-policy-toggle" data-action="toggle-room-permissions"></button></section><div class="field"><label for="context-pinned">이 대화방의 고정 지침</label><textarea id="context-pinned" placeholder="계속 지켜야 할 작업 규칙">${esc(r.pinned)}</textarea></div><div class="field"><label for="context-summary">인계 메모</label><textarea id="context-summary" rows="6" placeholder="확정 사항, 현재 상태, 다음 작업">${esc(r.summary)}</textarea></div><div class="field"><label for="context-limit">최근 요청 전달 범위</label><select id="context-limit">${options([0, 4, 8, 12, 20, 50].map(n => [String(n), n ? `최근 ${n}개 요청과 결과` : '인계 메모·지침·자료만 전달']), String(r.historyLimit))}</select><p class="help">새 AI 세션이나 다른 담당자에게 넘길 때 적용합니다. 기존 세션은 자체 대화 기록도 유지합니다.</p></div><div class="field"><label>참고 파일</label><div id="context-files"></div><button class="quiet full" data-action="add-context-file">＋ 프로젝트 파일 선택</button><p class="help">넓게 읽기: 최대 12만 자 · 집중 전달: 최대 4만 자. 초과한 내용은 일부 전달 표시를 남깁니다.</p></div><button class="primary full" data-action="save-context">컨텍스트 저장</button><p class="help">저장하면 다음 요청부터 새 AI 세션을 사용합니다. 화면의 대화 기록은 남아 있습니다.</p><hr><h3>길어진 대화 정리</h3><p class="help">요약 결과를 인계 메모로 저장한 뒤, 과거 대화를 다시 붙이지 않고 이어갑니다. 요약에는 선택한 AI의 사용량이 소모됩니다.</p><div class="input-row"><select id="summary-agent" aria-label="요약 담당 AI">${options(agentOptions(), enabledAgents()[0])}</select><button class="quiet" data-action="summarize">요약하기</button></div><button class="quiet full" data-action="reset-context">현재 인계 메모로 새 세션 시작</button><hr><button class="quiet full" data-action="edit-project" data-id="${esc(p.id)}">프로젝트 공통 지침 편집</button><button class="quiet full" data-action="git-detail">변경된 파일 확인</button>`;
  renderFiles();
}
function renderPermissionPolicy() {
  const room = currentRoom(), label = $('#permission-policy-state'), button = $('#permission-policy-toggle');
  if (!room || !label || !button) return;
  label.textContent = room.allowPermissions ? '현재 대화에서 항상 허용 중' : '명령 실행 시 권한 확인';
  button.textContent = room.allowPermissions ? '항상 허용 해제' : '현재 대화에서 항상 허용';
  button.classList.toggle('permission-enabled', !!room.allowPermissions);
}
function renderFiles() { $('#context-files').innerHTML = state.files.map((file, i) => `<div class="file-chip"><span>${esc(file)}</span><button data-action="remove-context-file" data-index="${i}" aria-label="${esc(file)} 제외">×</button></div>`).join('') || '<p class="help">선택된 파일이 없습니다.</p>'; }
function rememberDraft() { if (state.displayedRoom) state.drafts[state.displayedRoom] = $('#message').value; }
function switchRoom(id) { if (state.contextDirty && id !== state.roomId && !confirm('저장하지 않은 컨텍스트 편집 내용이 있습니다. 저장하지 않고 이동할까요?')) return; rememberDraft(); const r = state.data.rooms.find(r => r.id === id); if (!r) return; state.roomId = r.id; const projectChanged=state.projectId!==r.projectId; state.projectId = r.projectId; if(projectChanged){state.models={};refreshModels().catch(()=>{});} state.contextDirty = false; $('#app').classList.remove('menu-open'); render(); }
async function switchProject(id) {
  if (state.contextDirty && id !== state.projectId && !confirm('저장하지 않은 컨텍스트 편집 내용이 있습니다. 저장하지 않고 이동할까요?')) return;
  state.contextDirty = false; rememberDraft(); const projectChanged=state.projectId!==id; state.projectId = id; if(projectChanged){state.models={};refreshModels().catch(()=>{});}
  const r = state.data.rooms.find(r => r.projectId === id);
  if (r) switchRoom(r.id); else { state.roomId = ''; render(); }
}
async function newRoom(projectId = state.projectId) { if (!projectId) return; const r = await api('/api/rooms', { projectId }); await refresh(); switchRoom(r.id); $('#message').focus(); }
function resizeComposer() {
  const input=$('#message');if(!input?.style||!input.scrollHeight)return;
  const compact=compactLayout();input.rows=compact?2:3;input.style.height='auto';
  const max=compact?Math.max(80,Math.min(144,(window.visualViewport?.height||window.innerHeight||600)*.28)):240;
  input.style.height=Math.max(compact?64:88,Math.min(max,input.scrollHeight))+'px';
}
async function send() {
  await composerSave;
  const task = $('#message').value.trim(); if (!task || !currentRoom() || sending) return; if (changingComposer) return toast('작업 방식 변경이 끝난 뒤 보내 주세요.');
  const snapshot = task, roomId = state.roomId;
  sending = true; $('#send-button').disabled = true;
  try {
    if (jobsForRoom().some(j => j.status === 'waiting_decision')) throw new Error('대화에 표시된 결정 질문에 먼저 의견을 보내 주세요.');
    if (state.mode === 'pipeline' && !state.data.presets.length) { presetsList(); throw new Error('프리셋을 가져오거나 먼저 만들어 주세요.'); }
    const key = executionKey(), adjustment = state.execution[key];
    const selectedModels = {};
    if(state.mode!=='pipeline') $$('#composer-models .model-config').forEach(root=>{selectedModels[root.dataset.agent]={model:root.querySelector('[data-model-value]').value.trim(),effort:root.querySelector('.model-effort').value};});
    for (const [a,opts] of Object.entries(adjustment?.agentOptions || {})) selectedModels[a] = { ...(selectedModels[a] || {}), ...opts };
    await api('/api/jobs', { roomId, task, mode: state.mode, presetId: $('#preset-select').value, write: $('#allow-write').checked, stageOverrides: adjustment?.stages || [], agentOptions: selectedModels });
    delete state.execution[key];
    if (state.roomId === roomId && $('#message').value.trim() === snapshot) $('#message').value = '';
    state.drafts[roomId] = ''; await refresh();
  } finally { sending = false; renderComposer(); }
}
function executionKey() { return `${state.roomId}:${state.mode}:${state.mode === 'pipeline' ? $('#preset-select').value : ''}`; }
function executionSettings(reset = false) {
  const key = executionKey(), preset = state.data.presets.find(p => p.id === $('#preset-select').value);
  const saved = reset ? null : state.execution[key];
  let rows;
  if (state.mode === 'pipeline') {
    if (!preset) throw new Error('프리셋을 먼저 선택해 주세요.');
    const selected = structuredClone(preset);
    if (selected.autoAssign) { const agents = enabledAgents(), build = agents.includes('codex') ? 'codex' : agents.includes('claude') ? 'claude' : agents[0], review = agents.includes('claude') && build !== 'claude' ? 'claude' : agents.find(a => a !== build) || build; for (const s of selected.steps) { const a = ({ plan: agents.includes('agy') ? 'agy' : agents[0], uiux: agents.includes('agy') ? 'agy' : agents[0], build, review, fix: build })[s.role] || agents[0]; if (s.agent !== a) s.model = ''; s.agent = a; } }
    rows = selected.steps.map(s => ({ ...runtimeStep(s), ...(saved?.stages?.find(x => x.id === s.id) || {}) }));
  } else {
    rows = (state.mode === 'compare' ? enabledAgents() : [state.mode]).map(agent => ({ id: agent, name: names[agent] + ' 대화', agent, model: currentRoom().agentOptions?.[agent]?.model || '', effort: currentRoom().agentOptions?.[agent]?.effort || state.data.settings[agent+'Effort'] || 'medium', ...(saved?.agentOptions?.[agent] || {}) }));
  }
  state.executionDraft = { key, mode: state.mode, rows, presetName: preset?.name || '' }; renderExecutionSettings();
}
function renderExecutionQuotas() {
  const node = $('#execution-quotas'); if (!node) return;
  node.innerHTML = enabledAgents().map(agent => {
    const result = state.quotas[agent];
    const rows = ['five_hour','seven_day'].map(period => window.StudioQuota.summary(agent, result?.data, period, state.data.settings.quotaManual));
    return `<div><b>${esc(names[agent])}</b><p>${rows.map(r => esc(r.name) + ': ' + (r.expired ? '갱신 필요' : r.remaining != null ? Math.round(r.remaining) + '% 남음' : r.count != null ? fmt(r.count) + '회 남음' : '미제공') + (r.manual ? ' (수동)' : '') + '<br>' + esc(window.StudioQuota.countdown(r.reset))).join('<br>')}</p><small>${result ? '조회: ' + esc(date(result.checkedAt)) : ''}</small></div>`;
  }).join('');
}
function renderExecutionSettings() {
  const draft = state.executionDraft, pipeline = draft.mode === 'pipeline';
  modal('이번 실행 조정', `<p class="help">${pipeline ? '<b>' + esc(draft.presetName) + '</b>에서 실행할 단계를 체크하고, 담당 AI·모델을 고릅니다. 선택하지 않은 단계는 건너뜁니다.' : '다음 메시지에 사용할 모델과 추론 강도를 선택합니다.'} 저장된 프리셋과 연결 기본값은 바뀌지 않습니다.</p><div class="execution-quota-head"><h3>선택한 구독의 잔여량</h3><button class="quiet" data-action="execution-quota">사용량 새로고침 ↻</button></div><div id="execution-quotas" class="execution-quotas"></div><form id="execution-form">${pipeline ? `<div class="execution-shortcuts">${enabledAgents().map(a => `<button type="button" class="quiet" data-action="execution-bulk" data-agent="${a}">전부 ${esc(names[a])}(으)로</button>`).join('')}<button type="button" class="quiet" data-action="execution-bulk" data-agent="swap">담당 순환</button><button type="button" class="quiet" data-action="execution-defaults">프리셋 원래대로</button></div>` : ''}${pipeline ? '<div class="execution-shortcuts"><button type="button" class="quiet" data-action="execution-stages" data-selection="all">전체 단계</button><button type="button" class="quiet" data-action="execution-stages" data-selection="build-review">제작·검수만</button><button type="button" class="quiet" data-action="execution-stages" data-selection="review">검수만</button></div><p class="help">자동 보완은 검수 단계와 함께 선택해야 합니다. 이번 선택은 다음 실행에만 적용합니다.</p>' : ''}${draft.rows.map((s, index) => `<section class="execution-row" data-index="${index}">${pipeline ? `<label class="check-label stage-selection"><input type="checkbox" data-runtime="enabled" ${s.enabled !== false ? 'checked' : ''}> 이 단계 실행</label>` : ''}<h3>${index + 1}. ${esc(s.name)}</h3><div class="field-grid"><div class="field"><label>담당 AI</label><select data-runtime="agent" ${pipeline ? '' : 'disabled'}>${options(agentOptions(), resolvedAgent(s.agent))}</select></div></div>${modelConfig(s.agent,s.model || '',s.effort,'runtime')}</section>`).join('')}<p class="help">담당 AI를 바꾸면 모델 ID는 비워집니다. 새 담당자의 기본 모델을 쓰거나, 원하는 모델 ID를 입력하세요.${pipeline ? ' 모든 단계를 한 AI에게 맡기면 검수도 같은 AI가 수행합니다.' : ' 다른 AI로 전환하려면 입력창 아래의 담당 메뉴을 선택하세요.'}</p><div class="modal-footer"><button type="button" class="quiet" data-action="execution-reset">임시 조정 해제</button><button type="submit" class="primary">다음 실행에 적용</button></div></form>`, 'RUN OPTIONS');
  renderExecutionQuotas(); updateStageControls(); refreshModels().catch(()=>{});
}
function updateStageControls() {
  if (!state.executionDraft || state.executionDraft.mode !== 'pipeline') return;
  const rows = $$('.execution-row');
  const reviewOn = rows.some(el => state.executionDraft.rows[Number(el.dataset.index)].role === 'review' && el.querySelector('[data-runtime=enabled]').checked);
  for (const el of rows) {
    const cfg = state.executionDraft.rows[Number(el.dataset.index)], check = el.querySelector('[data-runtime=enabled]');
    if (cfg.role === 'fix') { if (!reviewOn) check.checked = false; check.disabled = !reviewOn; }
    el.classList.toggle('stage-skipped', !check.checked);
    el.querySelectorAll('[data-runtime], [data-model-choice], .model-refresh').forEach(input => { if (input !== check) input.disabled = !check.checked; });
  }
}
function collectExecution() {
  $$('.execution-row').forEach(el => { const row = state.executionDraft.rows[Number(el.dataset.index)]; row.enabled = el.querySelector('[data-runtime=enabled]')?.checked ?? true; for (const field of ['agent', 'effort', 'model']) row[field] = el.querySelector(`[data-runtime="${field}"]`).value; });
}
function projectForm(id) {
  const p = id ? state.data.projects.find(p => p.id === id) : null;
  modal(p ? '프로젝트 설정' : '새 프로젝트', `${!p ? '<button type="button" class="quiet full" data-action="git-clone">GitHub 저장소 가져오기</button><hr>' : ''}<form id="project-form" data-id="${esc(p?.id || '')}"><div class="field"><label for="project-name">프로젝트 이름</label><input id="project-name" maxlength="100" required placeholder="예: 실리태번 번역 확장" value="${esc(p?.name || '')}"></div><div class="field"><label for="project-folder">작업 폴더</label><div class="input-row"><input id="project-folder" required placeholder="프로젝트가 들어 있는 폴더" value="${esc(p?.folder || '')}"><button type="button" class="quiet" data-action="pick-project-folder">폴더 선택</button></div><p class="help">이 폴더에서 AI가 파일을 읽고 작업합니다. 새 프로젝트라면 실행 기기에 빈 폴더를 먼저 만들어 선택해 주세요.</p></div><div class="field"><label for="project-preset">기본 협업 프리셋</label><select id="project-preset">${presetOptions(p?.presetId || state.data.settings.defaultPresetId)}</select></div><div class="field"><label for="project-instructions">프로젝트 공통 지침</label><textarea id="project-instructions" rows="5" placeholder="예: 한국어로 설명하기, 기존 동작 유지하기, 배포는 요청했을 때만 하기">${esc(p?.instructions || '')}</textarea><p class="help">이 프로젝트 안의 모든 대화방에 적용합니다.</p></div><div class="modal-footer">${p ? `<button type="button" class="danger" data-action="delete-project" data-id="${esc(p.id)}">프로젝트 제거</button>` : '<span>실제 폴더와 파일은 그대로 유지됩니다.</span>'}<button type="submit" class="primary">${p ? '변경 저장' : '프로젝트 만들기'}</button></div></form>`, 'PROJECT');
}
async function refreshNetwork() {
  const target=$('#network-access'); if(!target) return;
  try {const info=await api('/api/network');
    target.innerHTML=info.tailscaleUrls?.length ? info.tailscaleUrls.map(url=>{const address=url;return `<button type="button" class="network-address" data-action="copy-address" data-address="${esc(address)}" aria-label="${esc(address)} 주소 복사" title="주소 복사">${esc(address)}</button>`;}).join('')+'<p class="help">주소를 누르면 복사됩니다. 다른 기기 브라우저의 주소창에 붙여 넣으세요.</p>' : '<p class="help">'+(info.disabled?'Tailscale 접속이 꺼져 있습니다.':'Tailscale 주소를 찾지 못했습니다. 프로그램 실행 기기에서 Tailscale을 연결한 후 프로그램을 다시 실행해 주세요.')+'</p>';
    if(info.runtime?.label) target.innerHTML+='<p class="help">실행 환경: '+esc(info.runtime.label)+' · '+esc(info.mode==='userspace'?'userspace 전달 방식':'Tailscale IP 직접 연결')+'</p>';
    if(info.warnings?.length)target.innerHTML+=info.warnings.map(x=>'<p class="help">'+esc(x)+'</p>').join('');
  }catch(err){target.textContent=err.message;}
}
function settingsForm() {
  const s = state.data.settings;
  const manualFields = a => ['five_hour','seven_day'].map(w => {
    const x = s.quotaManual?.[a]?.[w] || {}, dt = x.reset ? new Date(new Date(x.reset).getTime()-new Date(x.reset).getTimezoneOffset()*60000).toISOString().slice(0,16) : '';
    return `<div class="field-grid"><div class="field"><label>${w === 'five_hour' ? '5시간' : '위클리'} 잔여량 (%)</label><input type="number" min="0" max="100" step="0.1" data-quota-agent="${a}" data-quota-window="${w}" data-quota-field="remaining" value="${x.remaining ?? ''}" placeholder="자동 조회"></div><div class="field"><label>초기화 예정 · 기기 현지 시각</label><input type="datetime-local" data-quota-agent="${a}" data-quota-window="${w}" data-quota-field="reset" value="${dt}"></div></div>`;
  }).join('');
  modal('연결 및 설정', `<form id="settings-form"><div class="settings-tabs" role="tablist" aria-label="설정 항목">${[['agents','에이전트 연결'],['usage','사용량'],['general','일반']].map(([id,label],i) => `<button type="button" id="settings-tab-${id}" class="settings-tab ${i === 0 ? 'selected' : ''}" role="tab" aria-selected="${i === 0}" aria-controls="settings-panel-${id}" data-action="settings-tab" data-tab="${id}">${label}</button>`).join('')}</div>
  <section id="settings-panel-agents" class="settings-panel" data-panel="agents" role="tabpanel" aria-labelledby="settings-tab-agents"><h3>사용할 에이전트</h3><div class="agent-checks">${Object.entries(names).map(([a,n]) => `<label class="check-label"><input type="checkbox" name="enabled-agent" value="${a}" ${enabledAgents().includes(a) ? 'checked' : ''}> ${esc(n)}</label>`).join('')}</div><p class="help">1~3개를 선택하세요. 각 사용자가 설치·로그인한 CLI로 실행합니다.</p><div class="field-grid">${Object.entries(names).map(([a,n]) => `<div class="cli-settings"><h3>${esc(n)}</h3><div class="field"><label for="${a}-path">실행 명령 또는 경로</label><input id="${a}-path" value="${esc(s[a+'Path'] || a)}" placeholder="${a}"></div>${modelConfig(a,s[a+'Model'] || '',s[a+'Effort'] || 'medium','settings',a+'-model')}</div>`).join('')}</div><div class="field top-space"><label for="agy-transport">AGY 권한 연결</label><select id="agy-transport">${options([['acp','화면에서 권한 확인 · ACP'],['headless','비대화형 · 권한 확인 불가']],s.agyTransport)}</select></div><p class="help">Claude Code는 공식 MCP 권한 연동을 사용합니다. 상의는 읽기 전용이며, 만들기에서 요청된 권한은 대화에서 확인합니다. 기존 CLI 규칙도 적용됩니다.</p><button type="button" class="quiet" data-action="check-env">저장된 설정으로 설치 상태 확인</button><div id="env-result"></div></section>
  <section id="settings-panel-usage" class="settings-panel hidden" data-panel="usage" role="tabpanel" aria-labelledby="settings-tab-usage"><h3>잔여량·초기화 시각</h3><p class="help">메인 화면에 5시간·위클리를 함께 표시합니다. 직접 입력한 잔여량이 자동 조회값보다 우선하며, 비우면 자동 조회를 사용합니다. 초기화 시각만 입력해도 됩니다.</p>${Object.entries(names).map(([a,n],i) => `<details class="quota-settings" ${i === 0 ? 'open' : ''}><summary>${esc(n)}</summary>${manualFields(a)}</details>`).join('')}<p class="help">Claude 구독 잔여량은 현재 수동 입력입니다. 수동값은 자동 갱신되지 않으며, 예정 시각이 지나면 갱신 필요로 표시합니다.</p></section>
  <section id="settings-panel-general" class="settings-panel hidden" data-panel="general" role="tabpanel" aria-labelledby="settings-tab-general"><h3>다른 기기에서 접속 · Tailscale</h3><div id="network-access" class="network-access" aria-live="polite">접속 주소 확인 중…</div><details class="top-space"><summary>접속 방식·주소 직접 지정</summary><p class="help">아래 설정은 저장 후 프로그램을 다시 실행하면 적용됩니다. 일반 Tailscale 앱은 자동 연결을 사용하세요. userspace는 별도 tailscaled를 그 방식으로 실행한 경우에만 선택하세요.</p><div class="field"><label for="tailscale-mode">연결 방식</label><select id="tailscale-mode">${options([['auto','자동 · Tailscale IP 직접 연결'],['userspace','Userspace · localhost 전달'],['off','다른 기기 접속 끄기']],s.tailscaleMode||'auto')}</select></div><div class="field"><label for="tailscale-ip">실행 기기의 Tailscale IP (자동 감지 시 비워 둠)</label><input id="tailscale-ip" value="${esc(s.tailscaleIP||'')}" placeholder="예: 100.x.x.x" autocapitalize="off" spellcheck="false"></div><div class="field"><label for="tailscale-socket">tailscaled 소켓 경로 (별도 데몬 사용 시 선택)</label><input id="tailscale-socket" value="${esc(s.tailscaleSocket||'')}" placeholder="직접 실행한 데몬의 --socket 경로" autocapitalize="off" spellcheck="false"></div></details><hr><div class="field"><label for="injection-language">자동 주입 언어</label><select id="injection-language">${options([['ko','한국어'],['en','영어 · 내부 안내문과 새 요약']],s.injectionLanguage || 'ko')}</select><p class="help">영어를 선택하면 자동 안내문과 새 구조·인계 요약에 적용합니다. 대화·결정 질문은 한국어이며, 직접 쓴 요청·지침·기존 메모·참고 파일은 그대로 유지합니다. 추가 번역 호출은 없습니다.</p></div><div class="field"><label for="execution-mode">실행 방식</label><select id="execution-mode">${options([['live','실제 실행'],['simulation','체험 실행 · AI 호출과 파일 변경 없음']],s.executionMode)}</select></div><div class="field"><label for="max-concurrent">동시 작업 수</label><select id="max-concurrent">${options([1,2,3,4].map(n=>[String(n),n+'개']),String(s.maxConcurrent))}</select><p class="help">같은 폴더의 작업은 순서대로 실행합니다.</p></div><div class="field"><label for="default-preset">새 프로젝트 기본 프리셋</label><select id="default-preset">${presetOptions(s.defaultPresetId)}</select></div></section>
  <div class="modal-footer settings-save"><span>변경 후 설정 저장을 눌러 주세요.</span><button type="submit" class="primary">설정 저장</button></div></form>`);
  refreshNetwork().catch(()=>{});
}
function knowledgeForm() {
  const p = currentProject(); if (!p) throw new Error('프로젝트를 선택해 주세요.');
  modal('프로젝트 구조·내용 정리', `<p class="help">프로젝트의 모든 대화방에서 불러올 수 있는 정리 문서입니다. AI 갱신은 파일을 읽고 이 문서만 갱신하며 사용량이 소모됩니다. 원본 코드가 바뀌면 다시 갱신하세요.</p><p class="help">마지막 갱신: ${esc(date(p.knowledgeUpdatedAt) || '없음')} · ${fmt((p.knowledge || '').length)}자</p><form id="knowledge-form"><textarea id="knowledge-content" rows="16" maxlength="60000" aria-label="구조·내용 정리 문서" placeholder="목적, 폴더·파일별 역할, 실행 방법, 핵심 동작, 미완성 사항">${esc(p.knowledge || '')}</textarea><div class="modal-footer"><button type="button" class="quiet" data-action="copy-knowledge">복사</button><button type="submit" class="primary">문서 저장</button></div></form><hr><div class="input-row"><select id="knowledge-agent" aria-label="프로젝트 정리 담당자">${options(agentOptions(),enabledAgents()[0])}</select><button class="quiet" data-action="generate-knowledge" ${currentRoom() ? '' : 'disabled'}>AI로 갱신</button></div><p class="help">AI 갱신은 저장된 문서를 바탕으로 실행합니다. 편집했다면 먼저 저장하세요. 새 대화방에서는 문서를 자동 포함하지 않습니다. 컨텍스트에서 포함 여부를 선택하세요.</p>`);
}
function downloadJSON(value, filename) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2) + '\n'], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = filename; document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function presetsList() {
  modal('협업 프리셋', `<div class="preset-toolbar"><button class="primary" data-action="new-preset">＋ 새로 만들기</button><button class="quiet" data-action="import-presets">파일 가져오기</button><button class="quiet" data-action="export-presets" ${state.data.presets.length ? '' : 'disabled'}>전체 내보내기</button></div><p class="help">프리셋은 별도 JSON 파일로 관리합니다. 처음 설치하면 비어 있습니다. 직접 만들거나 받은 파일을 가져오세요. 가져오기는 기존 프리셋을 덮어쓰지 않고 복사본으로 추가합니다.</p>${state.data.presets.length ? state.data.presets.map(p => `<div class="preset-card"><h3>${esc(p.name)}${p.id === state.data.settings.defaultPresetId ? '<span class="pill">기본값</span>' : ''}</h3><p>${esc(p.description)}</p><div class="preset-flow">${p.steps.filter(s => s.enabled).map(s => `${esc(s.name)} (${esc(names[s.agent])})`).join(' → ')}</div><div class="preset-controls"><button data-action="edit-preset" data-id="${esc(p.id)}">편집</button><button data-action="duplicate-preset" data-id="${esc(p.id)}">복제</button><button data-action="export-presets" data-id="${esc(p.id)}">파일로 저장</button><button class="danger" data-action="delete-preset" data-id="${esc(p.id)}">삭제</button>${p.id !== state.data.settings.defaultPresetId ? `<button class="default" data-action="default-preset" data-id="${esc(p.id)}">기본값으로</button>` : ''}</div></div>`).join('') : '<div class="preset-empty"><h3>등록된 프리셋이 없습니다</h3><p>단독 대화는 바로 사용할 수 있습니다. 단계별 실행은 프리셋을 가져오거나 만든 뒤 사용할 수 있습니다.</p></div>'}`);
}
function stepEditor(s, index) {
  return `<section class="step-editor" data-index="${index}"><div class="step-editor-head"><input type="checkbox" data-field="enabled" ${s.enabled ? 'checked' : ''} aria-label="단계 사용"><input type="text" data-field="name" value="${esc(s.name)}" aria-label="단계 이름"><button type="button" data-action="move-step" data-index="${index}" data-dir="-1" ${index === 0 ? 'disabled' : ''} aria-label="단계 위로">↑</button><button type="button" data-action="move-step" data-index="${index}" data-dir="1" ${index === state.editPreset.steps.length - 1 ? 'disabled' : ''} aria-label="단계 아래로">↓</button><button type="button" data-action="remove-step" data-index="${index}" aria-label="단계 삭제">×</button></div><div class="field-grid"><div class="field"><label>단계 역할</label><select data-field="role">${options(Object.entries(roleNames), s.role)}</select></div><div class="field"><label>담당 AI</label><select data-field="agent">${options(Object.entries(names), s.agent)}</select></div><div class="field"><label>전달 범위</label><select data-field="scope">${options([['broad', '넓게 — 구조·자료 포함'], ['focused', '집중 — 지시·관련 자료']], s.scope)}</select></div></div>${modelConfig(s.agent,s.model || '',s.effort,'preset')}<details><summary>단계별 추가 지시문</summary><div class="field"><label>추가 지시문</label><textarea data-field="instruction" placeholder="이 단계에서 특별히 지켜야 할 사항">${esc(s.instruction || '')}</textarea></div></details></section>`;
}
function presetForm(id, duplicate = false) {
  const base = state.data.presets.find(p => p.id === id);
  state.editPreset = base ? { ...structuredClone(base), steps: structuredClone(base.steps) } : { name: '', description: '', maxRounds: 2, checkin: false, steps: [{ name: '분석·설계', role: 'plan', agent: enabledAgents()[0], scope: 'broad', effort: 'medium', enabled: true, instruction: '' }] };
  if (duplicate) { delete state.editPreset.id; state.editPreset.name += ' 복사'; }
  renderPresetForm(); refreshModels().catch(()=>{});
}
function renderPresetForm() {
  const p = state.editPreset;
  modal(p.id ? '프리셋 편집' : '새 프리셋', `<form id="preset-form"><div class="field"><label for="preset-name">프리셋 이름</label><input id="preset-name" required value="${esc(p.name)}" placeholder="나만의 협업 방식"></div><div class="field"><label for="preset-description">설명</label><input id="preset-description" value="${esc(p.description)}"></div><label class="check-label"><input id="preset-auto-assign" type="checkbox" ${p.autoAssign ? 'checked' : ''}> 선택한 에이전트 조합에 맞춰 역할 자동 배정</label><p class="help">체크를 끄면 아래에 저장한 담당자를 사용합니다. 자동 배정으로 담당자가 바뀌면 다른 CLI의 모델 ID는 지워집니다. 이번 실행 조정이 우선합니다.</p><h3>실행 순서</h3><p class="help">자동 보완은 앞선 검수에서 보완이 필요하다고 판단했을 때만 실행하고, 같은 검수를 다시 거칩니다. 분석·UI/UX 구성·검수·대화 역할은 파일을 수정하지 않습니다.</p><div id="preset-steps">${p.steps.map(stepEditor).join('')}</div><button type="button" class="quiet full" data-action="add-step">＋ 단계 추가</button><div class="field top-space"><label for="preset-rounds">최대 자동 보완 횟수</label><select id="preset-rounds">${options([1, 2, 3, 4, 5].map(n => [String(n), `${n}회`]), String(p.maxRounds))}</select></div><label class="check-label"><input id="preset-checkin" type="checkbox" ${p.checkin ? 'checked' : ''}> 각 단계 전 고정 확인 (이전 버전 호환 옵션)</label><div class="modal-footer"><button type="button" class="quiet" data-action="presets">목록으로</button><button type="submit" class="primary">프리셋 저장</button></div></form>`, 'PRESET EDITOR');
}
function collectPreset() {
  const p = state.editPreset; p.autoAssign = $('#preset-auto-assign').checked; p.name = $('#preset-name').value; p.description = $('#preset-description').value; p.maxRounds = Number($('#preset-rounds').value); p.checkin = $('#preset-checkin').checked;
  $$('.step-editor').forEach(el => { const s = p.steps[Number(el.dataset.index)]; el.querySelectorAll('[data-field]').forEach(input => { s[input.dataset.field] = input.type === 'checkbox' ? input.checked : input.value; }); }); return p;
}
async function openPicker({ path = '', file = false, callback }) {
  state.picker = { file, callback, path: '' }; $('#picker-create-form').classList.add('hidden'); $('#picker-new-name').value=''; $('#picker-create-status').textContent=''; $('#picker-title').textContent = file ? '참고 파일 선택' : '작업 폴더 선택'; $('#picker-help').textContent = file ? '텍스트 파일을 클릭하면 참고 자료에 추가합니다.' : '사용할 폴더를 열고 선택해 주세요.'; $('#picker-select').classList.toggle('hidden', file);
  if (!$('#picker').open) $('#picker').showModal(); await loadPicker(path);
}
let pickerRequest=0;
async function loadPicker(path) {
  const picker=state.picker, request=++pickerRequest;$('#picker-select').disabled=true;$('#picker-new').disabled=true;picker.path='';$('#picker-create-form').classList.add('hidden');$('#picker-create-status').textContent='';
  try {
    const query=[...(path?['dir='+encodeURIComponent(path)]:[]),...(!picker.file?['purpose=project']:[])].join('&');
    const data=await api('/api/browse'+(query?'?'+query:''));if(state.picker!==picker||request!==pickerRequest)return;
    picker.path=data.path;picker.parent=data.parent;$('#picker-path').value=data.path;
    const places=[...(data.locations||[]),...data.drives.map(d=>({label:d,path:d,available:true}))];
    $('#picker-drives').innerHTML=places.map(d=>`<button type="button" data-action="picker-dir" data-path="${esc(d.path)}" ${d.available===false?'disabled':''} title="${esc(d.path)}">${esc(d.label)}${d.available===false?' · 접근 불가':''}</button>`).join('');
    $('#picker-storage-note').textContent=data.notice||'';
    $('#picker-items').innerHTML=data.entries.filter(e=>e.directory||picker.file).map(e=>`<button type="button" class="picker-entry" data-action="${e.directory?'picker-dir':'picker-file'}" data-path="${esc(e.path)}" ${e.unavailable?'disabled':''}><span>${e.directory?'▱':'·'}</span>${esc(e.name)}${e.directory?' /':''}</button>`).join('')||'<p class="help">폴더가 비어 있습니다.</p>';
  }catch(err){if(state.picker===picker&&request===pickerRequest)$('#picker-storage-note').textContent=err.message;throw err;}
  finally{if(state.picker===picker&&request===pickerRequest){$('#picker-select').disabled=!picker.path;$('#picker-new').disabled=!picker.path;}}
}
async function createPickerFolder(){
  const picker=state.picker,parent=picker?.path,name=$('#picker-new-name').value;
  if(!parent||picker.creating)return;
  picker.creating=true;const controls=[...$('#picker').querySelectorAll('button,input')].map(el=>[el,el.disabled]);controls.forEach(([el])=>el.disabled=true);$('#picker-create-status').textContent='폴더를 만들고 있습니다…';
  try{const result=await api('/api/directories',{parent,name});if(state.picker===picker){await loadPicker(result.path);$('#picker-new-name').value='';$('#picker-create-status').textContent=picker.file?'새 폴더를 열었습니다.':'새 폴더를 열었습니다. 이 폴더 선택을 눌러 사용하세요.';}}
  catch(err){$('#picker-create-status').textContent=err.message;}
  finally{picker.creating=false;controls.forEach(([el,disabled])=>el.disabled=disabled);if(!picker.path){$('#picker-new').disabled=true;$('#picker-select').disabled=true;}}
}
function jobsModal() {
  const activeJobs = state.data.jobs.filter(isActive), recent = state.data.jobs.filter(j => !isActive(j)).slice(-15).reverse();
  modal('진행 중인 작업', `<p class="help">최대 ${state.data.settings.maxConcurrent}개 작업을 동시에 진행합니다. 같은 폴더를 쓰는 작업은 순서대로 실행합니다.</p>${[...activeJobs, ...recent].map(j => `<article class="job-list-card">${badge(j.status)} ${j.simulation ? '<span class="pill demo">체험</span>' : ''}<h3>${esc(j.inputDeleted ? '(입력 삭제됨)' : j.task.slice(0, 160))}</h3><p>${esc(state.data.projects.find(p => p.id === j.projectId)?.name)} / ${esc(state.data.rooms.find(r => r.id === j.roomId)?.name)} · ${date(j.createdAt)}</p><button data-action="go-job" data-room="${esc(j.roomId)}">대화 열기</button>${isActive(j) ? `<button class="danger" data-action="stop" data-id="${esc(j.id)}">${j.status === 'queued' ? '대기 취소' : '중단'}</button>` : ''}</article>`).join('') || '<p class="help">아직 작업이 없습니다.</p>'}`, 'TASKS');
}
function quotaRows(agent, period = state.data.settings.quotaWindow) { return window.StudioQuota.rows(agent, state.quotas[agent]?.data, period, state.data.settings.quotaManual); }
function ringMarkup(row, agent) {
  const known = row.remaining != null && !row.expired, value = known ? Math.max(0, Math.min(100, Number(row.remaining))) : 0;
  const center = row.expired ? '갱신' : known ? Math.round(value) + '%' : row.count != null ? fmt(row.count) : '—';
  return `<span class="quota-ring ${known && value < 20 ? 'low' : ''}" role="img" aria-label="${esc(row.name)} ${known ? Math.round(value) + '% 남음' : row.expired ? '갱신 필요' : '백분율 미제공'}"><svg viewBox="0 0 80 80" aria-hidden="true"><circle class="ring-track" cx="40" cy="40" r="32"/><circle class="ring-fill ${esc(agent)}" cx="40" cy="40" r="32" stroke-dasharray="201.062" stroke-dashoffset="${(201.062 * (1-value/100)).toFixed(3)}" transform="rotate(-90 40 40)"/></svg><strong>${center}</strong></span>`;
}
function renderQuotas() {
  $('#quota-cards').dataset.agents=String(enabledAgents().length);
  const node = $('#quota-cards'); if (!node || !state.data) return;
  node.innerHTML = enabledAgents().map(agent => {
    const data = state.quotas[agent]?.data;
    const periods = ['five_hour','seven_day'].map(period => ({ period, ...window.StudioQuota.summary(agent, data, period, state.data.settings.quotaManual) }));
    return `<button id="quota-${agent}" class="quota-card quota-circular" data-action="quota-detail" data-agent="${agent}" title="${esc(names[agent])} 사용량 상세"><span class="quota-provider"><b>${esc(names[agent])}</b><small title="한 기간에 여러 한도가 있으면 가장 적게 남은 한도를 표시합니다.">잔여량${periods.some(row => row.limitCount > 1) ? ' · 최저 한도 기준' : ''}</small></span><span class="quota-rings quota-pair">${periods.map(row => `<span class="quota-item" data-quota-period="${row.period}"><span class="quota-item-name">${esc(row.name)}${row.manual ? ' · 수동' : ''}</span>${ringMarkup(row,agent)}<small class="quota-countdown" data-reset-clock="${esc(row.reset)}" title="${row.reset ? esc(new Date(row.reset).toLocaleString('ko-KR')) : ''}">${row.reset ? esc(quotaCountdown(row.reset)) : row.limitCount ? (compactLayout()?'시각 미제공':'초기화 시각 미제공') : (compactLayout()?'미제공':'사용량 미제공')}</small>${row.limitCount > 1 ? '<small class="quota-source-note" title="해당 기간에 여러 한도가 있으면 남은 비율이 가장 낮은 한도를 표시합니다.">가장 적게 남은 한도</small>' : ''}</span>`).join('')}</span></button>`;
  }).join(''); renderAgentActivity();
}
async function refreshQuotas() {
  $$('.quota-value').forEach(el => el.textContent = '사용량 확인 중…');
  try { state.quotas = await api('/api/quotas?refresh=1'); renderQuotas(); } catch (err) { renderQuotas(); throw err; }
}
function quotaDetail(agent) {
  const result = state.quotas[agent], rows = ['five_hour','seven_day'].flatMap(period => quotaRows(agent,period).map(r => ({ ...r, periodLabel: period === 'five_hour' ? '5시간' : '위클리' }))), pJobs = state.data.jobs.filter(j => j.projectId === state.projectId && !j.simulation);
  const sum = pJobs.reduce((n, j) => n + j.steps.filter(s => s.agent === agent).reduce((m, s) => m + Number(s.usage?.input_tokens || s.usage?.inputTokens || s.usage?.promptTokenCount || 0) + Number(s.usage?.output_tokens || s.usage?.outputTokens || s.usage?.candidatesTokenCount || 0), 0), 0);
  modal(names[agent] + ' 사용량', `<p class="help">메인 화면에는 5시간·위클리를 하나씩 표시합니다. 같은 기간에 여러 한도가 있으면 남은 비율이 가장 낮은 한도를 표시하고, 아래에는 모든 항목을 보여줍니다. 아래 토큰 기록은 이 프로그램에서 받은 실행 결과만 집계합니다.</p>${!result && !rows.length ? '<div class="notice">상단의 사용량 새로고침을 눌러 주세요.</div>' : !result?.ok && !rows.length ? `<div class="error-box">${esc(result?.error || '조회 전')}<br>${agent === 'agy' ? 'agy usage --json을 지원하는 버전인지, 구독 계정으로 로그인했는지 확인해 주세요.' : agent === 'claude' ? '설정에서 잔여량·초기화 예정 시각을 입력해 주세요.' : 'Codex 로그인 상태와 app-server 지원 버전을 확인해 주세요.'}</div>` : rows.map(r => `<div class="quota-detail-row"><strong>${esc(r.periodLabel)} · ${esc(r.name)} · ${r.expired ? '갱신 필요' : r.remaining != null ? Math.round(r.remaining) + '% 남음' : r.count != null ? fmt(r.count) + '회 남음' : '잔여량 미제공'}${r.manual ? ' (수동)' : ''}</strong>${ringMarkup(r, agent)}<p>${r.reset ? esc(window.StudioQuota.countdown(r.reset)) + '<br>초기화: ' + esc(date(r.reset)) : '초기화 시각이 제공되지 않았습니다.'}</p></div>`).join('') || '<div class="notice">알려진 잔여량 필드를 찾지 못했습니다. 아래 공식 응답을 확인해 주세요.</div>'}<div class="usage-grid"><div><small>프로그램 전체 기록 · ${esc(names[agent])}</small>${fmt((state.data.totals[agent]?.input || 0) + (state.data.totals[agent]?.output || 0))} 토큰</div><div><small>현재 프로젝트 기록 · ${esc(names[agent])}</small>${fmt(state.data.projectTotals?.[state.projectId]?.[agent] ? state.data.projectTotals[state.projectId][agent].input + state.data.projectTotals[state.projectId][agent].output : sum)} 토큰</div></div>${result ? `<p class="help">마지막 조회: ${date(result.checkedAt)}</p><details><summary class="help">공식 조회 응답 보기</summary><pre class="raw-output">${esc(JSON.stringify(result.data || {}, null, 2))}</pre></details>` : ''}<div class="modal-footer"><span>체험 실행 수치는 사용 기록에서 제외합니다.</span><button class="quiet" data-action="settings">수동 설정</button><button class="primary" data-action="refresh-quota-detail" data-agent="${agent}">새로고침</button></div>`, 'SUBSCRIPTION');
}
async function stepDetail(jobId, stepId) {
  const job = await api('/api/jobs/' + jobId), step = job.steps.find(s => s.id === stepId); if (!step) return;
  modal(`${names[step.agent]} · 전달 내용과 실행 기록`, `<p class="help">이 단계에 프로그램이 전달한 내용입니다. 재개한 CLI 세션에는 이전 대화와 CLI 자체 지침이 추가로 들어 있을 수 있습니다.</p><details open><summary class="help">전달한 요청</summary><pre class="raw-output">${esc(step.prompt || '')}</pre></details><details><summary class="help">실행 명령</summary><pre class="raw-output">${esc(step.command || '')}</pre></details><details><summary class="help">도구 실행 기록</summary><pre class="raw-output">${esc(JSON.stringify(step.tools || [], null, 2))}</pre></details><details><summary class="help">연결 로그</summary><pre class="raw-output">${esc((step.logs || []).map(l => l.text).join('\n'))}</pre></details>`, 'DETAILS');
}
async function action(el) {
  const d = el.dataset;
  switch (d.action) {
    case 'refresh-models': await refreshModels(d.agent || undefined,true); break;
    case 'knowledge': knowledgeForm(); break;
    case 'copy-address': await copyText(d.address); toast('주소를 복사했습니다.'); break;
    case 'copy-knowledge': await copyText($('#knowledge-content').value); toast('정리 문서를 복사했습니다.'); break;
    case 'generate-knowledge': if ($('#knowledge-content').value !== (currentProject().knowledge || '')) throw new Error('편집 내용을 먼저 저장해 주세요.'); await api('/api/jobs', { roomId: state.roomId, mode: 'project-summary', summaryAgent: $('#knowledge-agent').value, task: '프로젝트 구조와 내용을 확인하여 저장할 정리 문서를 갱신해 주세요.' }); $('#modal').close(); await refresh(); break;
    case 'jump-job': document.querySelector('[data-job="' + CSS.escape(d.id) + '"]').scrollIntoView({behavior:'smooth',block:'center'}); break;
    case 'settings-tab': $$('.settings-panel').forEach(p => p.classList.toggle('hidden', p.dataset.panel !== d.tab)); $$('.settings-tab').forEach(b => { b.classList.toggle('selected',b.dataset.tab === d.tab); b.setAttribute('aria-selected',b.dataset.tab === d.tab); }); $('#modal-body').scrollTop = 0; break;
    case 'menu': $('#app').classList.toggle('menu-open'); $('.mobile-menu').setAttribute('aria-expanded',$('#app').classList.contains('menu-open')); break;
    case 'git-clone': if(!gitBusy)gitCloneForm(); break;
    case 'project-git': if(!gitBusy)await gitPanel(); break;
    case 'git-refresh': if(!gitBusy)await gitPanel(gitProjectId); break;
    case 'git-op': await gitOperation(d.op); break;
    case 'git-pick-parent': await openPicker({path:$('#git-parent').value,callback:path=>{$('#git-parent').value=path;}}); break;
    case 'new-project': if(!gitBusy)projectForm(); break;
    case 'edit-project': projectForm(d.id); break;
    case 'select-project': await switchProject(d.id); break;
    case 'select-room': switchRoom(d.id); break;
    case 'new-room': await newRoom(d.project || state.projectId); break;
    case 'close-modal': if(!gitBusy)$('#modal').close(); break;
    case 'settings': settingsForm(); break;
    case 'toggle-quotas': $('#app').classList.toggle('quotas-collapsed'); $('#quota-collapse').textContent = $('#app').classList.contains('quotas-collapsed') ? '사용량 펼치기' : '사용량 접기'; $('#quota-collapse').setAttribute('aria-expanded', !$('#app').classList.contains('quotas-collapsed')); break;
    case 'decision-mode': await api('/api/rooms/' + state.roomId, { decisionMode: d.policy }); await refresh(); toast(d.policy === 'consult' ? '새로운 결정이 생기면 질문합니다. 진행 중인 호출에는 다음 AI 호출부터 적용합니다.' : '자동 진행으로 변경했습니다. 대기 중인 결정 질문은 권장안을 바탕으로 진행합니다.'); break;
    case 'decision-choice': { const job = state.data.jobs.find(j => j.id === d.job); const field = $('#note-decision-' + d.job); field.value = job.pendingDecision.options[Number(d.index)]; field.focus(); break; }
    case 'answer-decision': await api('/api/jobs/' + d.job + '/decision', { id: d.id, answer: $('#note-decision-' + d.job).value }); await refresh(); break;
    case 'import-presets': $('#preset-import').value = ''; $('#preset-import').click(); break;
    case 'export-presets': downloadJSON(await api('/api/presets/export' + (d.id ? '?id=' + encodeURIComponent(d.id) : '')), d.id ? 'AI-Crossbreeder-Preset.json' : 'AI-Crossbreeder-Presets.json'); break;
    case 'presets': presetsList(); break;
    case 'queue': jobsModal(); break;
    case 'switch-workmode': if (d.agent) state.mode = d.agent; await api('/api/rooms/' + state.roomId, { workMode: d.workmode }); await refresh(); $('#message').placeholder = d.workmode === 'build' ? '상의한 내용을 바탕으로 만들 작업을 적어 주세요.' : '먼저 상의할 내용을 적어 주세요.'; $('#message').focus(); toast(d.workmode === 'build' ? '같은 대화에서 만들기 모드로 전환했습니다. 다음 메시지부터 적용됩니다.' : '상의 모드로 전환했습니다. 다음 메시지부터 적용됩니다.'); break;
    case 'toggle-room-permissions': await api('/api/rooms/' + state.roomId, { allowPermissions: !currentRoom().allowPermissions }); await refresh(); break;
    case 'permission-answer': await api('/api/jobs/' + d.job + '/permissions/' + d.id, { optionId: d.option || null, rememberForRoom: d.remember === 'true' }); await refresh(); break;
    case 'mode': state.mode = d.mode; renderComposer(); break;
    case 'toggle-context': $('#app').classList.toggle('context-open'); $('#context-toggle').setAttribute('aria-expanded', $('#app').classList.contains('context-open')); if (!$('#app').classList.contains('context-open')) $('#context-toggle').focus(); break;
    case 'suggest': state.mode = d.mode; $('#message').value = d.text; renderComposer(); $('#message').focus(); break;
    case 'execution-settings': executionSettings(); break;
    case 'execution-stages': collectExecution(); for (const row of state.executionDraft.rows) row.enabled = d.selection === 'all' || (d.selection === 'review' ? row.role === 'review' : ['build', 'review', 'fix'].includes(row.role)); renderExecutionSettings(); break;
    case 'execution-bulk': collectExecution(); for (const row of state.executionDraft.rows) { const agent = d.agent === 'swap' ? enabledAgents()[(enabledAgents().indexOf(row.agent) + 1) % enabledAgents().length] : d.agent; if (agent !== row.agent) { row.agent = agent; row.model = ''; } } renderExecutionSettings(); break;
    case 'execution-defaults': executionSettings(true); break;
    case 'execution-reset': delete state.execution[executionKey()]; $('#modal').close(); renderComposer(); break;
    case 'execution-quota': await refreshQuotas(); renderExecutionQuotas(); break;
    case 'edit-current-preset': presetForm($('#preset-select').value); break;
    case 'edit-preset': presetForm(d.id); break;
    case 'new-preset': presetForm(); break;
    case 'duplicate-preset': presetForm(d.id, true); break;
    case 'default-preset': await api('/api/settings', { defaultPresetId: d.id }); await refresh(); presetsList(); break;
    case 'delete-preset': if (confirm('이 프리셋을 삭제하시겠습니까?')) { await api('/api/presets/' + d.id, {}, 'DELETE'); await refresh(); presetsList(); } break;
    case 'add-step': collectPreset(); if (state.editPreset.steps.length >= 12) throw new Error('단계는 최대 12개까지 추가할 수 있습니다.'); state.editPreset.steps.push({ name: '새 단계', role: 'direct', agent: enabledAgents()[0], scope: 'focused', effort: 'medium', enabled: true, instruction: '' }); renderPresetForm(); break;
    case 'remove-step': collectPreset(); state.editPreset.steps.splice(Number(d.index), 1); renderPresetForm(); break;
    case 'move-step': { collectPreset(); const i = Number(d.index), j = i + Number(d.dir); [state.editPreset.steps[i], state.editPreset.steps[j]] = [state.editPreset.steps[j], state.editPreset.steps[i]]; renderPresetForm(); break; }
    case 'pick-project-folder': await openPicker({ path: $('#project-folder').value, callback: path => { $('#project-folder').value = path; } }); break;
    case 'picker-new': $('#picker-create-form').classList.remove('hidden');$('#picker-new-name').focus(); break;
    case 'picker-create-cancel': $('#picker-create-form').classList.add('hidden');$('#picker-create-status').textContent=''; break;
    case 'picker-go': await loadPicker($('#picker-path').value); break;
    case 'picker-up': await loadPicker(state.picker.parent); break;
    case 'picker-dir': await loadPicker(d.path); break;
    case 'picker-select': state.picker.callback(state.picker.path); $('#picker').close(); break;
    case 'picker-file': state.picker.callback(d.path); $('#picker').close(); break;
    case 'close-picker': $('#picker').close(); break;
    case 'add-context-file': {
      const folder = currentProject().folder;
      await openPicker({ path: folder, file: true, callback: file => {
        const normalize = s => s.replace(/\\/g, '/').replace(/\/$/, ''); const root = normalize(folder), selected = normalize(file);
        if (!selected.startsWith(root + '/')) return toast('현재 프로젝트 안의 파일을 선택해 주세요.');
        const rel = selected.slice(root.length + 1); if (!state.files.includes(rel)) state.files.push(rel); state.contextDirty = true; renderFiles();
      } }); break;
    }
    case 'remove-context-file': state.files.splice(Number(d.index), 1); state.contextDirty = true; renderFiles(); break;
    case 'save-context': await api('/api/rooms/' + state.roomId, { pinned: $('#context-pinned').value, summary: $('#context-summary').value, historyLimit: Number($('#context-limit').value), files: state.files, useProjectKnowledge: $('#use-project-knowledge').checked }); state.contextDirty = false; await refresh(); toast('저장했습니다. 다음 요청은 새 세션에서 이어집니다.'); break;
    case 'reset-context': if (state.contextDirty) throw new Error('편집 중인 컨텍스트를 먼저 저장해 주세요.'); if (confirm('현재 저장된 인계 메모·지침·자료로 새 AI 세션을 시작할까요? 이전 대화는 화면에 남고, 다음 요청에는 다시 첨부하지 않습니다.')) { await api('/api/rooms/' + state.roomId, { reset: true }); state.contextDirty = false; await refresh(); toast('다음 요청부터 새 세션으로 시작합니다.'); } break;
    case 'summarize': if (state.contextDirty) throw new Error('편집 중인 컨텍스트를 먼저 저장해 주세요.'); if (confirm('선택한 AI로 현재 대화를 요약하고 새 세션으로 이어갈까요? AI 사용량이 소모됩니다.')) { await api('/api/jobs', { roomId: state.roomId, mode: 'summary', summaryAgent: $('#summary-agent').value, task: '현재 대화의 확정 사항과 작업 상태를 다음 세션을 위한 인계 메모로 요약해 주세요.' }); await refresh(); } break;
    case 'rename-room': startRoomRename(d.id||state.roomId,d.location||'header'); break;
    case 'cancel-room-rename': cancelRoomRename(); break;
    case 'room-options': { const r = currentRoom(); modal('채팅방 이름 변경·관리', `<form id="room-form"><div class="field"><label for="rename-room">대화방 이름</label><input id="rename-room" value="${esc(r.name)}" required></div><div class="modal-footer"><button type="button" class="danger" data-action="delete-room" data-id="${esc(r.id)}">대화방 삭제</button><button class="primary" type="submit">이름 저장</button></div></form><p class="help">대화방 삭제 시 이 프로그램의 대화·실행 기록을 지웁니다. 프로젝트 파일과 CLI 원본 세션 파일은 지우지 않습니다.</p>`, 'CONVERSATION'); break; }
    case 'delete-room': if (confirm('이 대화방과 저장된 대화·실행 기록을 삭제하시겠습니까?')) { await api('/api/rooms/' + d.id, {}, 'DELETE'); delete state.drafts[d.id]; delete state.composerStates[d.id]; for (const key of Object.keys(state.execution)) if (key.startsWith(d.id + ':')) delete state.execution[key]; $('#modal').close(); await refresh(); } break;
    case 'delete-project': if (confirm('프로젝트를 목록에서 제거하고 대화·실행 기록을 삭제하시겠습니까? 실제 작업 폴더와 파일은 삭제하지 않습니다.')) { await api('/api/projects/' + d.id, {}, 'DELETE'); $('#modal').close(); await refresh(); } break;
    case 'stop': await api('/api/jobs/' + d.id + '/stop', {}); await refresh(); if ($('#modal-title').textContent === '진행 중인 작업' && $('#modal').open) jobsModal(); break;
    case 'approve': await api('/api/jobs/' + d.id + '/approve', { note: $('#note-' + d.id)?.value || '' }); await refresh(); break;
    case 'retry': { const j = state.data.jobs.find(j => j.id === d.id); await api('/api/jobs', { roomId: j.roomId, mode: j.mode, task: j.task, presetId: j.preset?.id, write: j.write, stageOverrides: j.executionOverrides?.stages || [], agentOptions: j.agentOptions || {}, summaryAgent: j.summaryAgent }); await refresh(); break; }
    case 'go-job': $('#modal').close(); switchRoom(d.room); break;
    case 'copy-step': { const j = state.data.jobs.find(j => j.id === d.job), s = j?.steps.find(s => s.id === d.step); if (s) { await copyText(s.text); toast('답변을 복사했습니다.'); } break; }
    case 'delete-message': { if (state.contextDirty) throw new Error('편집 중인 컨텍스트를 먼저 저장한 뒤 삭제해 주세요.'); const label = d.target === 'input' ? '이 입력' : d.target === 'output' ? '이 답변' : '이 입력과 모든 답변'; if (!confirm(label + '을 삭제하시겠습니까? 삭제 후 AI 세션과 인계 메모를 초기화하며 나머지 대화는 보존합니다.')) break; await api('/api/jobs/' + d.job + '/messages', { target: d.target, stepId: d.step }, 'DELETE'); state.contextDirty = false; await refresh(); toast('삭제했습니다. 다음 요청은 남은 대화로 새 세션에서 이어집니다.'); break; }
    case 'step-detail': await stepDetail(d.job, d.step); break;
    case 'git-detail': { const git = await api('/api/git?projectId=' + encodeURIComponent(state.projectId)); modal('변경된 파일', `<p class="help">${esc(git.branch || (git.isGitRepo ? 'Git 저장소' : 'Git 저장소가 아닙니다.'))}</p><pre class="raw-output">${esc(git.files.map(f => f.status + ' ' + f.file).join('\n') || '변경 목록 없음')}</pre><details><summary class="help">변경 내용 자세히</summary><pre class="raw-output">${esc(git.diff || 'Git이 추적하는 변경 내용이 없습니다. 새 파일은 목록에서 확인해 주세요.')}</pre></details>`, 'FILES'); break; }
    case 'quota': await refreshQuotas(); toast('사용량 조회를 마쳤습니다. 각 카드를 누르면 상세 내용을 볼 수 있습니다.'); break;
    case 'quota-detail': quotaDetail(d.agent); break;
    case 'refresh-quota-detail': await refreshQuotas(); quotaDetail(d.agent); break;
    case 'check-env': { el.disabled = true; $('#env-result').textContent = '설치 상태를 확인하고 있습니다…'; try { const info = await api('/api/env'); $('#env-result').innerHTML = Object.entries(info.clis).map(([key, x]) => `<div class="env-row"><b>${esc(names[key] || key)}</b><span>${x.installed ? esc(x.version) : '찾을 수 없음'}</span></div>`).join('') + `<p class="help">설치 여부만 확인합니다. 실제 로그인·모델 연결은 첫 요청에서 확인합니다.</p>${info.agyModels.length ? `<pre class="raw-output">${esc(info.agyModels.map(m => m.slug + ' ' + m.label).join('\n'))}</pre>` : ''}`; } finally { el.disabled = false; } break; }
  }
}
document.addEventListener('click', event => { const el = event.target.closest('[data-action]'); if (!el || el.disabled) return; if (el.tagName === 'BUTTON') event.preventDefault(); action(el).catch(err => toast(err.message)); });
document.addEventListener('submit', async event => {
  event.preventDefault(); const form = event.target;
  try {
    if(form.id==='picker-create-form') { await createPickerFolder(); return; }
    if (form.id === 'composer') return await send();
    if(form.id==='room-title-edit'||form.classList.contains('sidebar-rename-form'))return await saveRoomRename();
    if (form.id === 'project-form') {
      const p = await api('/api/projects', { id: form.dataset.id || undefined, name: $('#project-name').value, folder: $('#project-folder').value, presetId: $('#project-preset').value, instructions: $('#project-instructions').value });
      $('#modal').close(); await refresh(); await switchProject(p.id);
    } else if (form.id === 'knowledge-form') { await api('/api/projects/' + state.projectId + '/knowledge', { content: $('#knowledge-content').value }); await refresh(); knowledgeForm(); toast('정리 문서를 저장했습니다.');
    } else if (form.id === 'settings-form') {
      const enabled = $$('[name=enabled-agent]:checked').map(x => x.value); if (!enabled.length) throw new Error('에이전트를 하나 이상 선택해 주세요.');
      const quotaManual = {}; $$('[data-quota-field]').forEach(x => { const a=x.dataset.quotaAgent,w=x.dataset.quotaWindow; ((quotaManual[a] ||= {})[w] ||= {})[x.dataset.quotaField] = x.dataset.quotaField === 'reset' && x.value ? new Date(x.value).toISOString() : x.value; });
      await api('/api/settings', { ...Object.fromEntries(Object.keys(names).flatMap(a => [[a+'Path',$('#'+a+'-path').value],[a+'Model',$('#'+a+'-model').value],[a+'Effort',$('#'+a+'-model-effort').value]])), injectionLanguage: $('#injection-language').value, tailscaleMode:$('#tailscale-mode').value, tailscaleIP:$('#tailscale-ip').value, tailscaleSocket:$('#tailscale-socket').value, enabledAgents: enabled, quotaManual, agyTransport: $('#agy-transport').value, maxConcurrent: Number($('#max-concurrent').value), executionMode: $('#execution-mode').value, defaultPresetId: $('#default-preset').value }); state.execution = {}; state.quotas = {}; $('#modal').close(); await refresh(); state.models={}; refreshModels().catch(()=>{}); refreshQuotas().catch(err=>toast(err.message)); toast('설정을 저장했습니다.');
    } else if (form.id === 'preset-form') { await api('/api/presets', collectPreset()); await refresh(); presetsList(); toast('프리셋을 저장했습니다.'); }
    else if (form.id === 'execution-form') {
      collectExecution(); const draft = state.executionDraft;
      const adjustment = draft.mode === 'pipeline' ? { stages: draft.rows.map(({ id, agent, model, effort, enabled }) => ({ id, agent, model, effort, enabled })) } : { agentOptions: Object.fromEntries(draft.rows.map(({ agent, model, effort }) => [agent, { model, effort }])) };
      if (draft.mode === 'pipeline' && !draft.rows.some(s => s.enabled)) throw new Error('실행할 단계를 하나 이상 선택해 주세요.');
      state.execution[draft.key] = adjustment; $('#modal').close(); renderComposer(); toast('다음 한 번의 실행에 적용합니다. 프리셋은 그대로 유지됩니다.');
    }
    else if (form.id === 'room-form') { await api('/api/rooms/' + state.roomId, { name: $('#rename-room').value }); $('#modal').close(); await refresh(); }
  } catch (err) { toast(err.message); }
});
$('#message').addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && (!compactLayout() || event.ctrlKey || event.metaKey)) { event.preventDefault(); send().catch(err => toast(err.message)); } });
$('#message').addEventListener('input', () => { rememberDraft(); resizeComposer(); renderComposer(); });
$('#composer-agent').addEventListener('change', event => { state.mode = event.target.value; renderComposer(); });
$('#composer-task').addEventListener('change', async event => {
  if (changingComposer) return;
  const mode = event.target.value, roomId = state.roomId;
  try {
    if (['compare','pipeline'].includes(mode)) { state.mode = mode; renderComposer(); }
    else { changingComposer = true; state.mode = $('#composer-agent').value || enabledAgents()[0]; currentRoom().workMode = mode; renderComposer(); await api('/api/rooms/' + roomId,{workMode:mode}); await refresh(); }
    if (state.roomId === roomId) $('#message').focus();
  } catch (err) { toast(err.message); await refresh(); }
  finally { changingComposer = false; renderComposer(); }
});
$('#composer-policy').addEventListener('change', async event => {
  if (changingComposer) return;
  const policy = event.target.value; changingComposer = true; currentRoom().decisionMode = policy; renderComposer();
  try { await action({dataset:{action:'decision-mode',policy}}); }
  catch (err) { toast(err.message); await refresh(); }
  finally { changingComposer = false; renderComposer(); }
});
$('#preset-select').addEventListener('change', renderComposer);
document.addEventListener('change', async event => {
  try {
    const input=event.target;
    if(input.matches('[data-runtime=enabled]')) updateStageControls();
    if(input.matches('[data-runtime=agent],[data-field=agent]')) {
      const row=input.closest('.execution-row,.step-editor'), kind=input.matches('[data-field=agent]')?'preset':'runtime';
      const old=row.querySelector('.model-config'),effort=old.querySelector('.model-effort').value;
      old.outerHTML=modelConfig(input.value,'',effortSets[input.value].includes(effort)?effort:'medium',kind); refreshModels(input.value).catch(()=>{});return;
    }
    const root=input.closest('.model-config');if(!root)return;
    const value=root.querySelector('[data-model-value]'),choice=root.querySelector('[data-model-choice]'),effort=root.querySelector('.model-effort');
    if(input.matches('[data-model-choice]')) { const manual=choice.value==='__custom__';value.classList.toggle('hidden',!manual);if(manual){value.focus();return;}value.value=choice.value; const supported=state.models[root.dataset.agent]?.models?.find(m=>m.id===value.value);const allowed=supported?.efforts?.length?supported.efforts:effortSets[root.dataset.agent];effort.innerHTML=effortChoices(root.dataset.agent,value.value,allowed.includes(effort.value)?effort.value:supported?.defaultEffort||allowed[0]); }

    if(root.dataset.modelKind==='composer' && (input.matches('[data-model-choice]') || input===value || input===effort)) await saveComposerModel(root);
  } catch(err) { toast(err.message); }
});
document.addEventListener('input',event=>{if(event.target.matches('[data-room-name]')&&state.roomRename)state.roomRename.name=event.target.value;});
$('#project-search').addEventListener('input', renderSidebar);
$('#context-content').addEventListener('input', event => { if (event.target.id !== 'summary-agent') state.contextDirty = true; });
$('#context-content').addEventListener('change', event => { if (event.target.id !== 'summary-agent') state.contextDirty = true; });
$('#picker-path').addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); loadPicker(event.target.value).catch(err => toast(err.message)); } });
for (const id of ['modal', 'picker']) $('#' + id).addEventListener('click', event => { if (event.target === event.currentTarget) { const r = event.currentTarget.getBoundingClientRect(); if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) event.currentTarget.close(); } });
const events = new EventSource('/api/events');
events.onopen = () => { $('#connection').textContent = '연결됨'; scheduleRefresh(); };
events.onerror = () => { $('#connection').textContent = '다시 연결 중'; };
events.onmessage = event => {
  const msg = JSON.parse(event.data);
  if (['step_delta', 'step_text', 'step_tool', 'step_activity'].includes(msg.type) && state.data) {
    const job = state.data.jobs.find(j => j.id === msg.runId), step = job?.steps.find(s => s.id === msg.stepId);
    if (!step) return scheduleRefresh();
    const applied = Activity.applyStepEvent(step, msg);
    if (applied.needsRefresh) scheduleRefresh();
    if (!applied.applied) return;
    if (job.roomId === state.roomId) scheduleTimeline();
    renderAgentActivity();
  } else if (msg.type === 'state_changed' || msg.type === 'connected') scheduleRefresh();
};
function restoreVisibleView() {
  if(document.hidden) return;
  refresh().catch(err=>toast(err.message));refreshQuotas().catch(()=>{});
}
document.addEventListener('visibilitychange',restoreVisibleView);
window.addEventListener?.('pageshow',restoreVisibleView);
setInterval(updateLiveClocks, 1000);

updateViewport();
refresh().then(() => { refreshModels().catch(err=>toast(err.message)); return refreshQuotas(); }).catch(err => toast(err.message));
setInterval(() => { if (!document.hidden) refreshQuotas().catch(() => {}); }, 300000);




$('#preset-import').addEventListener('change', async event => { const file = event.target.files?.[0]; if (!file) return; try { if (file.size > 1000000) throw new Error('프리셋 파일은 1MB 이하로 선택해 주세요.'); const result = await api('/api/presets/import', JSON.parse(await file.text())); await refresh(); presetsList(); toast(result.count + '개 프리셋을 가져왔습니다.'); } catch (err) { toast('가져오기 실패: ' + err.message); } });

document.addEventListener('keydown', event => {
  if(event.key==='Escape'&&state.roomRename){event.preventDefault();cancelRoomRename();return;}
  if (event.target.matches('.settings-tab') && ['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) { const tabs = $$('.settings-tab'), at = tabs.indexOf(event.target), next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length-1 : (at + (event.key === 'ArrowRight' ? 1 : tabs.length-1)) % tabs.length; event.preventDefault(); tabs[next].click(); tabs[next].focus(); }
  if (event.key === 'Escape' && !$('#modal').open && !$('#picker').open) { const context = $('#app').classList.contains('context-open'), menu = $('#app').classList.contains('menu-open'); $('#app').classList.remove('context-open','menu-open'); $('#context-toggle').setAttribute('aria-expanded','false'); $('.mobile-menu').setAttribute('aria-expanded','false'); if (context) $('#context-toggle').focus(); else if (menu) $('.mobile-menu').focus(); }
});
document.addEventListener('invalid', event => {
  const panel = event.target.closest('#settings-form .settings-panel');
  if (panel) action({dataset:{action:'settings-tab',tab:panel.dataset.panel}}).catch(err => toast(err.message));
}, true);
