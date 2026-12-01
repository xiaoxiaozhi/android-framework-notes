'use strict';
// 用真实设备状态变化验证：battery 100 -> 42 的 diff
const http = require('node:http');
const { execSync } = require('node:child_process');

const PORT = Number(process.argv[2] || 9370);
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
      const t = setTimeout(() => { this.wait.delete(id); rej(new Error('timeout ' + method)); }, 25000);
      this.wait.set(id, (m) => { clearTimeout(t); res(m); });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression, userGesture) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: !!userGesture });
    if (r.result && r.result.exceptionDetails) return 'EXC:' + JSON.stringify(r.result.exceptionDetails.text);
    return r.result && r.result.result ? r.result.result.value : undefined;
  }
}

const adb = (cmd) => execSync(`adb -s emulator-5554 shell "${cmd}"`, { encoding: 'utf8' });

(async () => {
  const list = await getJson(`http://127.0.0.1:${PORT}/json`);
  const t = (list || []).find((x) => x.type === 'page' && /127\.0\.0\.1:7788/.test(x.url));
  if (!t) throw new Error('no page target');
  const c = await Cdp.open(t.webSocketDebuggerUrl);
  await sleep(1200);

  // 1) 电量 100
  adb('dumpsys battery reset');
  await sleep(800);
  await c.eval(`window.__lab.runCommand('dumpsys battery')`, true);
  for (let i = 0; i < 50; i++) { await sleep(250); if (await c.eval('window.__lab.state.nodes') > 0) break; }
  const a = await c.eval('window.__lab.getRaw()');
  console.log('A_LEVEL=' + (/level:\s*(\d+)/.exec(a) || [])[1] + ' A_STATUS=' + (/status:\s*(\d+)/.exec(a) || [])[1]);

  // 2) 改成 42 / charging
  adb('dumpsys battery set level 42');
  adb('dumpsys battery set status 3');
  await sleep(600);

  await c.eval(`window.__lab.runCommand('dumpsys battery')`, true);
  for (let i = 0; i < 50; i++) { await sleep(250); if (await c.eval('window.__lab.state.nodes') > 0) break; }
  const b = await c.eval('window.__lab.getRaw()');
  console.log('B_LEVEL=' + (/level:\s*(\d+)/.exec(b) || [])[1] + ' B_STATUS=' + (/status:\s*(\d+)/.exec(b) || [])[1]);

  // 3) 对比
  await c.eval(`document.querySelector('[data-tab="diff"]').click()`);
  const ok = await c.eval('window.DiffLab.diffWithPrevious()');
  await sleep(900);
  console.log('DIFF=' + ok);
  console.log('STATS=' + String(await c.eval(`document.getElementById('diffStats').textContent.replace(/\\s+/g,' ').trim()`)));
  console.log('MOD_ROWS=' + await c.eval(`document.querySelectorAll('#diffCols .dline.mod').length`));
  console.log('INS=' + await c.eval(`Array.from(document.querySelectorAll('#diffCols ins')).map(e=>e.textContent).join('|')`));
  console.log('DEL=' + await c.eval(`Array.from(document.querySelectorAll('#diffCols del')).map(e=>e.textContent).join('|')`));
  console.log('SCOPES=' + await c.eval(`Array.from(document.querySelectorAll('#diffCols .dline.mod .dscope')).map(e=>e.textContent.trim()).slice(0,2).join(' || ')`));

  const shot = await c.send('Page.captureScreenshot', { format: 'png' });
  require('node:fs').writeFileSync('D:\\openclaw\\tmp\\diff-battery.png', Buffer.from(shot.result.data, 'base64'));
  console.log('SHOT=diff-battery.png');

  adb('dumpsys battery reset');
  c.ws.close && c.ws.close();
})().catch((e) => { console.error('FAIL ' + e.message); process.exit(1); });
