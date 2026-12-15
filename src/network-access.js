'use strict';
const os = require('node:os');
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const { capture } = require('./process-launcher');
function normalizeIP(value) { return String(value || '').toLowerCase().replace(/^::ffff:/, ''); }
function isTailscaleIP(value) {
  const ip = normalizeIP(value);
  if (net.isIP(ip) === 4) { const p = ip.split('.').map(Number); return p[0] === 100 && p[1] >= 64 && p[1] <= 127 && !(p[1] === 100 && p[2] === 0); }
  return net.isIP(ip) === 6 && ip.startsWith('fd7a:115c:a1e0:');
}
function isLoopback(value) { const ip = normalizeIP(value); return ip === '::1' || net.isIP(ip) === 4 && ip.startsWith('127.'); }
function authority(ip, port) { return (net.isIP(ip) === 6 ? '[' + ip + ']' : ip) + ':' + port; }
function runtimeInfo(env=process.env, platform=process.platform) {
  const termux=platform==='android'||!!env.TERMUX_VERSION||String(env.PREFIX||'').includes('com.termux');
  return { platform:termux?'android-termux':platform, arch:process.arch, nodeVersion:process.version, label:termux?'Android · Termux':({win32:'Windows',darwin:'macOS',linux:'Linux'})[platform]||platform };
}
function validateNetworkSettings(input) {
  const out={};
  if(input.tailscaleMode!==undefined){if(!['auto','off','userspace'].includes(input.tailscaleMode))throw new Error('Tailscale 연결 방식을 확인해 주세요.');out.tailscaleMode=input.tailscaleMode;}
  if(input.tailscaleIP!==undefined){if(typeof input.tailscaleIP!=='string'||input.tailscaleIP.trim()&&!isTailscaleIP(input.tailscaleIP.trim()))throw new Error('실행 기기의 Tailscale IP를 입력해 주세요.');out.tailscaleIP=input.tailscaleIP.trim();}
  if(input.tailscaleSocket!==undefined){if(typeof input.tailscaleSocket!=='string'||input.tailscaleSocket.length>1024||/[\r\n\0]/.test(input.tailscaleSocket))throw new Error('Tailscale 소켓 경로를 확인해 주세요.');out.tailscaleSocket=input.tailscaleSocket.trim();}
  return out;
}
function networkEnvironment(settings, env=process.env) {
  return {...env,STUDIO_TAILSCALE_MODE:env.STUDIO_TAILSCALE_MODE??settings.tailscaleMode??'auto',STUDIO_TAILSCALE_IP:env.STUDIO_TAILSCALE_IP??settings.tailscaleIP??'',STUDIO_TAILSCALE_SOCKET:env.STUDIO_TAILSCALE_SOCKET??settings.tailscaleSocket??''};
}
async function discoverTailscale({ env = process.env, interfaces = () => os.networkInterfaces(), run = capture } = {}) {
  const mode=env.STUDIO_TAILSCALE==='off'?'off':env.STUDIO_TAILSCALE_MODE||'auto';
  validateNetworkSettings({tailscaleMode:mode});
  if (mode === 'off') return { addresses: [], names: [], disabled: true, mode };
  const addresses = new Set(), names = new Set(); let warning = '';
  let bin = env.STUDIO_TAILSCALE_PATH || 'tailscale';
  if (process.platform === 'win32' && !env.STUDIO_TAILSCALE_PATH) { const candidate = path.join(env.ProgramFiles || 'C:\\Program Files', 'Tailscale', 'tailscale.exe'); if (fs.existsSync(candidate)) bin = candidate; }
  let status;
  try { status = JSON.parse(await run(bin, [...(env.STUDIO_TAILSCALE_SOCKET?['--socket='+env.STUDIO_TAILSCALE_SOCKET]:[]),'status', '--json'], { timeout: 2000 })); } catch {}
  if (status?.BackendState === 'Running' && status.Self) {
    for (const ip of status.Self.TailscaleIPs || []) if (isTailscaleIP(ip)) addresses.add(normalizeIP(ip));
    for (const raw of [status.Self.DNSName, status.Self.HostName]) { const name = String(raw || '').toLowerCase().replace(/\.$/, ''); if (/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(name)) names.add(name); }
  }
  // Interface fallback supports systems where the Tailscale CLI is not in PATH.
  if (!status || status.BackendState === 'Running') {
    try { for (const [name, entries] of Object.entries(interfaces())) for (const entry of entries || []) {
      if (!entry.internal && /tailscale|utun|^tun\d+$/i.test(name) && isTailscaleIP(entry.address)) addresses.add(normalizeIP(entry.address));
    } } catch { warning = '이 환경에서 네트워크 주소 자동 확인을 사용할 수 없습니다.'; }
  }
  if (env.STUDIO_TAILSCALE_IP) {
    const ip = env.STUDIO_TAILSCALE_IP.trim();
    if (!isTailscaleIP(ip)) throw new Error('STUDIO_TAILSCALE_IP에 이 기기의 Tailscale IP를 입력해 주세요.');
    addresses.add(normalizeIP(ip));
  }
  return { addresses: [...addresses], names: [...names], warning, disabled: false, mode };
}
class NetworkAccess {
  constructor(port) { this.port = port; this.hosts = new Set(['127.0.0.1:' + port, 'localhost:' + port]); this.remote = []; this.warnings = []; this.disabled = false; this.mode='auto'; this.runtime=runtimeInfo(); this.routes=[]; }
  add(ip, names = [], transport = 'direct') {
    this.routes.push({address:ip,transport});
    this.remote.push('http://' + authority(ip, this.port)); this.hosts.add(authority(ip, this.port));
    for (const name of names) this.hosts.add(name + ':' + this.port);
  }
  check(req) {
    if (!isLoopback(req.socket.remoteAddress) && !isTailscaleIP(req.socket.remoteAddress)) return '실행 기기 내부 또는 Tailscale 기기에서 접속해 주세요.';
    const host = String(req.headers.host || '').toLowerCase();
    if (!this.hosts.has(host)) return '안내된 실행 기기 내부 또는 Tailscale 주소에서 열어 주세요.';
    if (req.headers.origin && req.headers.origin.toLowerCase() !== 'http://' + host) return '다른 사이트에서의 요청은 허용되지 않습니다.';
    if (req.headers['sec-fetch-site'] === 'cross-site') return '프로그램을 연 주소에서 요청해 주세요.';
    return '';
  }
  snapshot() { return { localUrl: 'http://127.0.0.1:' + this.port, tailscaleUrls: this.remote, disabled: this.disabled, warnings: this.warnings, mode:this.mode, runtime:this.runtime, routes:this.routes }; }
}
module.exports = { discoverTailscale, NetworkAccess, isTailscaleIP, isLoopback, authority, runtimeInfo, validateNetworkSettings, networkEnvironment };
