'use strict';
const http = require('node:http');
const { spawn } = require('node:child_process');
const url = 'http://127.0.0.1:' + (Number(process.env.PORT) || 4318);
let tries = 0;
function open() {
  const cmd = process.platform === 'win32' ? 'cmd.exe' : process.platform === 'darwin' ? 'open' : process.env.TERMUX_VERSION || process.env.PREFIX?.includes('com.termux') ? 'termux-open-url' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/d', '/c', 'start', '', url] : [url];
  const child = spawn(cmd, args, { stdio: 'ignore', windowsHide: true, detached: true });
  child.on('error', () => {}); child.unref();
}
function check() {
  if (++tries > 40) return;
  const req = http.get(url + '/api/state', res => { res.resume(); if (res.statusCode === 200) open(); else setTimeout(check, 300); });
  req.setTimeout(800, () => req.destroy()); req.on('error', () => setTimeout(check, 300));
}
check();
