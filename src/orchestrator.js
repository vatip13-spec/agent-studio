'use strict';

const crypto = require('node:crypto');
const Activity = require('../public/activity');
const { promiseOnly, permissionBlocked, actionRequested } = require('./completion');
const EventEmitter = require('node:events');
const { runAgyAcpTurn } = require('./adapters/agy-acp-adapter');
const { runAgyTurn, buildAgyArgs, formatCommandPreview: formatAgyCmd } = require('./adapters/agy-adapter');
const { runClaudeTurn } = require('./adapters/claude-adapter');
const { runCodexTurn, buildCodexArgs, formatCommandPreview: formatCodexCmd } = require('./adapters/codex-adapter');
const { runMockTurn } = require('./adapters/mock-adapter');
const { getWorkspaceGitInfo, validateWorkspaceDir } = require('./git-utils');

const PRESETS = {
  plan_build_review_loop: {
    id: 'plan_build_review_loop',
    name: '설계 → 구현 → 교차 리뷰 → 자동 수정',
    description: '설계 에이전트가 읽기 전용으로 계획을 수립하고, 구현 에이전트가 코드를 작성한 뒤, 교차 리뷰·수정 루프를 자동 수행합니다.',
    defaultAgents: { plan: 'agy', build: 'codex', review: 'agy' },
    includePlan: true,
  },
  build_review_loop: {
    id: 'build_review_loop',
    name: '빠른 구현 → 교차 리뷰 → 자동 수정',
    description: '즉시 구현 에이전트가 변경을 적용하고, 다른 에이전트가 Git Diff 기준으로 리뷰 및 재수정 루프를 수행합니다.',
    defaultAgents: { plan: 'agy', build: 'codex', review: 'agy' },
    includePlan: false,
  },
  debug_fix_verify: {
    id: 'debug_fix_verify',
    name: '원인 분석 → 최소 패치 → 회귀 검증',
    description: '버그 원인을 먼저 읽기 전용으로 진단한 뒤 최소 수정 패치를 적용하고 테스트/회귀 여부를 교차 검증합니다.',
    defaultAgents: { plan: 'agy', build: 'codex', review: 'agy' },
    includePlan: true,
    debugFocus: true,
  },
};

function parseReviewVerdict(text) {
  const firstLine = String(text || '').trim().split(/\r?\n/)[0].replace(/^[*`#\s]+|[*`\s]+$/g, '');
  if (/^(?:OK|APPROVED|PASS|검수 통과)[.!]?$/i.test(firstLine)) return 'APPROVED';
  const match = firstLine.match(/^VERDICT\s*:\s*(APPROVED|CHANGES_REQUESTED)\s*$/i);
  return match ? match[1].toUpperCase() : 'CHANGES_REQUESTED';
}

