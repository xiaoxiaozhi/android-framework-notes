'use strict';
// 交互式会话里验证：点快捷命令「dumpsys window containers」→ 出树 + 截图
// 用法：node dev/e2e-containers.js
const { execSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const fs = require('node:fs');

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PAGE = 'file:///' + path.resolve(__dirname, '..', 'dumpsys-tree.html').replace(/\\/g, '/');
const SHOT = 'D:\\openclaw\\tmp\\ui-containers.png';
const CDP_PORT = 9361;
const TASK = 'dumpsys-tree-e2e2';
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
  async eval(expression, userGesture) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: !!userGesture });
    return r.result && r.result.result ? r.result.result.value : 'undefined';
  }
}

(async () => {
  const profile = path.join(os.tmpdir(), 'edge-cont-' + Date.now());
  const cmdFile = path.join(os.tmpdir(), 'dumpsys-tree-e2e2.cmd');
  fs.writeFileSync(cmdFile,
    `"${EDGE}" --remote-debugging-port=${CDP_PORT} --user-data-dir="${profile}" --no-first-run --no-default-browser-check --window-size=1300,820 "${PAGE}"\r\n`,
    'utf8');
  execSync(`schtasks /create /tn ${TASK} /tr "${cmdFile}" /sc once /st 23:59 /it /f`, { stdio: 'pipe' });
  execSync(`schtasks /run /tn ${TASK}`, { stdio: 'pipe' });

  try {
    let target = null;
    for (let i = 0; i < 60 && !target; i++) {
      await sleep(400);
      try {
        const list = await getJson(`http://127.0.0.1:${CDP_PORT}/json`);
        target = (list || []).find((t) => t.type === 'page' && /^file:/.test(t.url));
      } catch { /* wait */ }
    }
    if (!target) throw new Error('no target');
    const cdp = await Cdp.open(target.webSocketDebuggerUrl);
    await sleep(3000);

    const chips = await cdp.eval(`Array.from(document.querySelectorAll('#quick .qchip')).map(b=>b.textContent).join(' , ')`);
    console.log('CHIPS=' + chips);

    // 点第二个快捷命令
    const box = await cdp.eval(`(function(){var b=document.querySelectorAll('#quick .qchip')[1];var r=b.getBoundingClientRect();return Math.round(r.x+r.width/2)+','+Math.round(r.y+r.height/2);})()`);
    const [x, y] = String(box).split(',').map(Number);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    await sleep(400);
    console.log('CMD=' + await cdp.eval(`document.getElementById('cmd').value`));

    // Ctrl+Enter 执行
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, modifiers: 2 });

    let nodes = 0;
    for (let i = 0; i < 60; i++) {
      await sleep(300);
      nodes = Number(await cdp.eval(`window.__lab.state.nodes`));
      if (nodes > 0) break;
    }
    console.log('NODES=' + nodes);
    console.log('STATS=' + await cdp.eval(`document.getElementById('statsBar').textContent`));
    console.log('ROOTS=' + await cdp.eval(`Array.from(document.querySelectorAll('#tree > .node > .row .label')).slice(0,3).map(function(e){return e.textContent.slice(0,60)}).join(' || ')`));
    console.log('HSCROLL=' + await cdp.eval(`document.documentElement.scrollWidth + '>' + window.innerWidth`));

    const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(SHOT, Buffer.from(r.result.data, 'base64'));
    console.log('SHOT=' + SHOT + ' bytes=' + fs.statSync(SHOT).size);
  } finally {
    try { execSync(`schtasks /end /tn ${TASK}`, { stdio: 'pipe' }); } catch { /* ignore */ }
    try { execSync(`schtasks /delete /tn ${TASK} /f`, { stdio: 'pipe' }); } catch { /* ignore */ }
  }
})().catch((e) => { console.error('FAIL ' + e.message); process.exit(1); });
