'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

// Node can execute npm's JS entry point directly, including paths with spaces.
function resolveCommand(bin, env = process.env) {
  if (/\.(js|cjs|mjs)$/i.test(bin) && fs.existsSync(bin)) return { bin: process.execPath, prefix: [path.resolve(bin)] };
  if (process.platform !== 'win32') return { bin, prefix: [] };
  const dirs = /[\\/]/.test(bin) ? [''] : (env.PATH || env.Path || '').split(path.delimiter);
  for (const dir of dirs) {
    const base = dir ? path.join(dir, bin) : bin;
    const candidates = path.extname(base) ? [base] : [base + '.exe', base + '.cmd', base + '.bat', base];
    for (const candidate of candidates) {
      if (!fs.existsSync(candidate)) continue;
      if (/\.(cmd|bat)$/i.test(candidate)) {
        const text = fs.readFileSync(candidate, 'utf8');
        const match = text.match(/(?:%dp0%|%~dp0)[\\/]([^"\r\n]+\.(?:js|cjs|mjs))/i);
        if (match) {
          const script = path.resolve(path.dirname(candidate), match[1]);
          if (fs.existsSync(script)) return { bin: process.execPath, prefix: [script] };
        }
        return { bin: candidate, prefix: [], batch: true };
      }
      return { bin: candidate, prefix: [] };
    }
  }
  return { bin, prefix: [] };
}
function launch(bin, args, options = {}) {
  const command = resolveCommand(bin, options.env || process.env);
  const opts = { ...options, shell: false, windowsHide: true };
  if (command.batch) {
    // cmd shims without a JS entry: reject shell control characters rather than interpreting them.
    const parts = [command.bin, ...args];
    if (parts.some(x => /["%!?&|<>^\r\n]/.test(String(x)))) {
      throw new Error('CLI 실행 경로나 옵션에 명령 처리 문자가 있습니다. CLI의 .exe 또는 JavaScript 실행 파일 경로를 설정해 주세요.');
    }
    return spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"' + parts.map(x => '"' + x + '"').join(' ') + '"'], { ...opts, windowsVerbatimArguments: true });
  }
  return spawn(command.bin, [...command.prefix, ...args], opts);
}
function stopProcess(proc) {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    killer.on('error', () => { try { proc.kill(); } catch {} });
  } else {
    try { process.kill(-proc.pid, 'SIGTERM'); } catch { try { proc.kill('SIGTERM'); } catch {} }
    const timer = setTimeout(() => {
      if (proc.exitCode === null && proc.signalCode === null) {
        try { process.kill(-proc.pid, 'SIGKILL'); } catch { try { proc.kill('SIGKILL'); } catch {} }
      }
    }, 1500);
    timer.unref();
  }
}
function capture(bin, args, { timeout = 12000, ...options } = {}) {
  return new Promise((resolve, reject) => {
    let proc;
    try { proc = launch(bin, args, { ...options, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (err) { reject(err); return; }
    let stdout = '', stderr = '', done = false;
    const finish = (err, value) => { if (done) return; done = true; clearTimeout(timer); err ? reject(err) : resolve(value); };
    const timer = setTimeout(() => { stopProcess(proc); finish(new Error('CLI 응답 시간이 초과되었습니다. 설치·로그인 상태를 확인해 주세요.')); }, timeout);
    proc.stdout.setEncoding('utf8'); proc.stderr.setEncoding('utf8');
    proc.stdout.on('data', chunk => { stdout += chunk; if (stdout.length > 4e6) { stopProcess(proc); finish(new Error('CLI 출력이 너무 큽니다.')); } });
    proc.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-32000); });
    proc.on('error', err => finish(err));
    proc.on('close', code => code === 0 ? finish(null, stdout) : finish(new Error(stderr || `CLI 실행 실패 (${code})`)));
    proc.stdin.on('error', () => {}); proc.stdin.end();
  });
}
module.exports = { launch, capture, stopProcess, resolveCommand };