function buildStepPrompt({ role, task, planOutput, buildOutput, reviewOutput, gitInfo, presetId, round }) {
  const diffSection =
    gitInfo && gitInfo.isGitRepo
      ? [
          '### 현재 Git 변경 요약',
          gitInfo.diffStat || '(변경된 파일 없음)',
          '',
          '### Git Diff',
          '```diff',
          (gitInfo.diff || '(diff 없음)').slice(0, 24000),
          '```',
        ].join('\n')
      : '### 작업 디렉터리 안내\n(Git 저장소가 아니거나 diff를 수집하지 못했습니다. 작업 디렉터리 파일을 직접 확인하세요.)';

  if (role === 'plan') {
    const focusNote =
      presetId === 'debug_fix_verify'
        ? '버그의 근본 원인을 파일과 코드 기준으로 진단하고, 최소 수정 범위와 검증 방법을 정리하세요.'
        : '코드베이스를 먼저 탐색하고, 구현 에이전트가 바로 작업할 수 있도록 구체적인 파일 경로, 변경 내용, 테스트 기준을 설계하세요.';
    return [
      '당신은 멀티 에이전트 협업 파이프라인의 [설계/분석 담당]입니다.',
      '주의: 이 단계는 읽기 전용 분석 단계입니다. 파일을 직접 수정하지 마세요.',
      focusNote,
      '',
      '## 사용자 요청',
      task,
    ].join('\n');
  }

  if (role === 'build') {
    const parts = [
      '당신은 멀티 에이전트 협업 파이프라인의 [구현 담당]입니다.',
      '허용된 작업 공간(workspace-write) 범위 내에서 요구사항을 깔끔하게 구현하고, 가능한 경우 테스트/빌드로 검증하세요.',
      '',
      '## 사용자 요청',
      task,
    ];
    if (planOutput) {
      parts.push('', '## 선행 에이전트의 설계/분석 결과', planOutput);
    }
    parts.push('', '작업 완료 후 변경한 파일 목록, 핵심 구현 내용, 테스트 결과를 간결하게 보고해 주세요.');
    return parts.join('\n');
  }

  if (role === 'review') {
    return [
      `당신은 멀티 에이전트 협업 파이프라인의 [교차 리뷰 담당]입니다. (리뷰 라운드 ${round})`,
      '주의: 이 단계는 읽기 전용 리뷰 단계입니다. 파일을 직접 수정하지 마세요.',
      '반드시 응답 첫 줄에 아래 두 형식 중 하나를 정확히 출력하세요:',
      'VERDICT: APPROVED',
      '또는',
      'VERDICT: CHANGES_REQUESTED',
      '',
      '## 원래 사용자 요청',
      task,
      planOutput ? `\n## 초기 설계안\n${planOutput}` : '',
      buildOutput ? `\n## 구현 에이전트 보고\n${buildOutput}` : '',
      '',
      diffSection,
      '',
      '검토 기준: 요구사항 충족 여부, 버그/엣지 케이스, 보안·권한 문제, 불필요한 변경 여부.',
      '수정이 필요하면 구현 에이전트가 바로 고칠 수 있도록 파일명과 구체적인 수정 지시를 번호 목록으로 작성하세요.',
    ]
      .filter(Boolean)
      .join('\n');
  }

  if (role === 'fix') {
    return [
      `당신은 멀티 에이전트 협업 파이프라인의 [수정 담당]입니다. (수정 라운드 ${round})`,
      '교차 리뷰 에이전트가 아래 사항의 수정을 요청했습니다. 지적된 항목을 정확히 해결하고 관련 테스트를 다시 확인하세요.',
      '',
      '## 리뷰 피드백',
      reviewOutput,
      '',
      '수정 완료 후 각 지적 사항을 어떻게 해결했는지 간결히 요약해 주세요.',
    ].join('\n');
  }

  return task;
}

function getAgentOptions(agent, settings, { readOnly, sessionId, isGitRepo }) {
  if (agent === 'claude') return { readOnly: !!readOnly, sessionId: sessionId || '', model: settings.claudeModel || '', effort: settings.claudeEffort || 'medium' };
  if (agent === 'agy') {
    return {
      transport: settings.agyTransport || 'headless',
      model: settings.agyModel || '',
      effort: settings.agyEffort || 'medium',
      permissionMode: settings.agyPermissionMode || 'auto',
      sandbox: settings.agySandbox !== false,
      timeout: settings.agyTimeout || '10m',
      dangerouslySkipPermissions: Boolean(settings.agyDangerouslySkipPermissions),
      readOnly: Boolean(readOnly),
      conversationId: sessionId || '',
    };
  }
  return {
    model: settings.codexModel || '',
    effort: settings.codexEffort || 'medium',
    readSandbox: settings.codexReadSandbox || 'read-only',
    writeSandbox: settings.codexWriteSandbox || 'workspace-write',
    skipGitRepoCheck: Boolean(settings.codexSkipGitRepoCheck || !isGitRepo),
    trustProject: Boolean(settings.codexTrustProject),
    readOnly: Boolean(readOnly),
    sessionId: sessionId || '',
  };
}

function previewPipelineCommands({ presetId, agents = {}, settings, isGitRepo = true }) {
  const preset = PRESETS[presetId] || PRESETS.plan_build_review_loop;
  const planAgent = agents.plan || preset.defaultAgents.plan;
  const buildAgent = agents.build || preset.defaultAgents.build;
  const reviewAgent = agents.review || preset.defaultAgents.review;

  const stages = [];
  if (preset.includePlan) {
    stages.push({ role: 'plan', label: '1. 설계 · 분석', agent: planAgent, readOnly: true });
  }
  stages.push({
    role: 'build',
    label: preset.includePlan ? '2. 코드 구현' : '1. 코드 구현',
    agent: buildAgent,
    readOnly: false,
  });
  stages.push({
    role: 'review',
    label: preset.includePlan ? '3. 교차 리뷰' : '2. 교차 리뷰',
    agent: reviewAgent,
    readOnly: true,
  });
  stages.push({
    role: 'fix',
    label: '4. 자동 수정 (필요 시)',
    agent: buildAgent,
    readOnly: false,
    resumes: true,
  });

  return stages.map((st) => {
    const opts = getAgentOptions(st.agent, settings, {
      readOnly: st.readOnly,
      sessionId: st.resumes ? '<previous-session-id>' : '',
      isGitRepo,
    });
    const bin = st.agent === 'agy' ? settings.agyPath || 'agy' : settings.codexPath || 'codex';
    const command =
      st.agent === 'agy'
        ? formatAgyCmd(bin, buildAgyArgs(opts))
        : formatCodexCmd(bin, buildCodexArgs({ ...opts, cwd: settings.workspaceDir }));
    return {
      ...st,
      sandboxLabel:
        st.agent === 'agy'
          ? opts.readOnly
            ? 'plan + sandbox'
            : `${opts.permissionMode}${opts.sandbox ? ' + sandbox' : ''}`
          : opts.readOnly
            ? opts.readSandbox
            : opts.writeSandbox,
      command,
    };
  });
}

