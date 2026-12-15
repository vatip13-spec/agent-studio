(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.StudioActivity = factory();
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';
  function toolLabel(tool) {
    const name = String(tool.toolName || '').toLowerCase();
    const p = tool.parameters || {};
    const command = typeof p === 'string' ? p : String(p.command || p.CommandLine || '');
    if (/(unzip|zipinfo|7z\b|zipfile|expand-archive)/i.test(command + ' ' + name)) return '압축파일 구성 확인';
    if (/(read|view|open).*file|file.*(read|view)|read_text|read_many/.test(name)) return '파일 내용 확인';
    if (/search|grep|glob/.test(name) || /\b(rg|grep|findstr)\b/.test(command)) return '프로젝트 파일 검색';
    if (/list|directory/.test(name) || /^(ls|dir|find|Get-ChildItem)\b/i.test(command.trim())) return '파일 목록 확인';
    if (/edit|write|patch|file_change/.test(name)) return '파일 수정';
    if (/test|build/.test(name) || /\b(test|pytest|vitest|tsc|build)\b/i.test(command)) return '테스트·빌드 실행';
    if (/command|terminal|shell|exec/.test(name)) return '프로젝트 명령 실행';
    return tool.toolName ? '도구 실행 · ' + tool.toolName : '도구 실행';
  }
  function toolDetail(tool) {
    const p = tool.parameters;
    if (!p || typeof p !== 'object') return '';
    return String(p.path || p.file_path || p.filePath || p.relativePath || p.file || '').slice(0, 180);
  }
  function elapsed(start, time = Date.now()) {
    const seconds = Math.max(0, Math.floor((time - new Date(start).getTime()) / 1000));
    if (!Number.isFinite(seconds)) return '0초';
    return seconds < 60 ? seconds + '초' : Math.floor(seconds / 60) + '분 ' + seconds % 60 + '초';
  }
  function terminal(state) { return /^(DONE|COMPLETED|SUCCESS|ERROR|FAILED|CANCELLED|ABORTED)$/i.test(String(state || '')); }
  function running(state) { return /^(ACTIVE|RUNNING|IN_PROGRESS|STARTED)$/i.test(String(state || '')); }
  function recentTools(tools) {
    const seen = new Map();
    for (const tool of tools || []) {
      const key = tool.toolId == null ? tool.toolName : String(tool.toolId);
      seen.set(key, tool);
    }
    return [...seen.values()].slice(-5);
  }
  function applyStepEvent(step, msg) {
    if (msg.sequence != null && msg.sequence <= (step.sequence || 0)) return { applied: false };
    if (msg.type === 'step_delta') {
      if (msg.offset == null || step.text.length === msg.offset) step.text += msg.delta;
      else if (step.text.length < msg.offset) return { applied: false, needsRefresh: true };
    } else if (msg.type === 'step_text') step.text = msg.text;
    else if (msg.type === 'step_tool') { step.tools = step.tools || []; step.tools.push(msg.tool); }
    else if (msg.type === 'step_activity') step.activity = msg.activity;
    if (msg.sequence != null) step.sequence = msg.sequence;
    return { applied: true };
  }
  return { toolLabel, toolDetail, elapsed, terminal, running, recentTools, applyStepEvent };
});
