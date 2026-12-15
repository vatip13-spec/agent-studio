'use strict';

const { launch, stopProcess } = require('../process-launcher');
const readline = require('node:readline');

const ALLOWED_MODES = new Set(['default', 'auto', 'accept-edits', 'plan']);
const ALLOWED_EFFORTS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultracode']);

function formatCommandPreview(bin, args) {
  const quote = (s) => (/[\s"'$`\\]/.test(s) ? JSON.stringify(s) : s);
  return [bin, ...args.map(quote)].join(' ') + '  < stdin(stream-json)';
}

/**
 * Builds official Antigravity CLI (agy) headless streaming arguments.
 * Reference: https://antigravity.google/docs/cli/headless/
 */
function buildAgyArgs(options = {}) {
  const args = ['--input-format', 'stream-json', '--output-format', 'stream-json'];

  if (options.conversationId) {
    args.push('--conversation', String(options.conversationId));
  }

  if (options.model && options.model.trim()) {
    args.push('--model', options.model.trim());
  }

  if (options.effort && ALLOWED_EFFORTS.has(options.effort)) {
    args.push('--effort', options.effort);
  }

  // Enforce read-only / plan mode for non-editing roles unless explicitly overridden
  const effectiveMode = options.readOnly ? 'plan' : options.permissionMode || 'auto';
  if (ALLOWED_MODES.has(effectiveMode)) {
    args.push('--mode', effectiveMode);
  }

  if (options.readOnly || options.sandbox !== false) {
    args.push('--sandbox');
  }

  if (options.timeout && String(options.timeout).trim()) {
    args.push('--print-timeout', String(options.timeout).trim());
  }

  // Never enable --dangerously-skip-permissions on read-only steps or by default
  if (!options.readOnly && options.dangerouslySkipPermissions === true) {
    args.push('--dangerously-skip-permissions');
  }

  return args;
}

/**
 * Parses a single NDJSON line emitted by `agy --output-format stream-json`.
 */
function parseAgyStreamLine(line) {
  const trimmed = (line || '').trim();
  if (!trimmed) return null;
  let obj;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    return { kind: 'raw', text: trimmed };
  }

  if (obj.event === 'init') {
    return {
      kind: 'init',
      sessionId: obj.conversation_id || '',
      meta: obj.init || {},
      raw: obj,
    };
  }

  if (obj.event === 'step_update' && obj.step_update) {
    const s = obj.step_update;
    if (s.step_type === 'agent_response' && typeof s.text_delta === 'string') {
      return {
        kind: 'text_delta',
        text: s.text_delta,
        state: s.state,
        stepIndex: s.step_index,
        raw: obj,
      };
    }
    if (s.step_type === 'tool') {
      return {
        kind: 'tool',
        toolId: s.step_index,
        state: s.state,
        toolName: s.tool_name || (s.tool_info && s.tool_info.name) || 'tool',
        parameters: s.tool_info && s.tool_info.parameters,
        output: s.tool_info && s.tool_info.output,
        error: s.tool_info && s.tool_info.error,
        durationSeconds: s.duration_seconds,
        raw: obj,
      };
    }
    return {
      kind: 'step',
      stepType: s.step_type,
      state: s.state,
      stepIndex: s.step_index,
      raw: obj,
    };
  }

  if (obj.event === 'result' && obj.result) {
    const r = obj.result;
    return {
      kind: 'result',
      sessionId: r.conversation_id || '',
      status: r.status || 'UNKNOWN',
      response: r.response || '',
      error: r.error || null,
      durationSeconds: r.duration_seconds || 0,
      numTurns: r.num_turns || 1,
      usage: r.usage || null,
      structuredOutput: r.structured_output || null,
      raw: obj,
    };
  }

  return { kind: 'unknown', raw: obj };
}

/**
 * Runs a single turn via Antigravity CLI (`agy`) official headless streaming JSON protocol.
 */
function runAgyTurn({
  prompt,
  cwd,
  bin = 'agy',
  options = {},
  signal,
  onEvent = () => {},
}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(new Error('작업이 중단되었습니다.')); return; }
    const args = buildAgyArgs(options);
    const commandPreview = formatCommandPreview(bin, args);

    onEvent({ type: 'command', command: commandPreview, bin, args });

    const proc = launch(bin, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });

    let sessionId = options.conversationId || '';
    let streamedText = '';
    let finalResult = null;
    let stderrBuf = '';
    let settled = false;
    let aborted = false;

    const finish = (err, data) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(data);
    };

    const onAbort = () => {
      aborted = true;
      try {
        stopProcess(proc);
      } catch {
        // ignore
      }
      // Wait for process close before releasing the project's execution lock.
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    }

    const rl = readline.createInterface({ input: proc.stdout, crlfDelay: Infinity });
    rl.on('line', (line) => {
      const parsed = parseAgyStreamLine(line);
      if (!parsed) return;

      if (parsed.kind === 'init' && parsed.sessionId) {
        sessionId = parsed.sessionId;
        onEvent({ type: 'session', sessionId, meta: parsed.meta });
      } else if (parsed.kind === 'text_delta') {
        streamedText += parsed.text;
        onEvent({ type: 'delta', text: parsed.text });
      } else if (parsed.kind === 'tool') {
        onEvent({
          type: 'tool',
          state: parsed.state,
          toolName: parsed.toolName,
          toolId: parsed.toolId,
          parameters: parsed.parameters,
          output: parsed.output,
          error: parsed.error,
        });
      } else if (parsed.kind === 'step') {
        onEvent({ type: 'activity', state: 'thinking', label: parsed.stepType === 'checkpoint' ? '대화 문맥 정리 중' : '모델이 작업을 처리 중', stepType: parsed.stepType });
      } else if (parsed.kind === 'result') {
        if (parsed.sessionId) sessionId = parsed.sessionId;
        finalResult = parsed;
        onEvent({ type: 'activity', state: 'finishing', label: '모델 응답 수신 · 실행 종료 확인 중' });
        onEvent({ type: 'result', result: parsed });
      } else if (parsed.kind === 'raw') {
        onEvent({ type: 'log', stream: 'stdout', text: parsed.text });
      }
    });

    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk) => {
      stderrBuf = (stderrBuf + chunk).slice(-64000);
      onEvent({ type: 'log', stream: 'stderr', text: chunk });
    });

    proc.on('error', (err) => {
      if (err.code === 'ENOENT') {
        finish(
          new Error(
            `Antigravity CLI('${bin}')를 찾을 수 없습니다. PATH를 확인하거나 시뮬레이션(Dry-Run) 모드로 전환해 주세요.`
          )
        );
      } else {
        finish(err);
      }
    });

    proc.on('close', (code) => {
      rl.close();
      if (settled) return;
      if (aborted) { finish(new Error('사용자에 의해 작업이 중단되었습니다.')); return; }

      if (finalResult && finalResult.status !== 'SUCCESS') {
        finish(new Error(finalResult.error || stderrBuf.trim() || `agy 오류 (exit ${code})`));
        return;
      }

      if (code !== 0) {
        finish(
          new Error(
            stderrBuf.trim() || `Antigravity CLI가 종료 코드 ${code}로 실패했습니다.`
          )
        );
        return;
      }

      if (!finalResult) { finish(new Error('Antigravity에서 완료 결과를 받지 못했습니다. CLI 버전과 연결 로그를 확인해 주세요.')); return; }
      const responseText = finalResult.response || streamedText;
      finish(null, {
        agent: 'agy',
        sessionId,
        text: responseText.trim(),
        status: (finalResult && finalResult.status) || 'SUCCESS',
        usage: (finalResult && finalResult.usage) || null,
        durationSeconds: (finalResult && finalResult.durationSeconds) || null,
        command: commandPreview,
        stderr: stderrBuf.trim(),
      });
    });

    // Write the single NDJSON user prompt and close stdin gracefully per official docs
    const payload = JSON.stringify({
      event: 'user',
      message: { content: prompt },
    });
    proc.stdin.on('error', (err) => { if (!aborted) finish(err); });
    proc.stdin.write(payload + '\n', 'utf8');
    proc.stdin.end();
  });
}

module.exports = {
  buildAgyArgs,
  parseAgyStreamLine,
  formatCommandPreview,
  runAgyTurn,
};
