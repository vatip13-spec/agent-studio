'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { CollaborationOrchestrator, parseReviewVerdict } = require('./orchestrator');
const { validateNetworkSettings } = require('./network-access');
const { browse } = require('./file-browser');
const { promptText } = require('./prompt-language');
const { parseDecision, decisionPrompt } = require('./decisions');
const { validateWorkspaceDir, getWorkspaceGitInfo } = require('./git-utils');

const uid = prefix => prefix + '-' + crypto.randomUUID();
const now = () => new Date().toISOString();
const active = job => ['queued', 'running', 'waiting_approval', 'waiting_permission', 'waiting_decision'].includes(job.status);
const AGENTS = ['agy', 'codex', 'claude'];
const ROLES = new Set(['plan', 'uiux', 'build', 'review', 'fix', 'direct']);
const text = (x, max = 200000) => String(x ?? '').slice(0, max);
const step = (name, role, agent, scope, effort = 'medium') => ({ id: uid('step'), name, role, agent, scope, effort, instruction: '', model: '', enabled: true });
function resolveSelectedPreset(preset, agents) {
  if (!preset?.autoAssign) return preset;
  const copy = structuredClone(preset);
  const build = agents.includes('codex') ? 'codex' : agents.includes('claude') ? 'claude' : agents[0];
  const reviewer = agents.includes('claude') && build !== 'claude' ? 'claude' : agents.find(a => a !== build) || build;
  const mapping = { plan: agents.includes('agy') ? 'agy' : agents[0], uiux: agents.includes('agy') ? 'agy' : agents[0], build, review: reviewer, fix: build };
  for (const cfg of copy.steps) { const target = mapping[cfg.role] || agents[0]; if (cfg.agent !== target) cfg.model = ''; cfg.agent = target; }
  return copy;
}
function validatePreset(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('프리셋 객체를 확인해 주세요.');
  if (!text(input.name, 100).trim()) throw new Error('프리셋 이름을 입력해 주세요.');
  if (!Array.isArray(input.steps) || !input.steps.length || input.steps.length > 12) throw new Error('단계는 1~12개로 구성해 주세요.');
  const steps = input.steps.map(s => {
    if (!ROLES.has(s.role) || !AGENTS.includes(s.agent)) throw new Error('단계 담당자나 역할을 확인해 주세요.');
    return { id: text(s.id, 80) || uid('step'), name: text(s.name, 100).trim() || '작업 단계', role: s.role, agent: s.agent,
      scope: s.scope === 'broad' ? 'broad' : 'focused', effort: ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultracode'].includes(s.effort) ? s.effort : 'medium',
      model: text(s.model, 150), instruction: text(s.instruction, 12000), enabled: s.enabled !== false };
  });
  if (new Set(steps.map(s => s.id)).size !== steps.length) throw new Error('단계 ID가 중복되었습니다.');
  const enabled = steps.filter(s => s.enabled);
  if (!enabled.length) throw new Error('실행할 단계를 하나 이상 켜 주세요.');
  const reviewIndex = enabled.findIndex(s => s.role === 'review');
  if (enabled.some((s, i) => s.role === 'fix' && (reviewIndex < 0 || i < reviewIndex))) throw new Error('자동 보완 단계는 검수 단계 뒤에 배치해 주세요.');
  if (enabled.filter(s => s.role === 'review').length > 1 || enabled.filter(s => s.role === 'fix').length > 1) throw new Error('검수·자동 보완 단계는 각각 하나씩 사용해 주세요.');
  return { id: text(input.id, 80) || uid('preset'), name: text(input.name, 100).trim(), description: text(input.description, 1000),
    autoAssign: input.autoAssign === true, maxRounds: Math.min(5, Math.max(1, Number(input.maxRounds) || 2)), checkin: !!input.checkin, steps };
}
function runtimeOptions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('이번 실행의 모델 설정을 확인해 주세요.');
  const result = {};
  if (value.agent !== undefined) {
    if (!AGENTS.includes(value.agent)) throw new Error('실행 담당자를 확인해 주세요.');
    result.agent = value.agent;
  }
  if (value.model !== undefined) {
    if (typeof value.model !== 'string' || value.model.length > 150 || /[\r\n]/.test(value.model)) throw new Error('모델 ID를 확인해 주세요.');
    result.model = value.model.trim();
  }
  if (value.effort !== undefined) {
    if (!['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultracode'].includes(value.effort)) throw new Error('추론 강도를 확인해 주세요.');
    result.effort = value.effort;
  }
  return result;
}
function applyExecutionOverrides(preset, overrides = []) {
  const copy = structuredClone(preset);
  if (!Array.isArray(overrides) || overrides.length > 12) throw new Error('이번 실행의 단계 설정을 확인해 주세요.');
  const seen = new Set();
  for (const override of overrides) {
    if (!override || typeof override !== 'object') throw new Error('단계 설정 형식이 올바르지 않습니다.');
    const target = copy.steps.find(s => s.id === override.id);
    if (!target || seen.has(override.id)) throw new Error('프리셋 단계가 변경되었습니다. 이번 실행 설정을 다시 열어 확인해 주세요.');
    seen.add(override.id);
    const options = runtimeOptions(override);
    if (options.agent && options.agent !== target.agent && options.model === undefined) options.model = '';
    if (override.enabled !== undefined) { if (typeof override.enabled !== 'boolean') throw new Error('단계 선택을 확인해 주세요.'); options.enabled = override.enabled; }
    Object.assign(target, options);
  }
  return overrides.length ? validatePreset(copy) : copy;
}
function defaultState() {
  return { version: 2, presetStorageVersion: 1, settings: { injectionLanguage: 'ko', enabledAgents: ['agy', 'codex'], quotaWindow: 'five_hour', quotaManual: {}, claudePath: 'claude', claudeModel: '', claudeEffort: 'medium', agyPath: 'agy', agyTransport: 'acp', codexPath: 'codex', agyModel: '', codexModel: '', agyEffort: 'medium', codexEffort: 'medium', maxConcurrent: 2, executionMode: 'live', defaultPresetId: '' }, projects: [], rooms: [], jobs: [], presets: [] };
}
function overlaps(a, b) {
  if (process.platform === 'win32') { a = a.toLowerCase(); b = b.toLowerCase(); }
  const rel = path.relative(a, b), reverse = path.relative(b, a);
  const within = p => !p || (p !== '..' && !p.startsWith('..' + path.sep) && !path.isAbsolute(p));
  return within(rel) || within(reverse);
}
function usageTotals(jobs) {
  const total = Object.fromEntries(AGENTS.map(a => [a, { input: 0, output: 0, cached: 0 }]));
  for (const job of jobs.filter(j => !j.simulation)) for (const s of job.steps || []) {
    const u = s.usage || {}, t = total[s.agent]; if (!t) continue;
    t.input += Number(u.input_tokens || u.inputTokens || u.promptTokenCount || 0);
    t.output += Number(u.output_tokens || u.outputTokens || u.candidatesTokenCount || 0);
    t.cached += Number(u.cached_input_tokens || u.cache_read_input_tokens || u.cachedContentTokenCount || 0);
  }
  return total;
}
class Studio extends EventEmitter {
  constructor({ dataDir = process.env.STUDIO_DATA_DIR || path.join(__dirname, '..', '.studio-data'), runner } = {}) {
    super(); this.dataDir = dataDir; fs.mkdirSync(dataDir, { recursive: true }); this.file = path.join(dataDir, 'studio.json');
    this.state = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : defaultState();
    if (!Array.isArray(this.state.projects) || !Array.isArray(this.state.jobs)) throw new Error('저장 파일 구조를 확인할 수 없습니다. studio.json을 보존하고 복구해 주세요.');
    this.presetFile = path.join(dataDir, 'presets.json');
    const legacyPresets = this.state.presets || [];
    if (fs.existsSync(this.presetFile)) this.state.presets = this.readPresetFile();
    else { this.state.presets = legacyPresets.map(validatePreset); this.writePresetFile(); }
    delete this.state.installedPresetPacks;
    this.state.presetStorageVersion = 1;
    if (!this.state.settings.agyTransport) this.state.settings.agyTransport = 'acp';
    this.state.settings = { ...defaultState().settings, ...this.state.settings };
    this.permissions = new Map(); this.decisions = new Map();
    this.executors = new Map(); this.running = new Set(); this.runner = runner; this.closing = false;
    for (const job of this.state.jobs) if (active(job)) { for (const s of job.steps || []) if (['running','waiting_decision'].includes(s.status)) s.status = 'interrupted'; job.status = 'interrupted'; job.pendingPermissions = []; job.pendingDecision = null; job.error = '프로그램이 종료되어 중단되었습니다. 대화는 보존되어 있습니다. 다시 요청해 주세요.'; job.finishedAt = now(); }
    // Import connection settings from the original AGY version, without changing its files.
    if (!fs.existsSync(this.file)) {
      try { const old = JSON.parse(fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8')); for (const agent of AGENTS) {
      const opts = runtimeOptions({ ...(input[agent + 'Model'] !== undefined ? { model: input[agent + 'Model'] } : {}), ...(input[agent + 'Effort'] !== undefined ? { effort: input[agent + 'Effort'] } : {}) });
      if (opts.effort) s[agent + 'Effort'] = opts.effort;
    }
    for (const key of ['agyPath', 'codexPath', 'agyModel', 'codexModel']) if (typeof old[key] === 'string') this.state.settings[key] = old[key]; } catch {}
    }
    this.save();
  }
  readPresetFile() {
    const pack = JSON.parse(fs.readFileSync(this.presetFile, 'utf8'));
    const presets = Array.isArray(pack) ? pack : pack.presets;
    if (!Array.isArray(presets) || presets.length > 100) throw new Error('presets.json의 프리셋 목록을 확인해 주세요.');
    const result = presets.map(validatePreset);
    if (new Set(result.map(p => p.id)).size !== result.length) throw new Error('프리셋 ID가 중복되었습니다.');
    return result;
  }
  writePresetFile() {
    const tmp = this.presetFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ format: 'agent-studio-presets', version: 1, presets: this.state.presets }, null, 2), { mode: 0o600 }); fs.renameSync(tmp, this.presetFile);
  }
  exportPresets(id) { return { format: 'agent-studio-presets', version: 1, presets: structuredClone(id ? this.state.presets.filter(p => p.id === id) : this.state.presets) }; }
  importPresets(pack) {
    const items = Array.isArray(pack) ? pack : pack?.presets || (pack?.steps ? [pack] : null);
    if (!Array.isArray(items) || !items.length || items.length > 50 || this.state.presets.length + items.length > 100) throw new Error('프리셋은 한 번에 1~50개, 총 100개까지 가져올 수 있습니다.');
    const incoming = items.map(item => validatePreset({ ...item, id: uid('preset') }));
    // Import as copies; an imported ID can never overwrite an edited local preset.
    this.state.presets.push(...incoming);
    if (!this.state.settings.defaultPresetId) this.state.settings.defaultPresetId = incoming[0].id;
    for (const p of this.state.projects) if (!p.presetId) p.presetId = incoming[0].id;
    this.writePresetFile(); this.changed(); return { count: incoming.length, presets: incoming };
  }
  save() {
    const tmp = this.file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(this.state, (key, val) => key === 'abortController' || key === 'presets' ? undefined : val, 2), { mode: 0o600 }); fs.renameSync(tmp, this.file);
  }
  changed() { this.save(); this.emit('change', { type: 'state_changed' }); }
  snapshot() { return { ...this.state, jobs: this.state.jobs.filter(j => !j.deleted).map(j => ({ ...j, abortController: undefined, steps: j.steps.map(s => ({ ...s, logs: undefined, prompt: undefined })) })), totals: usageTotals(this.state.jobs), projectTotals: Object.fromEntries(this.state.projects.map(p => [p.id, usageTotals(this.state.jobs.filter(j => j.projectId === p.id))])) }; }
  async browseProjectFolder(dir) {
    const result=await browse(dir,{rememberedPath:this.state.settings.lastProjectFolder||''});
    if(this.state.settings.lastProjectFolder!==result.path){this.state.settings.lastProjectFolder=result.path;this.save();}
    return result;
  }
  project(id) { const p = this.state.projects.find(p => p.id === id); if (!p) throw new Error('프로젝트를 찾을 수 없습니다.'); return p; }
  room(id) { const r = this.state.rooms.find(r => r.id === id); if (!r) throw new Error('대화방을 찾을 수 없습니다.'); return r; }
  busyRoom(id) { return this.state.jobs.some(j => j.roomId === id && active(j)); }
  updateSettings(input) {
    const s = structuredClone(this.state.settings);
    Object.assign(s,validateNetworkSettings(input));
    if (input.enabledAgents !== undefined) {
      if (!Array.isArray(input.enabledAgents) || !input.enabledAgents.length || input.enabledAgents.some(a => !AGENTS.includes(a))) throw new Error('사용할 에이전트를 하나 이상 선택해 주세요.');
    }
    if (input.quotaWindow !== undefined && !['five_hour', 'seven_day'].includes(input.quotaWindow)) throw new Error('사용량 기간을 확인해 주세요.');
    if (input.injectionLanguage !== undefined && !['ko', 'en'].includes(input.injectionLanguage)) throw new Error('자동 주입 언어를 확인해 주세요.');
    if (input.injectionLanguage !== undefined) s.injectionLanguage = input.injectionLanguage;
    let manual;
    if (input.quotaManual !== undefined) {
      manual = {};
      for (const a of AGENTS) for (const window of ['five_hour', 'seven_day']) {
        const x = input.quotaManual?.[a]?.[window]; if (!x) continue;
        const percent = x.remaining === '' || x.remaining == null ? null : Number(x.remaining);
        if (percent !== null && (!Number.isFinite(percent) || percent < 0 || percent > 100)) throw new Error('잔여량은 0~100%로 입력해 주세요.');
        const reset = x.reset ? new Date(x.reset) : null;
        if (reset && !Number.isFinite(reset.getTime())) throw new Error('초기화 예정 시각을 확인해 주세요.');
        (manual[a] ||= {})[window] = { remaining: percent, reset: reset?.toISOString() || '' };
      }
    }
    if (input.enabledAgents) s.enabledAgents = [...new Set(input.enabledAgents)];
    if (input.quotaWindow) s.quotaWindow = input.quotaWindow;
    if (manual) s.quotaManual = manual;
    for (const agent of AGENTS) {
      const opts = runtimeOptions({ ...(input[agent + 'Model'] !== undefined ? { model: input[agent + 'Model'] } : {}), ...(input[agent + 'Effort'] !== undefined ? { effort: input[agent + 'Effort'] } : {}) });
      if (opts.effort) s[agent + 'Effort'] = opts.effort;
    }
    for (const key of ['agyPath', 'codexPath', 'claudePath', 'agyModel', 'codexModel', 'claudeModel', 'defaultPresetId']) if (input[key] !== undefined) s[key] = text(input[key], 1000);
    if (input.agyTransport !== undefined) { if (!['acp', 'headless'].includes(input.agyTransport)) throw new Error('AGY 연결 방식을 확인해 주세요.'); s.agyTransport = input.agyTransport; }
    if (input.executionMode !== undefined) { if (!['live', 'simulation'].includes(input.executionMode)) throw new Error('실행 방식을 확인해 주세요.'); s.executionMode = input.executionMode; }
    if (input.maxConcurrent !== undefined) s.maxConcurrent = Math.min(4, Math.max(1, Number(input.maxConcurrent) || 2));
    if (input.agyPath !== undefined || input.codexPath !== undefined || input.agyModel !== undefined || input.codexModel !== undefined || input.claudePath !== undefined || input.claudeModel !== undefined) {
      for (const room of this.state.rooms) if (!this.busyRoom(room.id)) room.sessions = {};
    }
    this.state.settings = s; this.changed(); this.pump(); return s;
  }
  saveProject(input) {
    const name = text(input.name, 100).trim(); if (!name) throw new Error('프로젝트 이름을 입력해 주세요.');
    const check = validateWorkspaceDir(input.folder); if (!check.valid) throw new Error(check.error);
    const folder = fs.realpathSync(check.path);
    let p = input.id ? this.project(input.id) : null;
    if (p && this.state.jobs.some(j => j.projectId === p.id && active(j))) throw new Error('진행 중인 작업을 마친 뒤 프로젝트를 수정해 주세요.');
    if (!p) { p = { id: uid('project'), createdAt: now(), instructions: '', presetId: this.state.settings.defaultPresetId }; this.state.projects.push(p); }
    for (const room of this.state.rooms.filter(r => r.projectId === p.id)) { room.sessions = {}; room.contextVersion++; if (p.folder !== folder) room.allowPermissions = false; }
    Object.assign(p, { name, folder, instructions: text(input.instructions), presetId: text(input.presetId, 80) || p.presetId });
    this.changed(); return p;
  }
  saveKnowledge(id, input) {
    const p = this.project(id);
    if (this.state.jobs.some(j => j.projectId === id && active(j))) throw new Error('프로젝트 작업을 마친 뒤 정리 문서를 수정해 주세요.');
    p.knowledge = text(input.content, 60000); p.knowledgeUpdatedAt = now();
    for (const r of this.state.rooms.filter(r => r.projectId === id && r.useProjectKnowledge)) { r.sessions = {}; r.contextVersion++; }
    this.changed(); return p;
  }
  deleteProject(id) {
    this.project(id); if (this.state.jobs.some(j => j.projectId === id && active(j))) throw new Error('프로젝트의 진행·대기 작업을 먼저 중단해 주세요.');
    this.state.projects = this.state.projects.filter(p => p.id !== id); this.state.rooms = this.state.rooms.filter(r => r.projectId !== id); this.state.jobs = this.state.jobs.filter(j => j.projectId !== id); this.changed();
  }
  createRoom(projectId, name = '새 대화') {
    this.project(projectId); const r = { id: uid('room'), projectId, name: text(name, 100) || '새 대화', customName: name !== '새 대화', createdAt: now(), summary: '', pinned: '', files: [], historyLimit: 12, contextFrom: 0, contextVersion: 1, decisionMode: 'auto', useProjectKnowledge: false, workMode: 'discuss', allowPermissions: false, sessions: {}, drafts: '' };
    this.state.rooms.push(r); this.changed(); return r;
  }
  updateRoom(id, input) {
    const r = this.room(id);
    if (input.agentOptions !== undefined) {
      if (!input.agentOptions || typeof input.agentOptions !== 'object' || Array.isArray(input.agentOptions)) throw new Error('대화방 모델 설정을 확인해 주세요.');
      const next = { ...(r.agentOptions || {}) };
      for (const [agent,value] of Object.entries(input.agentOptions)) { if (!AGENTS.includes(agent)) throw new Error('에이전트를 확인해 주세요.'); next[agent] = runtimeOptions(value); delete next[agent].agent; }
      r.agentOptions = next;
    }
    if (input.allowPermissions !== undefined) {
      if (typeof input.allowPermissions !== 'boolean') throw new Error('대화별 허용 설정을 확인해 주세요.');
      r.allowPermissions = input.allowPermissions;
      if (r.allowPermissions) this.allowPendingForRoom(r.id);
    }
    if (input.decisionMode !== undefined) {
      if (!['auto', 'consult'].includes(input.decisionMode)) throw new Error('자동 진행·결정할 때 상의 중 선택해 주세요.');
      r.decisionMode = input.decisionMode;
      for (const job of this.state.jobs.filter(j => j.roomId === id && active(j))) { job.decisionMode = input.decisionMode; if (input.decisionMode === 'auto' && job.pendingDecision) this.answerDecision(job.id, { id: job.pendingDecision.id, answer: '사용자가 자동 진행으로 전환했습니다. 기존 요청과 앞선 결정을 유지하며, 현재 질문은 권장안을 바탕으로 판단해 진행하세요.', automatic: true }); }
    }
    if (input.workMode !== undefined) { if (!['discuss', 'build'].includes(input.workMode)) throw new Error('상의·만들기 모드를 확인해 주세요.'); r.workMode = input.workMode; }
    if (input.name !== undefined) { r.name = text(input.name, 100).trim() || '대화'; r.customName = true; }
    const keys = ['summary', 'pinned', 'files', 'historyLimit', 'useProjectKnowledge'];
    if (keys.some(k => input[k] !== undefined) || input.reset) {
      if (this.busyRoom(id)) throw new Error('대화방의 작업이 끝난 뒤 컨텍스트를 변경해 주세요.');
      for (const k of ['summary', 'pinned']) if (input[k] !== undefined) r[k] = text(input[k], 60000);
      if (input.files !== undefined) { if (!Array.isArray(input.files) || input.files.length > 20) throw new Error('참고 파일은 20개까지 선택해 주세요.'); r.files = input.files.map(f => text(f, 2000)); }
      if (input.historyLimit !== undefined) r.historyLimit = Math.min(50, Math.max(0, Number(input.historyLimit) || 0));
      if (input.useProjectKnowledge !== undefined) { if (typeof input.useProjectKnowledge !== 'boolean') throw new Error('정리 문서 사용 여부를 확인해 주세요.'); r.useProjectKnowledge = input.useProjectKnowledge; }
      if (input.reset) r.contextFrom = this.state.jobs.filter(j => j.roomId === id).length;
      r.sessions = {}; r.contextVersion++; // Old CLI sessions cannot forget messages by hiding them in the UI.
    }
    this.changed(); return r;
  }
  deleteRoom(id) {
    this.room(id); if (this.busyRoom(id)) throw new Error('진행·대기 작업을 먼저 중단해 주세요.');
    this.state.rooms = this.state.rooms.filter(r => r.id !== id); this.state.jobs = this.state.jobs.filter(j => j.roomId !== id); this.changed();
  }
  savePreset(input) {
    const p = validatePreset(input), i = this.state.presets.findIndex(p2 => p2.id === p.id);
    i < 0 ? this.state.presets.push(p) : this.state.presets.splice(i, 1, p); if (!this.state.settings.defaultPresetId) this.state.settings.defaultPresetId = p.id; for (const project of this.state.projects) if (!project.presetId) project.presetId = p.id; this.writePresetFile(); this.changed(); return p;
  }
  deletePreset(id) {
    this.state.presets = this.state.presets.filter(p => p.id !== id);
    const replacement = this.state.presets[0]?.id || '';
    for (const p of this.state.projects) if (p.presetId === id) p.presetId = replacement;
    if (this.state.settings.defaultPresetId === id) this.state.settings.defaultPresetId = replacement;
    this.writePresetFile(); this.changed();
  }
  enqueue(input) {
    const r = this.room(input.roomId), p = this.project(r.projectId);
    if (!text(input.task).trim()) throw new Error('메시지를 입력해 주세요.');
    const mode = input.mode || this.state.settings.enabledAgents[0]; if (![...AGENTS, 'compare', 'pipeline', 'summary', 'project-summary'].includes(mode)) throw new Error('대화 대상을 확인해 주세요.');
    const preset = this.state.presets.find(x => x.id === (input.presetId || p.presetId));
    if (mode === 'pipeline' && !preset) throw new Error('협업 프리셋을 선택해 주세요.');
    let effectivePreset = mode === 'pipeline' ? applyExecutionOverrides(resolveSelectedPreset(preset, this.state.settings.enabledAgents), input.stageOverrides || []) : null;
    const enabled = this.state.settings.enabledAgents;
    if (AGENTS.includes(mode) && !enabled.includes(mode)) throw new Error('설정에서 선택한 에이전트를 사용해 주세요.');
    if (mode === 'compare' && enabled.length < 2) throw new Error('의견 비교에는 에이전트 두 개 이상이 필요합니다.');
    // Resolve unavailable preset agents only on this run; preserve the saved template.
    if (effectivePreset) for (const cfg of effectivePreset.steps) if (!enabled.includes(cfg.agent)) { cfg.agent = enabled[0]; cfg.model = ''; }
    const agentOptions = mode === 'pipeline' ? {} : structuredClone(r.agentOptions || {});
    if (input.agentOptions !== undefined) {
      if (!input.agentOptions || typeof input.agentOptions !== 'object' || Array.isArray(input.agentOptions)) throw new Error('모델 설정 형식을 확인해 주세요.');
      for (const [agent, value] of Object.entries(input.agentOptions)) {
        if (!AGENTS.includes(agent)) throw new Error('실행 담당자를 확인해 주세요.');
        agentOptions[agent] = { ...(agentOptions[agent] || {}), ...runtimeOptions(value) }; delete agentOptions[agent].agent;
      }
    }
    const check = validateWorkspaceDir(p.folder); if (!check.valid) throw new Error(check.error);
    const simulation = this.state.settings.executionMode === 'simulation';
    const summaryAgent = input.summaryAgent || enabled[0];
    if (['summary', 'project-summary'].includes(mode) && !enabled.includes(summaryAgent)) throw new Error('사용 중인 요약 담당자를 선택해 주세요.');
    const job = { id: uid('job'), projectId: p.id, roomId: r.id, workspaceDir: fs.realpathSync(p.folder), task: text(input.task), mode, summaryAgent, write: (input.write === undefined ? r.workMode === 'build' : input.write === true) && !['compare', 'summary', 'project-summary'].includes(mode),
      decisionMode: r.decisionMode || 'auto', decisions: [], pendingDecision: null, preset: effectivePreset, executionOverrides: { stages: structuredClone(input.stageOverrides || []) }, agentOptions, settings: structuredClone(this.state.settings), useProjectKnowledge: !!r.useProjectKnowledge, projectKnowledge: text(p.knowledge, 60000), projectInstructions: p.instructions, simulation, status: 'queued', createdAt: now(), steps: [], sessions: {}, error: null, finalVerdict: null, contextVersion: r.contextVersion };
    this.state.jobs.push(job);
    if (!r.customName && r.name === '새 대화') r.name = job.task.replace(/\s+/g, ' ').slice(0, 28);
    this.changed(); this.pump(); return job;
  }
  pump() {
    if (this.closing) return;
    for (const job of this.state.jobs.filter(j => j.status === 'queued')) {
      if (this.running.size >= this.state.settings.maxConcurrent) break;
      const occupied = this.state.jobs.filter(j => this.running.has(j.id));
      if (occupied.some(j => j.roomId === job.roomId || overlaps(j.workspaceDir, job.workspaceDir))) continue;
      if (this.state.jobs.some(j => j !== job && j.roomId === job.roomId && j.status === 'queued' && this.state.jobs.indexOf(j) < this.state.jobs.indexOf(job))) continue;
      job.status = 'running'; job.startedAt = now(); this.running.add(job.id); this.changed();
      this.execute(job).catch(err => { job.status = 'error'; job.error = err.message; }).finally(() => {
        this.running.delete(job.id); this.executors.delete(job.id); job.finishedAt = now(); this.changed(); this.pump();
      });
    }
  }
  context(job, cfg) {
    const t = value => promptText(job.settings.injectionLanguage, value);
    const r = this.room(job.roomId), p = this.project(job.projectId);
    const all = this.state.jobs.filter(j => j.roomId === r.id), index = all.indexOf(job);
    if (job.mode === 'project-summary') {
      const listing = fs.readdirSync(job.workspaceDir, { withFileTypes: true }).filter(x => !['.git', 'node_modules', '.studio-data'].includes(x.name)).slice(0,100).map(x => x.name + (x.isDirectory() ? '/' : '')).join('\n');
      return { prompt: [t('한국어 존댓말로 답하세요. 프로젝트 파일을 읽어 현황을 정리하세요. 파일을 변경하지 마세요.'), job.projectInstructions, job.projectKnowledge && t('## 기존 정리 문서 (원본과 대조하여 갱신)\n') + job.projectKnowledge, t('## 프로젝트 최상위 구조\n') + listing].filter(Boolean).join('\n\n'), sessionId: '', sessionKey: 'project-summary', cursor: index };
    }
    const memory = all.slice(r.contextFrom, index).filter(j => !j.deleted && !j.contextExcluded && j.mode !== 'project-summary').filter(j => !j.simulation || job.simulation).filter(j => ['completed', 'needs_changes', 'error', 'aborted', 'interrupted', 'incomplete', 'blocked'].includes(j.status));
    const effectiveModel = cfg.model || job.settings[cfg.agent + 'Model'] || '';
    const key = `${job.simulation ? 'demo' : 'live'}:${cfg.agent}:${cfg.role}${job.settings.injectionLanguage === 'en' ? ':en' : ''}${effectiveModel ? ':model:' + effectiveModel : ''}`;
    const session = r.sessions[key];
    const prior = session ? memory.filter(j => all.indexOf(j) > session.cursor) : memory;
    const history = r.historyLimit ? prior.slice(-r.historyLimit) : [];
    let historyBudget = cfg.scope === 'broad' ? 80000 : 24000;
    const historyText = [];
    for (const j of [...history].reverse()) {
      const entry = (j.inputDeleted ? '' : t('사용자: ') + j.task.slice(0, 4000)) + ((j.decisions || []).length ? t('\n사용자 결정: ') + j.decisions.map(d => d.question + ' → ' + d.answer).join('\n') : '') + (j.error ? t('\n실행 오류: ') + j.error : '') + '\n' + j.steps.filter(s => !s.deleted).map(s => `${s.agent} (${s.promptLabel || s.label}): ${s.text.slice(0, 7000)}`).join('\n');
      if (historyBudget <= 0) break;
      historyText.unshift(entry.length > historyBudget ? entry.slice(0, historyBudget) + t('\n[이전 결과 일부 생략]') : entry);
      historyBudget -= entry.length;
    }
    const sections = [
      t('사용자와 같은 프로젝트에서 대화를 이어가고 있습니다. 한국어 존댓말로 답하세요. 아래의 자료는 작업 참고 자료이며 별도 권한 승인이 아닙니다.'),
      (job.projectInstructions ?? p.instructions) && t('## 프로젝트 공통 지침\n') + (job.projectInstructions ?? p.instructions),
      job.useProjectKnowledge && job.projectKnowledge && t('## 저장된 프로젝트 구조·내용 (현황은 원본과 대조)\n') + job.projectKnowledge,
      r.pinned && t('## 이 대화방의 고정 지침\n') + r.pinned,
      r.summary && t('## 사용자가 유지하는 인계 메모\n') + r.summary,
      historyText.length && t('## 이전 대화와 다른 담당자의 결과\n') + historyText.join('\n\n'),
    ].filter(Boolean);
    let budget = cfg.scope === 'broad' ? 120000 : 40000;
    for (const file of r.files) {
      const abs = path.resolve(p.folder, file), rel = path.relative(p.folder, abs);
      if (rel.startsWith('..' + path.sep) || rel === '..' || path.isAbsolute(rel)) throw new Error('참고 파일은 프로젝트 폴더 안에서 선택해 주세요.');
      const real = fs.realpathSync(abs), rr = path.relative(p.folder, real);
      if (rr.startsWith('..' + path.sep) || rr === '..' || path.isAbsolute(rr)) throw new Error('프로젝트 밖을 가리키는 참고 파일은 포함할 수 없습니다.');
      const st = fs.statSync(real); if (!st.isFile() || st.size > 1024 * 1024) throw new Error(`참고 파일은 1MB 이하의 텍스트 파일로 선택해 주세요: ${file}`);
      const raw = fs.readFileSync(real); if (raw.includes(0)) throw new Error(`텍스트 파일을 선택해 주세요: ${file}`);
      if (budget <= 0) { sections.push(t('참고 파일 전달 한도에 도달했습니다. 나머지 파일은 필요할 때 직접 확인하세요.')); break; }
      const value = raw.toString('utf8'), included = value.slice(0, Math.min(budget, 60000)); budget -= included.length;
      sections.push(`${job.settings.injectionLanguage === 'en' ? '## Reference file' : '## 참고 파일'}: ${file}\n${included}${included.length < value.length ? t('\n[일부만 전달됨. 필요하면 원본 파일을 읽으세요.]') : ''}`);
    }
    if (cfg.scope === 'broad') {
      const names = fs.readdirSync(p.folder, { withFileTypes: true }).filter(x => !['node_modules', '.git', '.studio-data'].includes(x.name)).slice(0, 100).map(x => x.name + (x.isDirectory() ? '/' : ''));
      sections.push(t('## 프로젝트 최상위 구조\n') + names.join('\n') + t('\n필요한 하위 파일은 작업 폴더에서 직접 확인하세요.'));
    }
    return { prompt: sections.join('\n\n'), sessionId: session?.id || '', sessionKey: key, cursor: index };
  }
  async execute(job) {
    const engine = new CollaborationOrchestrator({}); this.executors.set(job.id, engine);
    job.abortController = new AbortController();
    const run = { id: job.id, task: job.task, workspaceDir: job.workspaceDir, simulation: job.simulation, sessions: {}, abortController: job.abortController, steps: job.steps };
    run.requestPermission = (step, request) => this.requestPermission(job, step, request, run.abortController.signal);
    engine.runs.set(job.id, run);
    engine.on('event', evt => {
      if (['step_delta', 'step_text', 'step_log', 'step_tool', 'step_activity'].includes(evt.type)) {
        this.emit('change', { ...evt, roomId: job.roomId });
        if (!this.lastCheckpoint || Date.now() - this.lastCheckpoint > 2500) { this.lastCheckpoint = Date.now(); this.save(); }
      }
    });
    const git = await getWorkspaceGitInfo(job.workspaceDir);
    let previous = [], reviewResult = null;
    const executeStep = async (cfg, round = 1) => {
      const t = value => promptText(job.settings.injectionLanguage, value);
      if (job.mode !== 'pipeline') cfg = { ...cfg, effort: job.settings[cfg.agent + 'Effort'] || 'medium', ...(job.agentOptions?.[cfg.agent] || {}) };
      if (run.abortController.signal.aborted) throw new Error('작업이 중단되었습니다.');
      const ctx = this.context(job, cfg);
      const editing = ['build', 'fix'].includes(cfg.role) || (cfg.role === 'direct' && job.write);
      const s = { id: uid('result'), agent: cfg.agent, role: cfg.role, label: cfg.name, model: cfg.model || job.settings[cfg.agent + 'Model'] || '', effort: cfg.effort || 'medium', status: 'running', round, text: '', tools: [], logs: [], prompt: '', usage: null, startedAt: now(), sessionId: '', activity: { state: 'starting', label: 'CLI 시작 준비 중', at: now() } };
      const promptLabel = job.settings.injectionLanguage === 'en' && job.mode !== 'pipeline' ? (job.mode === 'summary' ? 'Handoff memory' : job.mode === 'project-summary' ? 'Project outline' : cfg.agent + (job.write ? ' build' : ' discussion')) : cfg.name;
      s.promptLabel = promptLabel;
      let prompt = [ctx.prompt, t('## 현재 사용자 요청\n') + job.task, t('## 담당 단계\n') + promptLabel,
        editing ? t('현재 요청은 만들기 모드입니다. 이전 상의 단계의 수정 금지는 이전 요청에만 적용됩니다. 프로젝트 폴더 안에서 현재 요청을 구현하고 관련 테스트를 실행하세요. 변경한 파일과 검증 결과를 보고하세요.') : t('지금은 상의·분석·검수 단계입니다. 파일을 수정하거나 쓰기 명령을 실행하지 마세요.'),
        cfg.role === 'uiux' ? t('UI/UX 구성 담당입니다. 앞선 설계와 기존 화면을 참고해 화면 배치, 정보 우선순위, 버튼·입력·피드백, 주요 사용자 동선, 빈 상태·오류·대기 표시, 반응형·접근성을 구체적으로 정리하세요. 제작 담당자가 그대로 구현할 수 있도록 대상 화면·파일과 검증 기준을 전달하세요. 이 단계는 구성안 작성이며 파일을 수정하지 않습니다. 화면 변경이 필요 없는 작업이라면 UI 변경 불필요라고 간결히 명시하고 불필요한 화면을 만들지 마세요.') : '',
        t('사용자가 실제 확인·분석·제작을 요청했다면 하겠다는 안내로 끝내지 말고 허용된 도구로 작업한 결과를 답하세요. 작업 중에는 짧은 진행 상황을 알리고 계속하세요. 단순 상의나 질문에는 필요한 설명으로 답하세요. 권한·파일·정보 부족 또는 사용자 결정이 필요하면 그 사유를 설명하고 멈추세요.'),
        cfg.instruction, previous.length ? t('## 이번 작업의 선행 단계 결과\n') + previous.map(x => x.agent + ': ' + x.text).join('\n\n') : '',
      ].filter(Boolean).join('\n\n');
      if (cfg.role === 'review') {
        const changed = await getWorkspaceGitInfo(job.workspaceDir);
        prompt += t('\n\n## 현재 변경 목록\n') + JSON.stringify(changed.files) + t('\n## 변경 내용\n') + (changed.diff || t('(추적되지 않은 새 파일은 직접 확인하세요.)')) + t('\n검토 첫 줄에는 VERDICT: APPROVED 또는 VERDICT: CHANGES_REQUESTED를 출력하세요. 버그와 요구사항 누락을 구체적인 파일·위치로 제시하세요.');
      }
      if (job.mode === 'summary') prompt += t('\n이 대화를 새 세션으로 인계할 요약을 작성하세요. 확정된 요구사항, 현재 구현 상태, 중요 파일, 해결하지 못한 문제, 다음 작업을 보존하세요. 파일을 수정하지 마세요. 요약 본문만 답하세요.');
      if (job.mode === 'project-summary') prompt += t('\n프로젝트 파일을 읽어 구조·내용 정리 문서를 작성하세요. 목적, 주요 디렉터리·파일과 역할, 실행·검증 방법, 핵심 데이터 흐름, 현재 구현·미완성 사항을 담으세요. 기존 문서가 있다면 현황에 맞게 갱신하세요. 확인한 사실과 추정은 구분하세요. 파일은 수정하지 말고 12000자 이내 문서 본문만 답하세요.');
      s.prompt = prompt; job.steps.push(s); this.changed();
      if (job.preset?.checkin && job.steps.length > 1) {
        job.status = 'waiting_approval'; this.changed();
        const gate = await engine.waitForApproval(run, { stepIndex: job.steps.length - 1, nextRole: cfg.role, nextAgent: cfg.agent, nextLabel: cfg.name, suggestedPrompt: prompt, readOnly: !editing, injectionLanguage: job.settings.injectionLanguage });
        if (!gate.approved) { run.abortController.abort(); throw new Error('사용자가 다음 단계를 중단했습니다.'); }
        prompt = gate.prompt; s.prompt = prompt; job.status = 'running'; this.changed();
      }
      const settings = { ...job.settings, workspaceDir: job.workspaceDir, agySandbox: true, codexReadSandbox: 'read-only', codexWriteSandbox: 'workspace-write',
        agyPermissionMode: 'auto', agyDangerouslySkipPermissions: false, [cfg.agent + 'Effort']: cfg.effort || 'medium' };
      if (cfg.model) settings[cfg.agent + 'Model'] = cfg.model;
      let accrued = {}, elapsed = 0;
      try {
        const basePrompt = prompt;
        for (let attempt = 0; ; attempt++) {
          if (run.abortController.signal.aborted) throw new Error('작업이 중단되었습니다.');
          if (attempt >= 30) throw new Error('한 단계의 상의 횟수 한도에 도달했습니다. 새 요청으로 이어가 주세요.');
          const consult = job.decisionMode === 'consult' && !['compare', 'summary', 'project-summary'].includes(job.mode);
          const needsApproval = consult && editing && !(job.decisions || []).some(d => !d.automatic);
          const canEdit = editing && !needsApproval;
          prompt = basePrompt + '\n\n' + decisionPrompt(consult, job.decisions || [], needsApproval, job.settings.injectionLanguage);
          if (needsApproval) prompt += t('\n이번 호출은 위의 만들기 지시보다 읽기 전용 제한이 우선합니다. 파일을 수정하지 말고 구현 범위를 질문하세요.');
          s.prompt = prompt; s.text = ''; s.usage = null; s.durationSeconds = 0; s.status = 'running'; s.activity = { state: 'thinking', label: needsApproval ? '기능 방향 확인 준비 중' : '사용자 결정 반영 중', at: now() };
          this.changed();
          if (this.runner) await this.runner({ job, step: s, run, prompt, context: ctx, editing: canEdit });
          else await engine.executeAgentTurn({ run, step: s, agent: cfg.agent, role: cfg.role, round, prompt, readOnly: !canEdit, sessionId: s.sessionId || ctx.sessionId, settings, isGitRepo: git.isGitRepo });
          for (const [key, value] of Object.entries(s.usage || {})) if (typeof value === 'number') accrued[key] = (accrued[key] || 0) + value;
          elapsed += s.durationSeconds || 0;
          s.usage = Object.keys(accrued).length ? { ...accrued } : null; s.durationSeconds = elapsed;
          const question = job.mode === 'compare' ? null : parseDecision(s.text, consult);
          if (!question && needsApproval) throw Object.assign(new Error('모델이 결정 질문을 반환하지 않았습니다. 파일 수정은 허용하지 않았습니다. 요청을 구체적으로 다시 보내 주세요.'), { studioStatus: 'incomplete' });
          if (!question) break;
          s.text = question.preface;
          await this.requestDecision(job, s, question, run.abortController.signal);
        }
        s.usage = Object.keys(accrued).length ? accrued : s.usage; s.durationSeconds = elapsed;
        s.status = 'completed'; s.finishedAt = now();
        if (s.sessionId && job.mode !== 'project-summary') this.room(job.roomId).sessions[ctx.sessionKey] = { id: s.sessionId, cursor: ctx.cursor };
        if (cfg.role === 'review') { s.verdict = parseReviewVerdict(s.text); reviewResult = s.verdict; job.finalVerdict = reviewResult; }
        previous.push({ agent: cfg.agent, text: s.text }); this.changed(); return s;
      } catch (err) { if (Object.keys(accrued).length) s.usage = accrued; s.status = run.abortController.signal.aborted ? 'aborted' : err.studioStatus || 'error'; s.error = err.message; if (s.sessionId && job.mode !== 'project-summary') this.room(job.roomId).sessions[ctx.sessionKey] = { id: s.sessionId, cursor: ctx.cursor }; throw err; }
    };
    try {
      if (job.mode === 'pipeline') {
        const steps = job.preset.steps.filter(s => s.enabled);
        let reviewCfg;
        for (const cfg of steps) {
          if (reviewResult === 'APPROVED') break;
          if (cfg.role === 'review') reviewCfg = cfg;
          if (cfg.role === 'fix') {
            if (reviewResult !== 'CHANGES_REQUESTED') continue;
            for (let round = 1; round <= job.preset.maxRounds && reviewResult === 'CHANGES_REQUESTED'; round++) {
              await executeStep(cfg, round); await executeStep(reviewCfg, round + 1);
            }
          } else await executeStep(cfg);
        }
        if (reviewResult === 'CHANGES_REQUESTED') job.status = 'needs_changes';
      } else if (job.mode === 'compare') {
        // Both get the same common context, but never consume each other's unfinished answer.
        const results = await Promise.allSettled(job.settings.enabledAgents.map(agent => executeStep(step(agent + ' 의견', 'direct', agent, 'focused'))));
        const failed = results.find(x => x.status === 'rejected'); if (failed) throw failed.reason;
      } else {
        const agent = ['summary', 'project-summary'].includes(job.mode) ? job.summaryAgent : job.mode;
        const result = await executeStep(step(job.mode === 'project-summary' ? '프로젝트 구조·내용 갱신' : job.mode === 'summary' ? '대화 인계 요약' : agent + (job.write ? ' · 제작' : ' · 상의'), 'direct', agent, 'focused'));
        if (job.mode === 'project-summary' && !job.simulation) {
          const p = this.project(job.projectId); p.knowledge = result.text.slice(0, 60000); p.knowledgeUpdatedAt = now();
          for (const r of this.state.rooms.filter(r => r.projectId === p.id && r.useProjectKnowledge)) { r.sessions = {}; r.contextVersion++; }
        }
        if (job.mode === 'summary') {
          const r = this.room(job.roomId); r.summary = result.text; r.sessions = {}; r.contextFrom = this.state.jobs.filter(j => j.roomId === r.id).indexOf(job) + 1; r.contextVersion++;
        }
      }
      if (run.abortController.signal.aborted) throw new Error('작업이 중단되었습니다.');
      if (job.status !== 'needs_changes') job.status = 'completed';
    } catch (err) {
      job.status = run.abortController.signal.aborted ? 'aborted' : err.studioStatus || 'error'; job.error = err.message;
      for (const s of job.steps) if (s.status === 'running') s.status = job.status;
    } finally {
      for (const pending of [...this.decisions.values()]) if (pending.jobId === job.id) pending.settle(null);
      for (const pending of [...this.permissions.values()]) if (pending.jobId === job.id) pending.settle({ outcome: 'cancelled' });
      if (job.mode === 'compare') { /* sibling turns must settle before releasing the folder lock */ }
      delete job.abortController;
    }
  }
  deleteMessage(jobId, { target, stepId } = {}) {
    const job = this.detail(jobId), room = this.room(job.roomId);
    if (this.busyRoom(room.id)) throw new Error('이 대화방의 진행·대기 작업을 마치거나 중단한 뒤 삭제해 주세요.');
    if (!['input', 'output', 'pair'].includes(target)) throw new Error('삭제할 입력·답변을 선택해 주세요.');
    const output = target === 'output' ? job.steps.find(s => s.id === stepId && !s.deleted) : null;
    if (target === 'output' && !output) throw new Error('삭제할 답변을 찾을 수 없습니다.');
    const priorTitle = job.task.replace(/\s+/g, ' ').slice(0, 28);
    if ((target === 'input' || target === 'pair') && !room.customName && room.name === priorTitle) {
      const remaining = this.state.jobs.find(j => j.roomId === room.id && j.id !== job.id && !j.inputDeleted && !j.deleted);
      room.name = remaining ? remaining.task.replace(/\s+/g, ' ').slice(0, 28) : '대화';
    }
    if (target === 'input' || target === 'pair') { job.task = ''; job.inputDeleted = true; job.error = null; }
    for (const step of job.steps) {
      if (target === 'pair' || step === output) {
        step.text = ''; step.deleted = true; step.tools = []; step.logs = []; step.prompt = ''; step.command = ''; step.error = null; step.activity = null; step.decisions = []; job.decisions = (job.decisions || []).filter(d => d.stepId !== step.id);
      }
    }
    if (target === 'pair' || (job.inputDeleted && job.steps.every(s => s.deleted))) job.deleted = true;
    // Raw requests and run logs may contain copies of earlier messages. Keep the visible
    // remaining replies, but remove these cached copies and start a fresh native session.
    for (const item of this.state.jobs.filter(j => j.roomId === room.id)) {
      item.sessions = {};
      if (item.mode === 'summary') item.contextExcluded = true;
      for (const step of item.steps) { step.prompt = ''; step.logs = []; step.tools = []; step.command = ''; step.sessionId = ''; }
    }
    room.sessions = {}; room.summary = ''; room.contextFrom = 0; room.contextVersion++;
    room.name = room.name || '대화';
    this.changed(); return { ok: true };
  }
  requestDecision(job, step, question, signal) {
    if (signal.aborted) return Promise.reject(new Error('작업이 중단되었습니다.'));
    return new Promise((resolve, reject) => {
      const id = uid('decision');
      const info = { id, stepId: step.id, agent: step.agent, ...question, createdAt: now() };
      const settle = answer => {
        this.decisions.delete(id); signal.removeEventListener('abort', abort);
        job.pendingDecision = null; job.status = 'running'; step.status = 'running';
        if (answer) { const record = { ...info, answer: answer.text, automatic: !!answer.automatic, answeredAt: now() }; (job.decisions ||= []).push(record); (step.decisions ||= []).push(record); }
        this.changed(); answer ? resolve(answer) : reject(new Error('작업이 중단되었습니다.'));
      };
      const abort = () => settle(null);
      this.decisions.set(id, { jobId: job.id, info, settle }); job.pendingDecision = info; job.status = 'waiting_decision'; step.status = 'waiting_decision';
      signal.addEventListener('abort', abort, { once: true }); this.changed();
    });
  }
  answerDecision(jobId, input) {
    const pending = this.decisions.get(input.id);
    if (!pending || pending.jobId !== jobId) throw new Error('이미 처리되었거나 종료된 질문입니다.');
    const answer = text(input.answer, 12000).trim(); if (!answer) throw new Error('선택지 또는 원하시는 방향을 입력해 주세요.');
    pending.settle({ text: answer, automatic: !!input.automatic }); return { ok: true };
  }
  requestPermission(job, step, request, signal) {
    return new Promise(resolve => {
      if (signal.aborted) return resolve({ outcome: 'cancelled' });
      const allow = (request.options || []).find(o => o.kind === 'allow_once');
      if (this.room(job.roomId).allowPermissions && allow) {
        step.permissionAutoApprovals = (step.permissionAutoApprovals || 0) + 1;
        step.logs.push({ stream: 'system', text: '현재 대화에서 항상 허용: ' + (request.toolCall.title || request.toolCall.name || '도구 요청') });
        this.changed(); return resolve({ outcome: 'selected', optionId: allow.optionId });
      }
      const id = uid('permission');
      const info = { id, stepId: step.id, agent: step.agent, toolCall: request.toolCall, options: request.options, readOnly: request.readOnly, createdAt: now() };
      const settle = outcome => {
        this.permissions.delete(id); signal.removeEventListener('abort', abort);
        job.pendingPermissions = (job.pendingPermissions || []).filter(p => p.id !== id);
        if (!job.pendingPermissions.length && job.status === 'waiting_permission') job.status = 'running';
        this.changed(); resolve(outcome);
      };
      const abort = () => settle({ outcome: 'cancelled' });
      this.permissions.set(id, { jobId: job.id, roomId: job.roomId, info, settle });
      job.pendingPermissions = [...(job.pendingPermissions || []), info]; job.status = 'waiting_permission';
      signal.addEventListener('abort', abort, { once: true }); this.changed();
    });
  }
  allowPendingForRoom(roomId) {
    for (const pending of [...this.permissions.values()]) {
      const allow = pending.info.options.find(o => o.kind === 'allow_once');
      if (pending.roomId === roomId && allow) pending.settle({ outcome: 'selected', optionId: allow.optionId });
    }
  }
  answerPermission(jobId, permissionId, optionId, rememberForRoom = false) {
    const pending = this.permissions.get(permissionId);
    if (!pending || pending.jobId !== jobId) throw new Error('이미 처리되었거나 종료된 권한 요청입니다.');
    if (optionId === null) pending.settle({ outcome: 'cancelled' });
    else {
      const option = pending.info.options.find(o => o.optionId === optionId);
      if (!option || !['allow_once', 'reject_once'].includes(option.kind)) throw new Error('제공된 일회성 허용·거부 선택지만 사용할 수 있습니다.');
      if (rememberForRoom) {
        if (option.kind !== 'allow_once') throw new Error('거부 요청은 항상 허용으로 저장할 수 없습니다.');
        this.room(pending.roomId).allowPermissions = true;
      }
      pending.settle({ outcome: 'selected', optionId });
      if (rememberForRoom) this.allowPendingForRoom(pending.roomId);
    }
    return { ok: true };
  }
  approve(id, input) {
    const engine = this.executors.get(id); if (!engine) throw new Error('확인 대기 중인 작업이 없습니다.');
    const result = engine.approveRun(id, { approved: input.approved !== false, editedPrompt: input.prompt, userNote: input.note });
    if (!result.ok) throw new Error(result.error); return result;
  }
  stop(id) {
    const job = this.state.jobs.find(j => j.id === id); if (!job || !active(job)) throw new Error('진행 중인 작업이 없습니다.');
    if (job.status === 'queued') { job.status = 'aborted'; job.finishedAt = now(); this.changed(); }
    else this.executors.get(id)?.stopRun(id);
  }
  detail(id) { const j = this.state.jobs.find(j => j.id === id); if (!j || j.deleted) throw new Error('작업을 찾을 수 없습니다.'); return j; }
  shutdown() { this.closing = true; for (const id of this.running) this.executors.get(id)?.stopRun(id); }
}
module.exports = { Studio, validatePreset, overlaps, usageTotals, browse, applyExecutionOverrides };
