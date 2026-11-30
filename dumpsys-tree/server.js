#!/usr/bin/env node
/**
 * dumpsys-tree 本地桥接服务
 * 作用：浏览器不能直接跑 adb，这里用 node 起一个只监听 127.0.0.1 的小服务：
 *   GET  /api/status     -> adb 状态 + 已连接设备 + 设备详情（型号/版本/分辨率/前台窗口/电量）
 *   GET  /api/services   -> dumpsys -l 服务名列表（给前端补全用）
 *   POST /api/exec       -> { cmd, serial } 执行 adb shell 命令，返回原始文本
 * 不依赖任何 npm 包。
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');

const HOST = '127.0.0.1';
const BASE_PORT = Number(process.env.PORT || 7788);
const ROOT = __dirname;
const PUB = path.join(ROOT, 'public');
const MAX_BUFFER = 96 * 1024 * 1024;
const STARTED_AT = Date.now();

/* ------------------------------------------------------------------ adb */

function adbCandidates() {
  const list = [];
  if (process.env.ADB_PATH) list.push(process.env.ADB_PATH);
  if (process.env.ANDROID_HOME) list.push(path.join(process.env.ANDROID_HOME, 'platform-tools', 'adb.exe'));
  if (process.env.ANDROID_SDK_ROOT) list.push(path.join(process.env.ANDROID_SDK_ROOT, 'platform-tools', 'adb.exe'));
  const sdkRoots = [
    'D:\\AndroidSdk', 'C:\\AndroidSdk', 'D:\\Android\\Sdk', 'C:\\Android\\Sdk',
    'D:\\Sdk', 'C:\\Sdk',
    path.join(os.homedir(), 'AppData', 'Local', 'Android', 'Sdk'),
    path.join(os.homedir(), 'AppData', 'Local', 'Android', 'Sdk', 'platform-tools'),
  ];
  for (const r of sdkRoots) list.push(path.join(r, 'platform-tools', 'adb.exe'));
  list.push('adb.exe', 'adb');
  return [...new Set(list.filter(Boolean))];
}

function run(file, args, opts = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    execFile(file, args, {
      timeout: opts.timeout || 30000,
      maxBuffer: MAX_BUFFER,
      windowsHide: true,
      encoding: 'utf8',
      env: process.env,
    }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err && typeof err.code === 'number' ? err.code : (err ? 1 : 0),
        stdout: stdout || '',
        stderr: stderr || '',
        ms: Date.now() - t0,
        error: err ? String(err.message || err) : null,
        killed: !!(err && err.killed),
      });
    });
  });
}

let ADB = null;          // 已探明的 adb 可执行文件
let ADB_VERSION = '';    // 版本行
let ADB_PROBE_ERR = '';

async function probeAdb(force) {
  if (ADB && !force) return ADB;
  let lastErr = '';
  for (const cand of adbCandidates()) {
    const r = await run(cand, ['version'], { timeout: 8000 });
    if (r.ok && /Android Debug Bridge/i.test(r.stdout)) {
      ADB = cand;
      const m = r.stdout.match(/Version\s+([^\r\n]+)/i);
      ADB_VERSION = m ? m[1].trim() : '';
      ADB_PROBE_ERR = '';
      return ADB;
    }
    lastErr = r.error || r.stderr || 'not adb';
  }
  ADB = null;
  ADB_PROBE_ERR = lastErr || 'adb not found';
  return null;
}

function parseDevices(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^List of devices/i.test(line) || /^\*/.test(line)) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 2) continue;
    const serial = parts[0];
    const state = parts[1];
    const props = {};
    for (const p of parts.slice(2)) {
      const i = p.indexOf(':');
      if (i > 0) props[p.slice(0, i)] = p.slice(i + 1);
    }
    out.push({
      serial,
      state,
      model: props.model || '',
      product: props.product || '',
      device: props.device || '',
      transportId: props.transport_id || '',
      usb: props.usb || '',
    });
  }
  return out;
}

const DETECT_SECTIONS = [
  ['model', 'getprop ro.product.model'],
  ['release', 'getprop ro.build.version.release'],
  ['sdk', 'getprop ro.build.version.sdk'],
  ['abi', 'getprop ro.product.cpu.abi'],
  ['serialno', 'getprop ro.serialno'],
  ['size', 'wm size'],
  ['density', 'wm density'],
  ['uptime', 'cat /proc/uptime'],
  ['battery', 'dumpsys battery | grep -E "level|status|temperature|AC powered"'],
  ['focus', 'dumpsys window displays | grep -E "mCurrentFocus|mFocusedApp" | head -2'],
];

