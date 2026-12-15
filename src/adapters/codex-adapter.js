'use strict';

const { launch, stopProcess } = require('../process-launcher');
const readline = require('node:readline');

const ALLOWED_SANDBOXES = new Set(['read-only', 'workspace-write', 'danger-full-access']);

function formatCommandPreview(bin, args) {
  const quote = (s) => (/[\s"'$`\\]/.test(s) ? JSON.stringify(s) : s);
  return [bin, ...args.map(quote)].join(' ') + '  < stdin(prompt)';
}

/**
 * Builds official OpenAI Codex CLI non-interactive arguments (`codex exec --json -`).
 * Reference: https://learn.chatgpt.com/docs/non-interactive-mode
 */
function buildCodexArgs(options = {}) {
  const args = ['exec'];

  // Determine sandbox strictly adhering to least-privilege principle
  const requestedSandbox = options.readOnly
    ? 'read-only'
    : options.writeSandbox || 'workspace-write';
  const sandbox = ALLOWED_SANDBOXES.has(requestedSandbox) ? requestedSandbox : 'read-only';

  // For `codex exec resume`, official docs state `-C` and `--sandbox` go before `resume`
  if (options.cwd) {
    args.push('-C', options.cwd);
  }
  args.push('--sandbox', sandbox);

  if (options.model && options.model.trim()) {
    args.push('--model', options.model.trim());
  }

  if (options.skipGitRepoCheck) {
    args.push('--skip-git-repo-check');
  }

  if (['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultracode'].includes(options.effort)) {
    args.push('-c', `model_reasoning_effort="${options.effort}"`);
  }

  if (options.ephemeral === true && !options.sessionId) {
    args.push('--ephemeral');
  }

  args.push('--json');

  if (options.sessionId) {
    args.push('resume', String(options.sessionId));
  }

  // Sentinel `-` tells Codex CLI to read full prompt safely from stdin
  args.push('-');

  return args;
}

/**
 * Parses a single JSONL line emitted by `codex exec --json`.
 */
function parseCodexStreamLine(line) {
  const trimmed = (line || '').trim();
  if (!trimmed) return null;

  let obj;
  try {
    obj = JSON.parse(trimmed);
  } catch {
    return { kind: 'raw', text: trimmed };
  }

  if (obj.type === 'thread.started') {
    return {
      kind: 'init',
      sessionId: obj.thread_id || '',
      raw: obj,
    };
  }

  if (obj.type === 'turn.started') {
    return { kind: 'turn_started', raw: obj };
  }

  if ((obj.type === 'item.started' || obj.type === 'item.updated' || obj.type === 'item.completed') && obj.item) {
    const item = obj.item;
    const isCompleted = obj.type === 'item.completed';

    if (item.type === 'agent_message') {
      return {
        kind: 'agent_message',
        completed: isCompleted,
        text: item.text || '',
        raw: obj,
      };
    }

    if (item.type === 'reasoning') {
      return {
        kind: 'reasoning',
        completed: isCompleted,
        text: item.text || '',
        raw: obj,
      };
    }

    if (item.type === 'command_execution') {
      return {
        kind: 'tool',
        toolId: item.id,
        error: item.error || null,
        state: isCompleted ? 'DONE' : 'ACTIVE',
        toolName: 'command_execution',
        parameters: { command: item.command || '' },
        output: item.aggregated_output || item.output || '',
        exitCode: item.exit_code,
        raw: obj,
      };
    }

    if (item.type === 'file_change') {
      return {
        kind: 'tool',
        toolId: item.id,
        error: item.error || null,
        state: isCompleted ? 'DONE' : 'ACTIVE',
        toolName: 'file_change',
        parameters: { changes: item.changes || item.path || '' },
        output: item.status || '',
        raw: obj,
      };
    }

    if (item.type === 'mcp_tool_call') {
      return {
        kind: 'tool',
        toolId: item.id,
        error: item.error || null,
        state: isCompleted ? 'DONE' : 'ACTIVE',
        toolName: item.tool || item.name || 'mcp_tool_call',
        parameters: item.arguments || {},
        output: item.result || '',
        raw: obj,
      };
    }

    return {
      kind: 'item',
      itemType: item.type,
      completed: isCompleted,
      raw: obj,
    };
  }

  if (obj.type === 'turn.completed') {
    return {
      kind: 'turn_completed',
      usage: obj.usage || null,
      raw: obj,
    };
  }

  if (obj.type === 'turn.failed' || obj.type === 'error') {
    const msg =
      (obj.error && obj.error.message) ||
      obj.message ||
      (typeof obj.error === 'string' ? obj.error : 'Codex CLI 실행 오류');
    return {
      kind: 'error',
      message: msg,
      raw: obj,
    };
  }

  return { kind: 'unknown', raw: obj };
}

/**
 * Runs a single turn via OpenAI Codex CLI (`codex exec --json -`).
 */
function runCodexTurn({
  prompt,
  cwd,
  bin = 'codex',
  options = {},
  signal,
  onEvent = () => {},
}) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) { reject(new Error('작업이 중단되었습니다.')); return; }
    const args = buildCodexArgs({ ...options, cwd });
    const commandPreview = formatCommandPreview(bin, args);
    const startedAt = Date.now();

    onEvent({ type: 'command', command: commandPreview, bin, args });

    const proc = launch(bin, args, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });

    let sessionId = options.sessionId || '';
    const messages = [];
    let usage = null;
    let turnCompleted = false;
    let streamError = null;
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
      const parsed = parseCodexStreamLine(line);
      if (!parsed) return;

      if (parsed.kind === 'init' && parsed.sessionId) {
        sessionId = parsed.sessionId;
        onEvent({ type: 'session', sessionId });
      } else if (parsed.kind === 'agent_message' && parsed.completed && parsed.text) {
        messages.push(parsed.text);
        onEvent({ type: 'delta', text: (messages.length > 1 ? '\n\n' : '') + parsed.text });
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
      } else if (parsed.kind === 'reasoning' || parsed.kind === 'turn_started') {
        onEvent({ type: 'activity', state: 'thinking', label: '모델이 내용을 분석 중' });
      } else if (parsed.kind === 'turn_completed') {
        usage = parsed.usage; turnCompleted = true;
        onEvent({ type: 'activity', state: 'finishing', label: '모델 응답 수신 · 실행 종료 확인 중' });
      } else if (parsed.kind === 'error') {
        streamError = parsed.message;
        onEvent({ type: 'log', stream: 'stderr', text: parsed.message + '\n' });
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
            `Codex CLI('${bin}')를 찾을 수 없습니다. PATH를 확인하거나 시뮬레이션(Dry-Run) 모드로 전환해 주세요.`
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

      if (streamError) {
        finish(new Error(streamError));
        return;
      }

      if (code !== 0) {
        finish(
          new Error(
            stderrBuf.trim() || `Codex CLI가 종료 코드 ${code}로 실패했습니다.`
          )
        );
        return;
      }

      if (!turnCompleted) { finish(new Error('Codex에서 완료 결과를 받지 못했습니다. 연결 로그를 확인해 주세요.')); return; }
      const durationSeconds = Number(((Date.now() - startedAt) / 1000).toFixed(2));
      const finalText = messages.join('\n\n').trim();
      finish(null, {
        agent: 'codex',
        sessionId,
        text: finalText,
        status: 'SUCCESS',
        usage,
        durationSeconds,
        command: commandPreview,
        stderr: stderrBuf.trim(),
      });
    });

    proc.stdin.on('error', (err) => { if (!aborted) finish(err); });
    proc.stdin.write(prompt, 'utf8');
    proc.stdin.end();
  });
}

module.exports = {
  buildCodexArgs,
  parseCodexStreamLine,
  formatCommandPreview,
  runCodexTurn,
};
