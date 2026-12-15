'use strict';
// This narrow guard handles short acknowledgements, never guesses whether a substantive answer is correct.
function promiseOnly(value) {
  const text = String(value || '').trim();
  if (!text || text.length > 1000) return false;
  if (/[?？]/.test(text) || /(?:첨부|업로드|제공|선택|입력|알려)\s*(?:해\s*)?(?:주세|주세요|주시면)|권한|승인|할 수 없|불가|찾지 못|없습니다|필요합니다|확인 결과|분석 결과|확인했습니다|수정했습니다|완료했습니다|오류 원인|```/.test(text)) return false;
  if (!/(?:하겠|보겠|살펴보겠|읽겠|분석하겠|확인할게|살펴볼게|진행할게|찾아볼게|i(?:'|’)ll\s|i will\s|let me\s+(?:check|inspect|read|review|look|examine))/i.test(text)) return false;
  // Multiple paragraphs with evidence, lists, code or results are substantive responses.
  if (/^\s*(?:[-*•]|\d+[.)]|#{1,6})\s/m.test(text) || /(?:결과|구성|원인|내용|파일)\s*[:：]/.test(text)) return false;
  return true;
}
function permissionBlocked(logs, tools) {
  const evidence = (logs || []).map(x => x.text || '').join('\n') + '\n' + (tools || []).map(x => x.error ? JSON.stringify(x.error) : '').join('\n');
  return /soft[- ]denied|denied permission|permission(?:s)?[_ -](?:denied|required)|permission.{0,20}rejected|approval (?:required|denied)|requires? (?:user )?approval|tool.*(?:denied|not allowed)|권한.{0,20}(?:거부|부족)|승인.{0,20}(?:필요|거부)/i.test(evidence);
}
function actionRequested(task) {
  return /확인|살펴|찾아|분석|검사|수정|만들|구현|열어|읽어|조사|체크|테스트|번역|추가|진행|계속|이어|다시.{0,8}봐|inspect|check|read|list|review|implement|fix|build|analy[sz]e|search/i.test(String(task || ''));
}
module.exports = { promiseOnly, permissionBlocked, actionRequested };