function detectScript() {
  const parts = [];
  for (const [key, cmd] of DETECT_SECTIONS) {
    parts.push(`echo "@@${key}@@"`);
    parts.push(cmd);
  }
  return parts.join('; ');
}

function splitSections(text) {
  const map = {};
  let cur = null;
  const buf = [];
  const flush = () => { if (cur) map[cur] = buf.join('\n').trim(); buf.length = 0; };
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^@@([\w]+)@@\s*$/);
    if (m) { flush(); cur = m[1]; continue; }
    if (cur) buf.push(line);
  }
  flush();
  return map;
}

function prettyUptime(s) {
  const sec = parseFloat(String(s).trim().split(/\s+/)[0]);
  if (!isFinite(sec)) return String(s || '').trim();
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${d ? d + 'd ' : ''}${h}h ${m}m`;
}

function prettyBattery(text) {
  const g = (k) => {
    const m = String(text).match(new RegExp(k + ':\\s*([^\\r\\n]+)', 'i'));
    return m ? m[1].trim() : '';
  };
  const lvl = g('level');
  const temp = g('temperature');
  return {
    level: lvl ? lvl + '%' : '',
    status: g('status'),
    temperature: temp ? (Number(temp) / 10).toFixed(1) + '°C' : '',
    powered: /AC powered:\s*true/i.test(text) ? 'AC' : (/USB powered:\s*true/i.test(text) ? 'USB' : ''),
  };
}

async function getStatus() {
  const started = Date.now();
  const adb = await probeAdb();
  const base = {
    ok: !!adb,
    adbPath: adb || '',
    adbVersion: ADB_VERSION,
    error: adb ? '' : ('未找到 adb：' + (ADB_PROBE_ERR || 'adb not in PATH')),
    server: { port: PORT_ACTUAL, host: HOST, uptimeMs: Date.now() - STARTED_AT, cwd: ROOT },
    checkedAt: new Date().toISOString(),
    ms: 0,
    devices: [],
  };
  if (!adb) { base.ms = Date.now() - started; return base; }

  const dev = await run(adb, ['devices', '-l'], { timeout: 15000 });
  base.serverOutput = dev.stdout.trim();
  base.devices = parseDevices(dev.stdout);

  await Promise.all(base.devices.map(async (d) => {
    if (d.state !== 'device') return;
    const r = await run(adb, ['-s', d.serial, 'shell', detectScript()], { timeout: 20000 });
    if (!r.ok && !r.stdout) { d.detailError = r.error || r.stderr; return; }
    const s = splitSections(r.stdout);
    const bat = prettyBattery(s.battery || '');
    d.detail = {
      model: (s.model || d.model || '').trim(),
      release: (s.release || '').trim(),
      sdk: (s.sdk || '').trim(),
      abi: (s.abi || '').trim(),
      serialno: (s.serialno || '').trim(),
      size: (s.size || '').replace(/^Physical size:\s*/i, '').replace(/\s*Override size:.*/i, '').trim(),
      density: (s.density || '').replace(/^Physical density:\s*/i, '').replace(/\s*Override density:.*/i, '').trim(),
      uptime: prettyUptime(s.uptime || ''),
      battery: bat,
      focus: (s.focus || '').replace(/^\s+/gm, '').trim(),
    };
  }));

  base.counts = {
    total: base.devices.length,
    online: base.devices.filter((d) => d.state === 'device').length,
    offline: base.devices.filter((d) => d.state !== 'device').length,
  };
  base.ms = Date.now() - started;
  return base;
}

/* --------------------------------------------------------- command utils */

function splitArgs(s) {
  const out = [];
  let cur = '';
  let q = null;
  for (const c of s) {
    if (q) {
      if (c === q) q = null; else cur += c;
    } else if (c === '"' || c === "'") {
      q = c;
    } else if (/\s/.test(c)) {
      if (cur) { out.push(cur); cur = ''; }
    } else {
      cur += c;
    }
  }
  if (cur) out.push(cur);
  return out;
}

const ADB_GLOBAL_FLAGS = new Set(['-d', '-e', '-t', '-H', '-P', '-L']);
// 不需要 shell 也不该带 -s 的 adb 子命令
const HOST_CMDS = new Set([
  'devices', 'connect', 'disconnect', 'start-server', 'kill-server', 'version',
  'wait-for-device', 'get-state', 'reconnect', 'pair',
]);
// 自身就是 adb 子命令、不需要补 shell 的
const NO_SHELL = new Set([
  ...HOST_CMDS, 'shell', 'root', 'unroot', 'remount', 'install', 'uninstall', 'push', 'pull',
  'logcat', 'bugreport', 'forward', 'reverse', 'reboot', 'backup', 'restore', 'emu', 'jdwp', 'sideload',
]);

function buildCommand(input, serial) {
  let s = String(input || '').trim().replace(/^[$#>]\s+/, '');
  if (!s) throw new Error('命令为空');
  s = s.replace(/^adb(\.exe)?\s+/i, '');
  if (/^shell\s+/i.test(s)) s = s.replace(/^shell\s+/i, '');
  const args = splitArgs(s);
  if (!args.length) throw new Error('命令为空');

  // 找第一个非 adb 选项的 token，当作子命令
  let idx = 0;
  let hasSerial = false;
  let explicitSerial = '';
  while (idx < args.length) {
    const a = args[idx];
    if (a === '-s') {
      hasSerial = true;
      explicitSerial = args[idx + 1] || '';
      idx += 2;
      continue;
    }
    if (a === '-H' || a === '-P' || a === '-L') { idx += 2; continue; }
    if (ADB_GLOBAL_FLAGS.has(a)) { idx += 1; continue; }
    break;
  }
  const sub = (args[idx] || '').toLowerCase();

  // 主机级命令（devices/connect/version…）：不加 -s，也不加 shell
  if (HOST_CMDS.has(sub)) return args.slice(0);
  const final = [];
  if (!hasSerial && serial) final.push('-s', serial);
  final.push(...args);

  if (!NO_SHELL.has(sub)) {
    // 把 shell 插到设备参数后面
    let i = 0;
    while (i < final.length) {
      if (final[i] === '-s') { i += 2; continue; }
      if (final[i] === '-H' || final[i] === '-P' || final[i] === '-L') { i += 2; continue; }
      if (ADB_GLOBAL_FLAGS.has(final[i])) { i += 1; continue; }
      break;
    }
    final.splice(i, 0, 'shell');
  }
  return final;
}

function isHostLevel(args) {
  let i = 0;
  while (i < args.length) {
    const a = args[i];
    if (a === '-s' || a === '-H' || a === '-P' || a === '-L') { i += 2; continue; }
    if (a.startsWith('-')) { i += 1; continue; }
    return HOST_CMDS.has(a.toLowerCase());
  }
  return false;
}

/* -------------------------------------------------------------- http api */

function j(res, code, obj, extra) {
  const body = JSON.stringify(obj);
  res.writeHead(code, Object.assign({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  }, extra || {}));
  res.end(body);
}

// 单文件 HTML 用 file:// 打开时 Origin 是 "null"，允许它调本地服务
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type',
  'access-control-max-age': '600',
};

// 本机 / 局域网 / tailnet 页面可以调，别的网站不行
function originAllowed(origin, host) {
  if (!origin) return true;            // fetch 同源请求、命令行
  // 单文件版用 file:// 打开时，不同浏览器给的 Origin 不一样：
  // 有的是 null，有的（Chromium/Edge 新版）直接是 file:// 或 file://xxx
  if (origin === 'null') return true;
  if (/^file:\/\//i.test(origin)) return true;
  let u;
  try { u = new URL(origin); } catch { return false; }
  const h = String(host || '').toLowerCase();
  const hn = u.host.toLowerCase();
  if (hn === h) return true;
  if (/^(localhost|\[::1\]|127\.)/.test(u.hostname)) return true;
  if (/\.ts\.net$/.test(u.hostname)) return true;   // tailscale 门户
  if (/^10\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\./.test(u.hostname)) return true;
  return false;
}

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

async function handler(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || HOST}`);
  const p = url.pathname;
  const J = (code, obj) => j(res, code, obj, CORS);

  if (p.startsWith('/api/')) {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, CORS);
      return res.end();
    }
    if (!originAllowed(req.headers.origin, req.headers.host)) {
      return J(403, { ok: false, error: '拒绝跨源请求' });
    }
  }

  if (p === '/api/status') {
    try { return J(200, await getStatus()); }
    catch (e) { return J(500, { ok: false, error: String(e && e.message || e) }); }
  }

  if (p === '/api/services') {
    const adb = await probeAdb();
    if (!adb) return J(200, { ok: false, error: 'adb 不可用', services: [] });
    const r = await run(adb, ['shell', 'dumpsys', '-l'], { timeout: 20000 });
    const services = r.stdout.split(/\r?\n/).map((s) => s.trim())
      .filter((s) => s && !/^Currently running services/i.test(s) && !/^DUMP OF SERVICE/i.test(s))
      .filter((s) => /^[\w.\-]+$/.test(s));
    return J(200, { ok: r.ok, services, ms: r.ms, error: r.ok ? '' : (r.error || r.stderr) });
  }

  if (p === '/api/exec' && req.method === 'POST') {
    let payload = {};
    try { payload = JSON.parse((await readBody(req)) || '{}'); }
    catch { return J(400, { ok: false, error: 'JSON 解析失败' }); }
    const adb = await probeAdb();
    if (!adb) return J(200, { ok: false, error: '未找到 adb，请确认 platform-tools 在 PATH 或 ANDROID_HOME 里' });

    let args;
    try { args = buildCommand(payload.cmd, payload.serial); }
    catch (e) { return J(200, { ok: false, error: String(e.message || e) }); }

    const devCheck = await run(adb, ['devices'], { timeout: 10000 });
    const online = parseDevices(devCheck.stdout).filter((d) => d.state === 'device');
    const hostLevel = isHostLevel(args);
    if (!online.length && !hostLevel) {
      return J(200, { ok: false, error: '没有处于 device 状态的设备', devices: [] });
    }
    const hasSerialFlag = args.includes('-s');
    if (!hasSerialFlag && !hostLevel && online.length > 1) {
      return J(200, { ok: false, error: `检测到 ${online.length} 台设备，请在上方选择设备或命令里带 -s <serial>` });
    }

    const r = await run(adb, args, { timeout: 120000 });
    const text = r.stdout || '';
    return J(200, {
      ok: r.ok,
      cmd: [adb, ...args].join(' '),
      text,
      stderr: r.stderr,
      error: r.ok ? '' : (r.error || r.stderr || 'adb 执行失败'),
      ms: r.ms,
      lines: text ? text.split(/\r?\n/).length : 0,
      bytes: Buffer.byteLength(text, 'utf8'),
      truncated: !r.ok && /maxBuffer/i.test(String(r.error || '')),
    });
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    if (p === '/') return serveFile(path.join(PUB, 'index.html'), res);
    // 允许直接取 public 下的静态文件
    if (/^\/[\w.-]+\.(html|js|css|png|svg|ico|json|txt)$/.test(p)) {
      return serveFile(path.normalize(path.join(PUB, p.slice(1))), res);
    }
    if (p.startsWith('/static/')) {
      const f = path.normalize(path.join(PUB, p.slice('/static/'.length)));
      if (!f.startsWith(PUB)) return J(403, { ok: false, error: 'forbidden' });
      return serveFile(f, res);
    }
  }
  return J(404, { ok: false, error: 'not found' });
}

function serveFile(file, res) {
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('404'); }
    res.writeHead(200, {
      'content-type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(buf);
  });
}

/* ----------------------------------------------------------------- main */

let PORT_ACTUAL = BASE_PORT;

function listen(port, attempt = 0) {
  const server = http.createServer((req, res) => {
    handler(req, res).catch((e) => {
      try { j(res, 500, { ok: false, error: String(e && e.message || e) }); } catch { /* ignore */ }
    });
  });
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE' && attempt < 12) return listen(port + 1, attempt + 1);
    console.error('[dumpsys-tree] 启动失败:', e.message);
    process.exit(1);
  });
  server.listen(port, HOST, async () => {
    PORT_ACTUAL = port;
    const adb = await probeAdb();
    console.log('');
    console.log('  dumpsys-tree  →  http://' + HOST + ':' + port);
    console.log('  adb          →  ' + (adb ? adb + '  (' + ADB_VERSION + ')' : '未找到 (设 ADB_PATH 或把 platform-tools 加进 PATH)'));
    const st = await getStatus();
    console.log('  devices      →  ' + (st.devices.length
      ? st.devices.map((d) => `${d.serial}[${d.state}]`).join(', ')
      : '无'));
    console.log('');
  });
}

listen(BASE_PORT);
