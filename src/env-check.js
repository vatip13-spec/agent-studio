'use strict';

const { execFile } = require('node:child_process');
const os = require('node:os');

async function runProbe(bin, args, timeoutMs = 6000) {
  try {
    const stdout = await require('./process-launcher').capture(bin, args, { timeout: timeoutMs });
    return { ok: true, code: 0, stdout: stdout.trim(), stderr: '' };
  } catch (err) { return { ok: false, code: 1, stdout: '', stderr: err.message }; }
}

async function resolveBinaryPath(binName) {
  const lookupCmd = process.platform === 'win32' ? 'where' : 'which';
  const res = await runProbe(lookupCmd, [binName], 3000);
  if (!res.ok || !res.stdout) return null;
  return res.stdout.split(/\r?\n/)[0].trim();
}

async function probeCli(binName, customPath) {
  const target = (customPath && customPath.trim()) || binName;
  const resolvedPath =
    customPath && customPath.trim() ? customPath.trim() : await resolveBinaryPath(binName);

  if (!resolvedPath) {
    return {
      name: binName,
      installed: false,
      path: null,
      version: null,
      error: `${binName} 명령을 PATH에서 찾지 못했습니다.`,
    };
  }

  const verRes = await runProbe(target, ['--version'], 6000);
  return {
    name: binName,
    installed: verRes.ok,
    path: resolvedPath,
    version: verRes.ok ? verRes.stdout.split(/\r?\n/)[0].trim() : null,
    error: verRes.ok ? null : verRes.stderr || '버전 확인 실패',
  };
}

async function listAgyModels(agyBin = 'agy') {
  const res = await runProbe(agyBin, ['models'], 8000);
  if (!res.ok || !res.stdout) return [];
  const models = [];
  for (const line of res.stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^([a-z0-9._-]+)\s+(.+)$/i);
    if (match) {
      models.push({ slug: match[1], label: match[2].trim() });
    }
  }
  return models;
}

async function inspectEnvironment(settings = {}) {
  const agyBin = settings.agyPath || 'agy';
  const codexBin = settings.codexPath || 'codex';

  const enabled = settings.enabledAgents || ['agy', 'codex'];
  const clis = Object.fromEntries(await Promise.all([...enabled, 'git'].map(async a => [a, await probeCli(a, settings[a + 'Path'])])));
  const { agy, codex, claude, git } = clis;

  let agyModels = [];
  if (agy?.installed) {
    agyModels = await listAgyModels(agyBin);
  }

  return {
    platform: process.platform,
    arch: process.arch,
    nodeVersion: process.version,
    hostname: os.hostname(),
    checkedAt: new Date().toISOString(),
    clis,
    agyModels,
    readyForLiveCollaboration: enabled.every(a => clis[a].installed),
    officialBoundaries: {
      agy: {
        interface: 'agy -p "<prompt>" --output-format stream-json (공식 Headless NDJSON)',
        auth: '로컬 agy 공식 로그인 세션 재사용 (자격 증명 추출/우회 없음)',
        safety: '기본 auto/default + --sandbox 지원, --dangerously-skip-permissions 기본 비활성화',
      },
      codex: {
        interface: 'codex exec --json - / codex exec resume <id> --json - (공식 Non-Interactive JSONL)',
        auth: '로컬 codex login 또는 CODEX_API_KEY 사용 (토큰 파일 직접 파싱 없음)',
        safety: '역할별 최소 권한 샌드박스 (분석/리뷰 read-only, 구현 workspace-write)',
      },
    },
  };
}

module.exports = {
  inspectEnvironment,
  probeCli,
  listAgyModels,
};
