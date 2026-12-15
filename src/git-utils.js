'use strict';

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

function runGit(cwd, args, timeoutMs = 8000) {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd,
        timeout: timeoutMs,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err) {
          resolve({
            ok: false,
            stdout: stdout || '',
            stderr: stderr || err.message || '',
          });
          return;
        }
        resolve({
          ok: true,
          stdout: stdout || '',
          stderr: stderr || '',
        });
      }
    );
  });
}

function validateWorkspaceDir(workspaceDir) {
  if (!workspaceDir || typeof workspaceDir !== 'string') {
    return { valid: false, error: '작업 디렉터리 경로를 입력해 주세요.' };
  }
  const resolved = path.resolve(workspaceDir.trim());
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      return { valid: false, error: '지정한 경로가 디렉터리가 아닙니다.' };
    }
    return { valid: true, path: resolved };
  } catch {
    return { valid: false, error: `디렉터리를 찾을 수 없습니다: ${resolved}` };
  }
}

async function getWorkspaceGitInfo(workspaceDir) {
  const check = validateWorkspaceDir(workspaceDir);
  if (!check.valid) {
    return {
      valid: false,
      isGitRepo: false,
      path: workspaceDir,
      error: check.error,
      branch: null,
      files: [],
      diff: '',
      diffStat: '',
    };
  }

  const cwd = check.path;
  const repoCheck = await runGit(cwd, ['rev-parse', '--is-inside-work-tree']);
  if (!repoCheck.ok || repoCheck.stdout.trim() !== 'true') {
    return {
      valid: true,
      isGitRepo: false,
      path: cwd,
      branch: null,
      files: [],
      diff: '',
      diffStat: '',
      notice: 'Git 저장소가 아닙니다. Codex CLI 실행 시 --skip-git-repo-check 옵션이 필요합니다.',
    };
  }

  const [branchRes, statusRes, diffRes, cachedDiffRes, statRes] = await Promise.all([
    runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']),
    runGit(cwd, ['status', '--porcelain=v1']),
    runGit(cwd, ['diff', '--no-color']),
    runGit(cwd, ['diff', '--cached', '--no-color']),
    runGit(cwd, ['diff', '--stat', '--no-color']),
  ]);

  const files = statusRes.stdout
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => ({
      status: line.slice(0, 2).trim() || 'M',
      file: line.slice(3).trim(),
    }));

  const combinedDiff = [cachedDiffRes.stdout, diffRes.stdout]
    .filter((chunk) => chunk && chunk.trim().length > 0)
    .join('\n');

  const truncatedDiff =
    combinedDiff.length > 60000
      ? combinedDiff.slice(0, 60000) + '\n\n... (diff가 60KB를 초과하여 일부만 표시됨)'
      : combinedDiff;

  return {
    valid: true,
    isGitRepo: true,
    path: cwd,
    branch: branchRes.ok ? branchRes.stdout.trim() : 'HEAD',
    files,
    diff: truncatedDiff,
    diffStat: statRes.stdout.trim(),
  };
}

module.exports = {
  validateWorkspaceDir,
  getWorkspaceGitInfo,
};