class CollaborationOrchestrator extends EventEmitter {
  constructor({ saveHistory }) {
    super();
    this.runs = new Map();
    this.saveHistory = saveHistory || (() => {});
  }

  getRun(runId) {
    return this.runs.get(runId) || null;
  }

  getActiveRun() {
    for (const run of this.runs.values()) {
      if (run.status === 'running' || run.status === 'waiting_approval') {
        return run;
      }
    }
    return null;
  }

  serializeRun(run) {
    return {
      id: run.id,
      type: run.type,
      presetId: run.presetId,
      task: run.task,
      workspaceDir: run.workspaceDir,
      simulation: run.simulation,
      status: run.status,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      error: run.error,
      finalVerdict: run.finalVerdict,
      sessions: run.sessions,
      steps: run.steps,
      pendingApproval: run.pendingApproval
        ? {
            stepIndex: run.pendingApproval.stepIndex,
            nextRole: run.pendingApproval.nextRole,
            nextAgent: run.pendingApproval.nextAgent,
            nextLabel: run.pendingApproval.nextLabel,
            suggestedPrompt: run.pendingApproval.suggestedPrompt,
            readOnly: run.pendingApproval.readOnly,
          }
        : null,
    };
  }

  emitRunEvent(run, eventType, payload) {
    if (payload.stepId) {
      const step = run.steps.find(s => s.id === payload.stepId);
      if (step) { step.sequence = (step.sequence || 0) + 1; payload = { ...payload, sequence: step.sequence }; }
    }
    const evt = {
      runId: run.id,
      type: eventType,
      timestamp: new Date().toISOString(),
      ...payload,
    };
    this.emit('event', evt);
  }

  persistRun(run) {
    this.saveHistory({
      id: run.id,
      type: run.type,
      presetId: run.presetId,
      task: run.task,
      workspaceDir: run.workspaceDir,
      simulation: run.simulation,
      status: run.status,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      finalVerdict: run.finalVerdict,
      stepCount: run.steps.length,
      error: run.error,
      steps: run.steps.map((s) => ({
        id: s.id,
        role: s.role,
        label: s.label,
        agent: s.agent,
        status: s.status,
        verdict: s.verdict || null,
        durationSeconds: s.durationSeconds || null,
        command: s.command || '',
        text: s.text || '',
        tools: s.tools || [],
        usage: s.usage || null,
      })),
    });
  }

