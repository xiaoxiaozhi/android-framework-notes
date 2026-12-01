'use strict';
// 在交互式会话里开 Edge 并截图（headless 抓不到自定义协议确认，这里只做视觉核对）
const { execSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const fs = require('node:fs');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PAGE = process.argv[2] || ('file:///' + path.resolve(__dirname, '..', 'dumpsys-tree.html').replace(/\\/g, '/'));
const OUT = process.argv[3] || 'D:\\openclaw\\tmp\\ui.png';
const W = Number(process.argv[4] || 1400);
const H = Number(process.argv[5] || 900);
const CDP_PORT = 9360;
const TASK = 'dumpsys-tree-shot';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const getJson = (u) => new Promise((res, rej) => {
  http.get(u, (r) => { let b = ''; r.on('data', (c) => (b += c)); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej);
});

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.wait = new Map(); ws.onmessage = (ev) => { const m = JSON.parse(ev.data); const w = this.wait.get(m.id); if (w) { this.wait.delete(m.id); w(m); } }; }
  static async open(u) { const ws = new WebSocket(u); await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('ws error')); }); return new Cdp(ws); }
  send(method, params) {
    const id = ++this.id;
    return new Promise((res, rej) => {
      const t = setTimeout(() => { this.wait.delete(id); rej(new Error('timeout ' + method)); }, 20000);
      this.wait.set(id, (m) => { clearTimeout(t); res(m); });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
}

(async () => {
  const profile = path.join(os.tmpdir(), 'edge-shot-' + Date.now());
  const cmdFile = path.join(os.tmpdir(), 'dumpsys-tree-shot.cmd');
  fs.writeFileSync(cmdFile,
    `"${EDGE}" --remote-debugging-port=${CDP_PORT} --user-data-dir="${profile}" --no-first-run --no-default-browser-check --window-size=${W},${H} "${PAGE}"\r\n`,
    'utf8');
  execSync(`schtasks /create /tn ${TASK} /tr "${cmdFile}" /sc once /st 23:59 /it /f`, { stdio: 'pipe' });
  execSync(`schtasks /run /tn ${TASK}`, { stdio: 'pipe' });

  try {
    let target = null;
    for (let i = 0; i < 60 && !target; i++) {
      await sleep(400);
      try {
        const list = await getJson(`http://127.0.0.1:${CDP_PORT}/json`);
        target = (list || []).find((t) => t.type === 'page' && /^(file|http):/.test(t.url));
      } catch { /* wait */ }
    }
    if (!target) throw new Error('no target');
    const cdp = await Cdp.open(target.webSocketDebuggerUrl);
    await sleep(3500);
    const r = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    fs.writeFileSync(OUT, Buffer.from(r.result.data, 'base64'));
    console.log('SHOT=' + OUT + ' bytes=' + fs.statSync(OUT).size);
  } finally {
    try { execSync(`schtasks /end /tn ${TASK}`, { stdio: 'pipe' }); } catch { /* ignore */ }
    try { execSync(`schtasks /delete /tn ${TASK} /f`, { stdio: 'pipe' }); } catch { /* ignore */ }
  }
})().catch((e) => { console.error('FAIL ' + e.message); process.exit(1); });
