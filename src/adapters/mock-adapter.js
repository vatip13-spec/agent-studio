'use strict';

const crypto = require('node:crypto');
const { buildAgyArgs, formatCommandPreview: formatAgyCmd } = require('./agy-adapter');
const { buildClaudeArgs } = require('./claude-adapter');
const { buildCodexArgs, formatCommandPreview: formatCodexCmd } = require('./codex-adapter');

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(new Error('작업이 중단되었습니다.'));
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('작업이 중단되었습니다.'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function buildSimulatedResponse({ agent, role, prompt, round = 1 }) {
  const requested = prompt.match(/## (?:현재 사용자 요청|Current user request)\n([\s\S]*?)(?:\n## |$)/);
  const shortTask = (requested ? requested[1] : prompt.split('\n')[0]).trim().slice(0, 100);
  const name = agent === 'agy' ? '안티그래비티' : agent === 'claude' ? '클로드 코드' : '코덱스';

  if ((prompt.includes('## 진행 방식: 결정할 때 상의') || prompt.includes('## Mode: consult on decisions')) && !prompt.includes('## 사용자가 내린 결정') && !prompt.includes('## User decisions') && (role === 'plan' || (prompt.includes('아직 이번 작업에서 사용자에게 기능 방향을 확인받지 않았습니다') || prompt.includes('No feature direction has been confirmed')))) return '```studio-decision\n' + JSON.stringify({ question: '기존 화면에 기능을 추가할까요, 별도 화면으로 만들까요?', options: ['기존 화면에 추가', '별도 화면으로 분리'], recommendation: '체험 예시: 기존 화면에 추가하면 이동이 줄어듭니다. 실제 프로젝트를 분석한 결과는 아닙니다.', scope: '체험 작업의 화면 구성 방향' }) + '\n```';
  if (role === 'plan') {
    return [
      `### ${name}의 작업 계획 (체험 모드)`,
      `요청하신 **"${shortTask}"** 내용을 바탕으로 안전하게 만들 순서를 정리했어요.`,
      '',
      '- **1단계 · 기존 파일 살피기**: 현재 프로젝트 구조를 건드리지 않고 필요한 위치만 먼저 파악해요.',
      '- **2단계 · 핵심 기능 구현**: 화면과 동작이 깔끔하게 연결되도록 코드를 작성해요.',
      '- **3단계 · 예외 상황 챙기기**: 빈 입력이나 실수로 여러 번 눌렀을 때도 깨지지 않게 방어해요.',
      '',
      '이 계획대로 제작 담당 AI에게 넘기면 바로 만들기 시작할 수 있어요.',
    ].join('\n');
  }

  if (role === 'uiux') {
    return ['### UI/UX 구성안 (체험 모드)', '기존 화면과 사용자 흐름을 바탕으로 제작 담당에게 전달할 구성을 정리합니다.', '', '- 화면 배치와 정보 우선순위', '- 버튼·입력창·진행 상태와 오류 안내', '- 작은 화면과 키보드 사용 흐름', '', '체험 예시이며 실제 프로젝트를 분석하거나 파일을 수정하지 않습니다.'].join('\n');
  }

  if (role === 'build') {
    return [
      `### ${name}의 제작 완료 보고 (체험 모드)`,
      '앞선 계획을 바탕으로 필요한 기능을 구현하고 기본 동작까지 확인했어요.',
      '',
      '- **만든 내용**: 요청하신 핵심 기능과 깔끔한 안내 메시지를 추가했어요.',
      '- **기본 테스트**: 정상 동작하는지 자동 검사까지 통과했어요.',
      '- **다음 순서**: 검수 담당 AI가 놓친 부분이 없는지 한 번 더 꼼꼼하게 살펴볼게요.',
    ].join('\n');
  }

  if (role === 'review') {
    if (round === 1) {
      return [
        'VERDICT: CHANGES_REQUESTED',
        '',
        `### ${name}의 1차 꼼꼼 검수 (체험 모드)`,
        '전체적으로 아주 잘 만들어졌지만, 사용자가 더 편하게 쓸 수 있도록 **2가지만 보완**하면 좋겠어요.',
        '',
        '- **보완 1**: 아무것도 입력하지 않고 눌렀을 때 친절한 안내 문구가 나오게 해주세요.',
        '- **보완 2**: 오류가 생겼을 때 화면이 멈추지 않고 이유를 쉽게 보여주도록 다듬어 주세요.',
        '',
        '제작 담당 AI에게 바로 전달해서 자동으로 고치도록 할게요!',
      ].join('\n');
    }
    return [
      'VERDICT: APPROVED',
      '',
      `### ${name}의 최종 검수 완료 (체험 모드)`,
      '말씀드린 2가지 보완 사항이 모두 깔끔하게 반영되었어요!',
      '',
      '- 빈 입력 안내와 오류 처리까지 안정적으로 작동하는 것을 확인했어요.',
      '- 이제 바로 사용해 보셔도 좋습니다.',
    ].join('\n');
  }

  if (role === 'fix') {
    return [
      `### ${name}의 자동 보완 완료 (체험 모드)`,
      '검수 의견을 그대로 이어받아 2가지 보완 사항을 모두 고쳤어요.',
      '',
      '- 빈 입력 시 친절한 안내 문구 표시 추가',
      '- 오류 발생 시 안전한 복구 및 쉬운 메시지 출력 반영',
    ].join('\n');
  }

  return [
    `### ${name}의 답변 (체험 모드)`,
    `질문: **"${shortTask}"**`,
    '',
    '- 선택한 CLI가 설치·로그인되어 있으면 이 자리에 실제 응답이 표시됩니다.',
    '- 지금처럼 체험 모드에서는 비용이나 파일 변경 걱정 없이 협업 흐름을 미리 눌러보실 수 있어요.',
  ].join('\n');
}

async function runMockTurn({
  agent,
  role = 'direct',
  round = 1,
  prompt,
  cwd,
  bin,
  options = {},
  signal,
  onEvent = () => {},
}) {
  const startedAt = Date.now();
  const effectiveBin = bin || agent;
  const args =
    agent === 'agy'
      ? buildAgyArgs(options)
      : agent === 'claude' ? buildClaudeArgs(options) : buildCodexArgs({ ...options, cwd });
  const commandPreview =
    (agent === 'agy'
      ? formatAgyCmd(effectiveBin, args)
      : formatCodexCmd(effectiveBin, args)) + '  [DRY-RUN SIMULATION]';

  const sessionId =
    options.conversationId ||
    options.sessionId ||
    `sim-${agent}-${crypto.randomUUID().slice(0, 8)}`;

  onEvent({ type: 'command', command: commandPreview, bin: effectiveBin, args, simulated: true });
  onEvent({ type: 'session', sessionId, simulated: true });

  await sleep(180, signal);
  onEvent({
    type: 'tool',
    state: 'ACTIVE',
    toolName: agent === 'agy' ? '프로젝트 살펴보기' : '코드 작업 및 확인',
    parameters: { cwd, mode: options.readOnly ? 'read-only' : 'workspace-write' },
  });
  await sleep(240, signal);
  onEvent({
    type: 'tool',
    state: 'DONE',
    toolName: agent === 'agy' ? '프로젝트 살펴보기' : '코드 작업 및 확인',
    parameters: { cwd },
    output: '체험 모드에서는 실제 파일을 건드리지 않고 안전하게 시연합니다.',
  });

  const fullText = buildSimulatedResponse({ agent, role, prompt, round });
  const chunks = fullText.match(/.{1,38}(\s|$)|\n/g) || [fullText];
  for (const chunk of chunks) {
    await sleep(28, signal);
    onEvent({ type: 'delta', text: chunk });
  }

  const durationSeconds = Number(((Date.now() - startedAt) / 1000).toFixed(2));
  const usage =
    agent === 'agy'
      ? { input_tokens: 1420, output_tokens: 310, total_tokens: 1730 }
      : { input_tokens: 1680, cached_input_tokens: 920, output_tokens: 285 };

  return {
    agent,
    sessionId,
    text: fullText,
    status: 'SUCCESS',
    usage,
    durationSeconds,
    command: commandPreview,
    simulated: true,
    stderr: '',
  };
}

module.exports = {
  runMockTurn,
};