  async executeAgentTurn({ run, step, agent, role, round, prompt, readOnly, sessionId, settings, isGitRepo }) {
    const opts = getAgentOptions(agent, settings, { readOnly, sessionId, isGitRepo });
    const bin = settings[agent + 'Path'] || agent;

    const activeTools = new Map();
    const activity = (state, label, detail = '') => {
      step.activity = { state, label, detail, at: new Date().toISOString() };
      this.emitRunEvent(run, 'step_activity', { stepId: step.id, activity: step.activity });
    };
    const onEvent = (ev) => {
      if (ev.type === 'command') {
        step.command = ev.command;
        activity('starting', 'CLI를 시작하고 있습니다');
        this.emitRunEvent(run, 'step_command', { stepId: step.id, command: ev.command });
      } else if (ev.type === 'session') {
        step.sessionId = ev.sessionId; run.sessions[agent] = ev.sessionId;
        activity('thinking', '모델에 연결됨 · 요청 처리 중');
        this.emitRunEvent(run, 'step_session', { stepId: step.id, agent, sessionId: ev.sessionId });
      } else if (ev.type === 'delta') {
        const offset = step.text.length;
        step.text += ev.text;
        if (!activeTools.size) activity('responding', '답변을 작성하고 있습니다');
        this.emitRunEvent(run, 'step_delta', { stepId: step.id, delta: ev.text, offset });
      } else if (ev.type === 'tool') {
        const tool = { time: new Date().toISOString(), toolId: ev.toolId, state: ev.state, toolName: ev.toolName, parameters: ev.parameters,
          output: typeof ev.output === 'string' ? ev.output.slice(0, 600) : ev.output, error: ev.error || null };
        step.tools.push(tool);
        const key = ev.toolId == null ? ev.toolName : String(ev.toolId);
        if (Activity.terminal(ev.state)) activeTools.delete(key);
        else if (Activity.running(ev.state) || ev.state === 'PENDING') activeTools.set(key, tool);
        const latest = [...activeTools.values()].at(-1);
        activity(latest?.state === 'PENDING' ? 'waiting_permission' : latest ? 'tool' : 'thinking', latest?.state === 'PENDING' ? '도구 실행 준비 · 권한 확인 대기' : latest ? Activity.toolLabel(latest) + ' 중' : Activity.toolLabel(tool) + ' 종료 · 다음 응답 대기', Activity.toolDetail(latest || tool));
        this.emitRunEvent(run, 'step_tool', { stepId: step.id, tool });
      } else if (ev.type === 'activity') {
        if (!activeTools.size) activity(ev.state, ev.label);
      } else if (ev.type === 'log') {
        step.logs.push({ stream: ev.stream, text: String(ev.text).slice(-8000) });
        if (step.logs.length > 200) step.logs.shift();
        if (step.activity) { step.activity.at = new Date().toISOString(); this.emitRunEvent(run, 'step_activity', { stepId: step.id, activity: step.activity }); }
        this.emitRunEvent(run, 'step_log', { stepId: step.id, stream: ev.stream, text: ev.text });
      }
    };

    const runner = run.simulation
      ? runMockTurn
      : agent === 'agy'
        ? (opts.transport === 'acp' ? runAgyAcpTurn : runAgyTurn)
        : agent === 'claude' ? runClaudeTurn : runCodexTurn;

    let result, currentPrompt = prompt, totalUsage = {}, elapsed = 0;
    const answers = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      if (run.abortController.signal.aborted) throw new Error('작업이 중단되었습니다.');
      const toolStart = step.tools.length;
      const logStart = step.logs.length;
      result = await runner({ agent, role, round, prompt: currentPrompt, cwd: run.workspaceDir, bin,
        options: { ...opts, sessionId: step.sessionId || sessionId || '', conversationId: step.sessionId || sessionId || '' },
        signal: run.abortController.signal, onEvent, onPermission: request => run.requestPermission ? run.requestPermission(step, request) : Promise.resolve({ outcome: 'cancelled' }) });
      if (result.sessionId) { step.sessionId = result.sessionId; run.sessions[agent] = result.sessionId; }
      if (result.text) answers.push(result.text);
      step.text = answers.join('\n\n');
      this.emitRunEvent(run, 'step_text', { stepId: step.id, text: step.text });
      elapsed += result.durationSeconds || 0;
      for (const [key, value] of Object.entries(result.usage || {})) if (typeof value === 'number') totalUsage[key] = agent === 'agy' && attempt > 0 ? Math.max(totalUsage[key] || 0, value) : (totalUsage[key] || 0) + value;
      step.usage = Object.keys(totalUsage).length ? totalUsage : null; step.durationSeconds = elapsed; step.command = result.command || step.command;
      const blocked = permissionBlocked(step.logs.slice(logStart), step.tools.slice(toolStart));
      const earlyEnd = (role !== 'direct' || !readOnly || actionRequested(run.task || prompt)) && promiseOnly(result.text);
      const empty = !String(result.text || '').trim();
      if (blocked || empty || activeTools.size || (earlyEnd && (step.tools.length !== toolStart || attempt === 2))) {
        const message = empty && !blocked ? 'CLI가 작업 결과 없이 빈 응답으로 끝났습니다. 완료로 처리하지 않았습니다.' : blocked ? '도구 실행에 필요한 권한을 받지 못해 작업을 마치지 못했습니다. 실행 기록에서 거부된 작업을 확인해 주세요.' : activeTools.size ? '도구 작업의 종료 확인 없이 CLI가 끝났습니다. 완료로 처리하지 않았습니다.' : '실행 예고만 반복되어 자동 이어가기를 멈췄습니다. 실제 결과를 확인하지 못해 완료로 처리하지 않았습니다.';
        step.status = blocked ? 'blocked' : 'incomplete'; activity(step.status, message);
        const error = new Error(message); error.studioStatus = step.status; throw error;
      }
      if (!earlyEnd || run.simulation) break;
      step.continuations = (step.continuations || 0) + 1;
      activity('continuing', '실행 예고만 수신됨 · 같은 대화에서 실제 작업 이어가는 중');
      step.text += '\n\n';
      this.emitRunEvent(run, 'step_text', { stepId: step.id, text: step.text });
      currentPrompt = settings.injectionLanguage === 'en' ? 'The previous reply only promised action; no tools ran. Use permitted tools now to inspect, search, analyze, or implement within the original scope, and report evidence. If files, permissions, information, or a user decision are needed, explain and stop. Do not bypass permissions or expand scope.\n\n## Original request\n' + prompt : '직전 답변은 실행하겠다는 안내로 끝났고 도구 실행이 관찰되지 않았습니다. 원래 요청의 허용 범위에서 지금 필요한 읽기·검색·분석 또는 허용된 수정을 실제 도구로 진행하고, 확인한 결과를 답하세요. 실행 예고만 남기지 마세요. 파일·권한·정보가 부족하거나 사용자 결정이 필요하면 그 이유와 필요한 내용을 설명하고 멈추세요. 승인·권한 제한을 우회하거나 원래 요청 밖의 작업을 하지 마세요.\n\n## 원래 요청\n' + prompt;
    }
    result.text = step.text; result.usage = step.usage;
    step.status = 'completed'; activity('completed', '응답 처리가 끝났습니다');
    return result;
  }

  waitForApproval(run, meta) {
    return new Promise((resolve, reject) => {
      run.status = 'waiting_approval';
      run.pendingApproval = {
        ...meta,
        resolve,
        reject,
      };
      this.emitRunEvent(run, 'approval_required', {
        stepIndex: meta.stepIndex,
        nextRole: meta.nextRole,
        nextAgent: meta.nextAgent,
        nextLabel: meta.nextLabel,
        suggestedPrompt: meta.suggestedPrompt,
        readOnly: meta.readOnly,
      });
    });
  }

  approveRun(runId, { approved = true, editedPrompt, userNote } = {}) {
    const run = this.runs.get(runId);
    if (!run || !run.pendingApproval) {
      return { ok: false, error: '현재 확인 대기 중인 단계가 없습니다.' };
    }
    const pending = run.pendingApproval;
    run.pendingApproval = null;
    run.status = 'running';
    this.emitRunEvent(run, 'approval_resolved', { approved });
    if (approved) {
      let nextPrompt = editedPrompt || pending.suggestedPrompt;
      if (userNote && String(userNote).trim()) {
        nextPrompt += (pending.injectionLanguage === 'en' ? '\n\n## Additional user instructions\n' : '\n\n## 사용자 추가 요청\n') + String(userNote).trim();
      }
      pending.resolve({ approved: true, prompt: nextPrompt });
    } else {
      pending.resolve({ approved: false });
    }
    return { ok: true };
  }

  stopRun(runId) {
    const run = this.runs.get(runId);
    if (!run) return { ok: false, error: '실행을 찾을 수 없습니다.' };
    if (run.pendingApproval) {
      const pending = run.pendingApproval;
      run.pendingApproval = null;
      pending.resolve({ approved: false, aborted: true });
    }
    run.abortController.abort();
    return { ok: true };
  }

  async startPipeline({ task, presetId = 'plan_build_review_loop', agents = {}, settings, simulation = false, envInfo }) {
    if (!task || !task.trim()) {
      throw new Error('작업 요청 내용을 입력해 주세요.');
    }
    const wsCheck = validateWorkspaceDir(settings.workspaceDir);
    if (!wsCheck.valid) {
      throw new Error(wsCheck.error);
    }

    const active = this.getActiveRun();
    if (active) {
      throw new Error('이미 실행 중인 협업 작업이 있습니다. 완료 또는 중단 후 다시 시작해 주세요.');
    }

    const preset = PRESETS[presetId] || PRESETS.plan_build_review_loop;
    const effectiveSim =
      simulation ||
      settings.executionMode === 'simulation' ||
      (settings.executionMode === 'auto-detect' && envInfo && !envInfo.readyForLiveCollaboration);

    const run = {
      id: `run-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
      type: 'pipeline',
      presetId: preset.id,
      task: task.trim(),
      workspaceDir: wsCheck.path,
      simulation: Boolean(effectiveSim),
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      finalVerdict: null,
      sessions: { agy: '', codex: '' },
      steps: [],
      pendingApproval: null,
      abortController: new AbortController(),
    };
    this.runs.set(run.id, run);
    this.emitRunEvent(run, 'run_started', { run: this.serializeRun(run) });

    // Execute pipeline asynchronously so HTTP request returns immediately with runId
    this._runPipelineLoop(run, preset, agents, settings).catch((err) => {
      run.status = run.abortController.signal.aborted ? 'aborted' : 'error';
      run.error = err.message || String(err);
      run.finishedAt = new Date().toISOString();
      this.emitRunEvent(run, run.status === 'aborted' ? 'run_aborted' : 'run_error', {
        error: run.error,
        run: this.serializeRun(run),
      });
      this.persistRun(run);
    });

    return this.serializeRun(run);
  }

  async _runPipelineLoop(run, preset, agents, settings) {
    const planAgent = agents.plan || preset.defaultAgents.plan;
    const buildAgent = agents.build || preset.defaultAgents.build;
    const reviewAgent = agents.review || preset.defaultAgents.review;
    const maxRounds = Math.min(5, Math.max(1, Number(settings.maxReviewRounds) || 2));
    const requireApproval = Boolean(settings.requireApprovalBetweenSteps);

    let gitInfo = await getWorkspaceGitInfo(run.workspaceDir);
    let planOutput = '';
    let buildOutput = '';
    let reviewOutput = '';

    const runStage = async ({ role, label, agent, readOnly, prompt, round = 1, resumeSession = false }) => {
      if (run.abortController.signal.aborted) {
        throw new Error('작업이 중단되었습니다.');
      }

      const step = {
        id: `step-${run.steps.length + 1}-${role}`,
        index: run.steps.length,
        role,
        label,
        agent,
        readOnly,
        round,
        status: 'running',
        startedAt: new Date().toISOString(),
        finishedAt: null,
        command: '',
        sessionId: resumeSession ? run.sessions[agent] || '' : '',
        prompt,
        text: '',
        tools: [],
        logs: [],
        usage: null,
        durationSeconds: null,
        verdict: null,
      };
      run.steps.push(step);
      this.emitRunEvent(run, 'step_started', { step });

      try {
        const res = await this.executeAgentTurn({
          run,
          step,
          agent,
          role,
          round,
          prompt,
          readOnly,
          sessionId: step.sessionId,
          settings,
          isGitRepo: gitInfo.isGitRepo,
        });
        step.finishedAt = new Date().toISOString();
        if (role === 'review') {
          step.verdict = parseReviewVerdict(res.text);
        }
        this.emitRunEvent(run, 'step_completed', { step });
        gitInfo = await getWorkspaceGitInfo(run.workspaceDir);
        this.emitRunEvent(run, 'git_updated', { git: gitInfo });
        return { step, text: res.text, verdict: step.verdict };
      } catch (err) {
        step.status = run.abortController.signal.aborted ? 'aborted' : 'error';
        step.error = err.message || String(err);
        step.finishedAt = new Date().toISOString();
        this.emitRunEvent(run, 'step_completed', { step });
        throw err;
      }
    };

    const gateIfNeeded = async ({ nextRole, nextAgent, nextLabel, suggestedPrompt, readOnly }) => {
      if (!requireApproval) return { approved: true, prompt: suggestedPrompt };
      return this.waitForApproval(run, {
        stepIndex: run.steps.length,
        nextRole,
        nextAgent,
        nextLabel,
        suggestedPrompt,
        readOnly,
      });
    };

    // 1. Optional Plan / Analysis Stage
    if (preset.includePlan) {
      const planPrompt = buildStepPrompt({
        role: 'plan',
        task: run.task,
        gitInfo,
        presetId: preset.id,
        round: 1,
      });
      const planRes = await runStage({
        role: 'plan',
        label: preset.debugFocus ? '1. 원인 분석 (Read-Only)' : '1. 아키텍처 설계 (Read-Only)',
        agent: planAgent,
        readOnly: true,
        prompt: planPrompt,
      });
      planOutput = planRes.text;

      const buildPromptSuggested = buildStepPrompt({
        role: 'build',
        task: run.task,
        planOutput,
        gitInfo,
        presetId: preset.id,
        round: 1,
      });
      const gate = await gateIfNeeded({
        nextRole: 'build',
        nextAgent: buildAgent,
        nextLabel: '구현 단계',
        suggestedPrompt: buildPromptSuggested,
        readOnly: false,
      });
      if (!gate.approved) {
        run.status = 'stopped_at_gate';
        run.finishedAt = new Date().toISOString();
        this.emitRunEvent(run, 'run_completed', { run: this.serializeRun(run) });
        this.persistRun(run);
        return;
      }
      const buildRes = await runStage({
        role: 'build',
        label: preset.debugFocus ? '2. 최소 패치 구현 (Write)' : '2. 코드 구현 (Write)',
        agent: buildAgent,
        readOnly: false,
        prompt: gate.prompt,
      });
      buildOutput = buildRes.text;
    } else {
      const buildPrompt = buildStepPrompt({
        role: 'build',
        task: run.task,
        gitInfo,
        presetId: preset.id,
        round: 1,
      });
      const buildRes = await runStage({
        role: 'build',
        label: '1. 코드 구현 (Write)',
        agent: buildAgent,
        readOnly: false,
        prompt: buildPrompt,
      });
      buildOutput = buildRes.text;
    }

    // 2. Cross-Review & Auto-Fix Loop
    for (let round = 1; round <= maxRounds; round++) {
      const reviewPromptSuggested = buildStepPrompt({
        role: 'review',
        task: run.task,
        planOutput,
        buildOutput,
        gitInfo,
        presetId: preset.id,
        round,
      });

      const revGate = await gateIfNeeded({
        nextRole: 'review',
        nextAgent: reviewAgent,
        nextLabel: `교차 리뷰 (Round ${round}/${maxRounds})`,
        suggestedPrompt: reviewPromptSuggested,
        readOnly: true,
      });
      if (!revGate.approved) {
        run.status = 'stopped_at_gate';
        run.finishedAt = new Date().toISOString();
        this.emitRunEvent(run, 'run_completed', { run: this.serializeRun(run) });
        this.persistRun(run);
        return;
      }

      const revRes = await runStage({
        role: 'review',
        label: `교차 리뷰 #${round} (Read-Only)`,
        agent: reviewAgent,
        readOnly: true,
        prompt: revGate.prompt,
        round,
        resumeSession: round > 1,
      });
      reviewOutput = revRes.text;
      run.finalVerdict = revRes.verdict;

      if (revRes.verdict === 'APPROVED') {
        break;
      }

      if (round >= maxRounds) {
        break;
      }

      const fixPromptSuggested = buildStepPrompt({
        role: 'fix',
        task: run.task,
        reviewOutput,
        gitInfo,
        presetId: preset.id,
        round,
      });

      const fixGate = await gateIfNeeded({
        nextRole: 'fix',
        nextAgent: buildAgent,
        nextLabel: `피드백 자동 수정 (Round ${round})`,
        suggestedPrompt: fixPromptSuggested,
        readOnly: false,
      });
      if (!fixGate.approved) {
        run.status = 'stopped_at_gate';
        run.finishedAt = new Date().toISOString();
        this.emitRunEvent(run, 'run_completed', { run: this.serializeRun(run) });
        this.persistRun(run);
        return;
      }

      const fixRes = await runStage({
        role: 'fix',
        label: `피드백 수정 #${round} (Write · Resume)`,
        agent: buildAgent,
        readOnly: false,
        prompt: fixGate.prompt,
        round,
        resumeSession: true,
      });
      buildOutput = fixRes.text;
    }

    run.status = 'completed';
    run.finishedAt = new Date().toISOString();
    this.emitRunEvent(run, 'run_completed', { run: this.serializeRun(run) });
    this.persistRun(run);
  }

  async startCompare({ task, settings, simulation = false, envInfo }) {
    if (!task || !task.trim()) {
      throw new Error('비교 분석할 프롬프트를 입력해 주세요.');
    }
    const wsCheck = validateWorkspaceDir(settings.workspaceDir);
    if (!wsCheck.valid) throw new Error(wsCheck.error);

    const active = this.getActiveRun();
    if (active) throw new Error('이미 실행 중인 작업이 있습니다.');

    const effectiveSim =
      simulation ||
      settings.executionMode === 'simulation' ||
      (settings.executionMode === 'auto-detect' && envInfo && !envInfo.readyForLiveCollaboration);

    const run = {
      id: `cmp-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
      type: 'compare',
      presetId: 'parallel_compare',
      task: task.trim(),
      workspaceDir: wsCheck.path,
      simulation: Boolean(effectiveSim),
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      finalVerdict: null,
      sessions: { agy: '', codex: '' },
      steps: [],
      pendingApproval: null,
      abortController: new AbortController(),
    };
    this.runs.set(run.id, run);
    this.emitRunEvent(run, 'run_started', { run: this.serializeRun(run) });

    (async () => {
      const gitInfo = await getWorkspaceGitInfo(run.workspaceDir);
      const agents = ['agy', 'codex'];
      const tasks = agents.map(async (agent, idx) => {
        const step = {
          id: `cmp-step-${agent}`,
          index: idx,
          role: 'compare',
          label: agent === 'agy' ? 'Antigravity CLI (Read-Only)' : 'Codex CLI (Read-Only)',
          agent,
          readOnly: true,
          round: 1,
          status: 'running',
          startedAt: new Date().toISOString(),
          finishedAt: null,
          command: '',
          sessionId: '',
          prompt: run.task,
          text: '',
          tools: [],
          logs: [],
          usage: null,
          durationSeconds: null,
        };
        run.steps.push(step);
        this.emitRunEvent(run, 'step_started', { step });
        try {
          await this.executeAgentTurn({
            run,
            step,
            agent,
            role: 'direct',
            round: 1,
            prompt: run.task,
            readOnly: true,
            sessionId: '',
            settings,
            isGitRepo: gitInfo.isGitRepo,
          });
          step.finishedAt = new Date().toISOString();
          this.emitRunEvent(run, 'step_completed', { step });
        } catch (err) {
          step.status = run.abortController.signal.aborted ? 'aborted' : 'error';
          step.error = err.message || String(err);
          step.finishedAt = new Date().toISOString();
          this.emitRunEvent(run, 'step_completed', { step });
        }
      });

      await Promise.allSettled(tasks);
      run.status = run.abortController.signal.aborted ? 'aborted' : 'completed';
      run.finishedAt = new Date().toISOString();
      this.emitRunEvent(run, 'run_completed', { run: this.serializeRun(run) });
      this.persistRun(run);
    })().catch((err) => {
      run.status = 'error';
      run.error = err.message || String(err);
      run.finishedAt = new Date().toISOString();
      this.emitRunEvent(run, 'run_error', { error: run.error, run: this.serializeRun(run) });
      this.persistRun(run);
    });

    return this.serializeRun(run);
  }

  async startDirect({ agent, task, readOnly = true, sessionId = '', settings, simulation = false, envInfo }) {
    if (!['agy', 'codex'].includes(agent)) {
      throw new Error('에이전트는 agy 또는 codex만 선택할 수 있습니다.');
    }
    if (!task || !task.trim()) {
      throw new Error('실행할 프롬프트를 입력해 주세요.');
    }
    const wsCheck = validateWorkspaceDir(settings.workspaceDir);
    if (!wsCheck.valid) throw new Error(wsCheck.error);

    const active = this.getActiveRun();
    if (active) throw new Error('이미 실행 중인 작업이 있습니다.');

    const cliInstalled = envInfo && envInfo.clis && envInfo.clis[agent] && envInfo.clis[agent].installed;
    const effectiveSim =
      simulation ||
      settings.executionMode === 'simulation' ||
      (settings.executionMode === 'auto-detect' && !cliInstalled);

    const run = {
      id: `dir-${Date.now()}-${crypto.randomUUID().slice(0, 6)}`,
      type: 'direct',
      presetId: `direct_${agent}`,
      task: task.trim(),
      workspaceDir: wsCheck.path,
      simulation: Boolean(effectiveSim),
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      finalVerdict: null,
      sessions: { agy: agent === 'agy' ? sessionId : '', codex: agent === 'codex' ? sessionId : '' },
      steps: [],
      pendingApproval: null,
      abortController: new AbortController(),
    };
    this.runs.set(run.id, run);
    this.emitRunEvent(run, 'run_started', { run: this.serializeRun(run) });

    (async () => {
      const gitInfo = await getWorkspaceGitInfo(run.workspaceDir);
      const step = {
        id: `dir-step-1`,
        index: 0,
        role: 'direct',
        label: `${agent === 'agy' ? 'Antigravity CLI' : 'Codex CLI'} (${readOnly ? 'Read-Only' : 'Write'})`,
        agent,
        readOnly: Boolean(readOnly),
        round: 1,
        status: 'running',
        startedAt: new Date().toISOString(),
        finishedAt: null,
        command: '',
        sessionId: sessionId || '',
        prompt: run.task,
        text: '',
        tools: [],
        logs: [],
        usage: null,
        durationSeconds: null,
      };
      run.steps.push(step);
      this.emitRunEvent(run, 'step_started', { step });

      await this.executeAgentTurn({
        run,
        step,
        agent,
        role: 'direct',
        round: 1,
        prompt: run.task,
        readOnly: Boolean(readOnly),
        sessionId: sessionId || '',
        settings,
        isGitRepo: gitInfo.isGitRepo,
      });

      step.finishedAt = new Date().toISOString();
      this.emitRunEvent(run, 'step_completed', { step });
      const updatedGit = await getWorkspaceGitInfo(run.workspaceDir);
      this.emitRunEvent(run, 'git_updated', { git: updatedGit });

      run.status = 'completed';
      run.finishedAt = new Date().toISOString();
      this.emitRunEvent(run, 'run_completed', { run: this.serializeRun(run) });
      this.persistRun(run);
    })().catch((err) => {
      run.status = run.abortController.signal.aborted ? 'aborted' : 'error';
      run.error = err.message || String(err);
      run.finishedAt = new Date().toISOString();
      this.emitRunEvent(run, run.status === 'aborted' ? 'run_aborted' : 'run_error', {
        error: run.error,
        run: this.serializeRun(run),
      });
      this.persistRun(run);
    });

    return this.serializeRun(run);
  }
}

module.exports = {
  PRESETS,
  parseReviewVerdict,
  buildStepPrompt,
  previewPipelineCommands,
  CollaborationOrchestrator,
};
