'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DATA_DIR = path.join(__dirname, '..', '.studio-data');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');

const DEFAULT_SETTINGS = {
  workspaceDir: process.cwd(),
  executionMode: 'auto-detect', // 'auto-detect' | 'live' | 'simulation'
  agyPath: 'agy',
  codexPath: 'codex',
  agyModel: '',
  agyEffort: 'medium',
  agyPermissionMode: 'auto', // 'default' | 'auto' | 'accept-edits' | 'plan'
  agySandbox: true,
  agyDangerouslySkipPermissions: false,
  agyTimeout: '10m',
  codexModel: '',
  codexWriteSandbox: 'workspace-write', // 'read-only' | 'workspace-write' | 'danger-full-access'
  codexReadSandbox: 'read-only',
  codexSkipGitRepoCheck: false,
  codexTrustProject: false,
  requireApprovalBetweenSteps: false,
  maxReviewRounds: 2,
};

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function loadSettings() {
  ensureDir();
  try {
    if (!fs.existsSync(SETTINGS_FILE)) {
      return { ...DEFAULT_SETTINGS };
    }
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    return { ...DEFAULT_SETTINGS, ...raw };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(partial) {
  ensureDir();
  const next = { ...loadSettings(), ...partial };
  // Enforce safe bounds on numeric settings
  const rounds = Number(next.maxReviewRounds);
  next.maxReviewRounds = Number.isFinite(rounds) ? Math.min(5, Math.max(1, Math.round(rounds))) : 2;
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8');
  return next;
}

function loadHistory() {
  ensureDir();
  try {
    if (!fs.existsSync(HISTORY_FILE)) return [];
    const data = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function saveRunToHistory(runSummary) {
  ensureDir();
  const list = loadHistory();
  const idx = list.findIndex((item) => item.id === runSummary.id);
  if (idx >= 0) {
    list[idx] = runSummary;
  } else {
    list.unshift(runSummary);
  }
  const trimmed = list.slice(0, 50);
  fs.writeFileSync(HISTORY_FILE, JSON.stringify(trimmed, null, 2), 'utf8');
  return trimmed;
}

function clearHistory() {
  ensureDir();
  fs.writeFileSync(HISTORY_FILE, '[]', 'utf8');
  return [];
}

module.exports = {
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings,
  loadHistory,
  saveRunToHistory,
  clearHistory,
};
