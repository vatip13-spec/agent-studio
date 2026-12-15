'use strict';
function parseDecision(value, allowPlain = false) {
  const text = String(value || '');
  const match = text.match(/```studio-decision\s*\n([\s\S]*?)```/i);
  if (!match) {
    const lines = text.trim().split(/\n\s*\n/), last = lines.at(-1)?.trim() || '';
    if (allowPlain && last.length <= 4000 && /[?？]$/.test(last)) return { question: last, options: [], recommendation: '', scope: '현재 질문의 선택', preface: lines.slice(0,-1).join('\n\n') };
    return null;
  }
  let data; try { data = JSON.parse(match[1]); } catch { throw new Error('사용자 결정 질문 형식이 잘못되었습니다. 같은 요청을 다시 보내 주세요.'); }
  if (typeof data.question !== 'string' || !data.question.trim() || data.question.length > 4000) throw new Error('사용자 결정 질문이 비어 있거나 너무 깁니다.');
  return { question: data.question.trim(), options: Array.isArray(data.options) ? data.options.filter(x => typeof x === 'string').slice(0,6).map(x => x.slice(0,1000)) : [], recommendation: String(data.recommendation || '').slice(0,2000), scope: String(data.scope || '').slice(0,4000), preface: text.replace(match[0], '').trim() };
}
function decisionPrompt(consult, records, needsApproval, language = 'ko') {
  if (language === 'en') {
    const memory = records.length ? '\n## User decisions (apply throughout this task)\n' + records.map((d,i) => `${i+1}. Question: ${d.question}\nScope: ${d.scope}\nUser answer: ${d.answer}`).join('\n\n') : '';
    if (!consult) return '## Mode: automatic\nProceed within the user request and prior decisions. Ask only when required input is missing.' + memory;
    return '## Mode: consult on decisions\nAsk before choosing a new feature behavior, UI, data structure, or scope. Do not ask merely because a stage changes or repeat settled decisions. Implement within the agreed scope; ask again before expanding it. Do not seek blanket authorization for all future choices. Read relevant files first using permitted tools. Before applying a new choice, end your response with the JSON block below and STOP. Questions, choices, and recommendations must be in polite Korean for the user. Do not assume an answer or continue until the app supplies the real user reply.\n```studio-decision\n{"question":"<one concrete question in polite Korean>","options":["<choice A in Korean>","<choice B in Korean>"],"recommendation":"<recommendation and reason in Korean>","scope":"<feature and scope being decided>"}\n```' + (needsApproval ? '\nNo feature direction has been confirmed for this task. This call is read-only. Confirm the concrete implementation scope before editing. Preserve directions already specified by the user.' : '') + memory;
  }
  const history = records.length ? '\n## 사용자가 내린 결정 (이후 모든 단계에 반영)\n' + records.map((d,i) => `${i+1}. 질문: ${d.question}\n적용 범위: ${d.scope}\n사용자 답변: ${d.answer}`).join('\n\n') : '';
  if (!consult) return '## 진행 방식: 자동 진행\n사용자가 명시한 요청과 앞선 결정을 바탕으로 스스로 판단해 작업을 계속하세요. 추가 사용자 입력 없이는 불가능한 사항만 질문하세요.' + history;
  return '## 진행 방식: 결정할 때 상의\n단계 전환 자체를 이유로 확인을 요청하지 마세요. 기능을 어떤 방식으로 만들지, 동작·화면·데이터 구조·범위를 정하는 새 선택이 생기면 해당 선택을 적용하기 전에 사용자에게 질문하고 답을 기다리세요. 사용자가 이미 정한 사항은 다시 묻지 마세요. 승인한 범위 안의 단순 구현·도구 선택은 계속하고, 범위를 넓히거나 새 방향을 정해야 하면 다시 질문하세요. 새 기능의 방향을 임의로 정하거나 모든 후속 결정을 한 번에 위임받으려 하지 마세요.\n질문이 필요하면 허용된 읽기 도구로 상황을 확인한 뒤, 파일 변경을 시작하기 전에 응답을 아래 코드블럭으로 끝내고 즉시 멈추세요. 질문은 사용자가 이해할 수 있는 한국어로 구체적인 선택 하나를 담고, 선택지·권장안·그 이유를 작성하세요.\n```studio-decision\n{"question":"이번 기능의 동작을 어떻게 정할까요?","options":["구체적 선택 A","구체적 선택 B"],"recommendation":"권장안과 이유","scope":"이번 답변으로 결정할 기능·범위"}\n```\n코드블럭 뒤에 작업을 계속하지 마세요. 앱이 실제 사용자 답변을 보내기 전에는 답을 가정하지 마세요.' + (needsApproval ? '\n아직 이번 작업에서 사용자에게 기능 방향을 확인받지 않았습니다. 이번 호출은 읽기 전용입니다. 먼저 필요한 결정을 질문하세요. 이미 현재 요청에 구체적으로 지정된 방향은 그대로 따르되, 파일 변경을 시작할 구체적인 범위를 확인받으세요.' : '') + history;
}
module.exports = { parseDecision, decisionPrompt };
