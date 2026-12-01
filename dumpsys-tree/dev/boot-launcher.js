#!/usr/bin/env node
/**
 * dumpsys-tree 一键启动器
 *
 *   node dev/boot-launcher.js            确保桥接在跑（没跑就后台起一个），然后开页面
 *   node dev/boot-launcher.js --install  注册 dumpsys-tree:// 协议（写 HKCU，不需要管理员）
 *
 * 页面上的「启动服务」按钮跳 dumpsys-tree://start，浏览器就会调到这里。
 */
'use strict';

const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { spawn, execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const HOST = '127.0.0.1';
const SCHEME = 'dumpsys-tree';
const PORT_FILE = path.join(ROOT, '.bridge-port');
const OUT_LOG = path.join(ROOT, 'server.out.log');
const ERR_LOG = path.join(ROOT, 'server.err.log');

function candidatePorts() {
  const out = [];
  if (process.env.PORT) out.push(Number(process.env.PORT));
  for (let p = 7788; p <= 7800; p++) out.push(p);
  return [...new Set(out.filter((p) => Number.isFinite(p) && p > 0))];
}

// 探一下某个端口上是不是我们自己的桥接
function probe(port, timeout = 700) {
  return new Promise((resolve) => {
    const req = http.get({ host: HOST, port, path: '/api/status', timeout }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (body.length < 4096) body += c; });
      res.on('end', () => {
        try {
          const j = JSON.parse(body);
          resolve(j && j.server && j.server.host === HOST ? port : 0);
        } catch { resolve(0); }
      });
    });
    req.on('error', () => resolve(0));
    req.on('timeout', () => { req.destroy(); resolve(0); });
  });
}

async function findRunning() {
  for (const p of candidatePorts()) {
    if (await probe(p)) return p;
  }
  return 0;
}

function nodeExe() {
  // 被 wscript/vbs 唤起时不一定继承 PATH，优先用当前进程的 node
  return process.execPath;
}

async function ensureBridge() {
  const alive = await findRunning();
  if (alive) return { port: alive, fresh: false };

  const out = fs.openSync(OUT_LOG, 'a');
  const err = fs.openSync(ERR_LOG, 'a');
  const child = spawn(nodeExe(), [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', out, err],
    windowsHide: true,
    env: process.env,
  });
  child.unref();

  const t0 = Date.now();
  while (Date.now() - t0 < 15000) {
    const p = await findRunning();
    if (p) return { port: p, fresh: true };
    await new Promise((r) => setTimeout(r, 250));
  }
  return { port: 0, fresh: false };
}

function openBrowser(url) {
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch { /* 打不开就算了，页面自己会轮询 */ }
}

/* -------------------------------------------------------------- install */

function registerScheme() {
  const vbs = path.join(ROOT, 'dev', 'boot-launcher.vbs');
  const wscript = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wscript.exe');
  const cmd = `"${wscript}" "${vbs}" "%1"`;
  const key = `HKCU\\Software\\Classes\\${SCHEME}`;
  const reg = (args) => execFileSync('reg', args, { stdio: 'pipe', windowsHide: true });

  reg(['add', key, '/ve', '/d', `URL:${SCHEME} Protocol`, '/f']);
  reg(['add', key, '/v', 'URL Protocol', '/d', '', '/f']);
  reg(['add', `${key}\\shell\\open\\command`, '/ve', '/d', cmd, '/f']);
  return { key, cmd, vbs };
}

function unregisterScheme() {
  execFileSync('reg', ['delete', `HKCU\\Software\\Classes\\${SCHEME}`, '/f'], { stdio: 'pipe', windowsHide: true });
}

/* ----------------------------------------------------------------- main */

(async () => {
  const arg = String(process.argv[2] || '').toLowerCase();

  if (arg === '--install' || arg === 'install') {
    if (!fs.existsSync(path.join(ROOT, 'dev', 'boot-launcher.vbs'))) {
      console.error('缺少 dev/boot-launcher.vbs');
      process.exit(1);
    }
    const r = registerScheme();
    console.log('已注册协议 ' + SCHEME + '://');
    console.log('  ' + r.key);
    console.log('  -> ' + r.cmd);
    console.log('');
    console.log('现在页面上的「启动服务」按钮就能用了（浏览器可能先弹一次放行提示）。');
    return;
  }

  if (arg === '--uninstall' || arg === 'uninstall') {
    try { unregisterScheme(); console.log('已移除协议 ' + SCHEME + '://'); }
    catch { console.log('协议本来就没注册'); }
    return;
  }

  // 默认：确保桥接在跑（dumpsys-tree://start 或 dumpsys-tree://host:port/...）
  const { port, fresh } = await ensureBridge();
  if (!port) {
    console.error('桥接没起来，看 ' + OUT_LOG + ' / ' + ERR_LOG);
    process.exit(2);
  }
  try { fs.writeFileSync(PORT_FILE, String(port), 'utf8'); } catch { /* ignore */ }

  // 协议调用时浏览器的 %1 可能是 dumpsys-tree://start/ ，默认回到正在跑的端口
  const url = `http://${HOST}:${port}`;
  // 默认不开浏览器： originating 页面会自己轮询到新端口；手动想在浏览器里看就加 --open
  if (arg === '--open') openBrowser(url);
  if (arg === '--autostart') {
    // 开机自启只负责把服务拉起来，不弹窗
    console.log(`[autostart] 桥接端口 ${port}${fresh ? '（新启动）' : '（已在运行）'}`);
    return;
  }
  console.log(`桥接端口 ${port}${fresh ? '（新启动）' : '（已在运行）'} → ${url}`);
})().catch((e) => {
  console.error(String((e && e.message) || e));
  process.exit(1);
});
