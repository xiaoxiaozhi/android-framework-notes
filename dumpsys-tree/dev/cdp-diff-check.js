'use strict';
// 在已开的 Edge（CDP 9370）里操作页面，验证 diff 视图 http 模式
const http = require('node:http');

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

(async () => {
  const list = await getJson(`http://127.0.0.1:${PORT}/json`);
  const t = (list || []).find((x) => x.type === 'page' && /dumpsys-tree\.html|127\.0\.0\.1:7788/.test(x.url));
  if (!t) throw new Error('no page target');
  const c = await Cdp.open(t.webSocketDebuggerUrl);
  await sleep(1500);

  console.log('HAS_DIFFLAB=' + await c.eval('typeof window.DiffLab'));
  console.log('HAS_DIFFX=' + await c.eval('typeof window.DiffX'));

  // 点对比 tab
  await c.eval(`document.querySelector('[data-tab="diff"]').click()`);
  await sleep(400);
  console.log('PANE_ON=' + await c.eval(`document.getElementById('pane-diff').classList.contains('on')`));
  console.log('HSCROLL_BEFORE=' + await c.eval(`document.documentElement.scrollWidth + '>' + window.innerWidth`));

  // 真跑两次命令
  await c.eval(`window.__lab.runCommand('dumpsys window containers')`, true);
  for (let i = 0; i < 80; i++) { await sleep(300); if (await c.eval('window.__lab.state.nodes') > 0) break; }
  const first = await c.eval('window.__lab.getRaw().length');
  await c.eval(`window.__lab.runCommand('dumpsys window containers')`, true);
  for (let i = 0; i < 80; i++) { await sleep(300); if (await c.eval('window.__lab.state.nodes') > 0) break; }

  console.log('RUNS=' + first);
  console.log('SNAPS=' + await c.eval('window.DiffLab.state.snaps.length'));

  const ok = await c.eval('window.DiffLab.diffWithPrevious()');
  console.log('DIFF_WITH_PREV=' + ok);
  await sleep(800);

  console.log('STATS=' + String(await c.eval(`document.getElementById('diffStats').textContent.replace(/\\s+/g,' ').trim()`)));
  console.log('ROWS=' + await c.eval(`document.querySelectorAll('#diffCols .dline').length`));
  console.log('HSCROLL_AFTER=' + await c.eval(`document.documentElement.scrollWidth + '>' + window.innerWidth`));

  // 取消折叠看全量
  await c.eval(`document.getElementById('optFold').checked=false; document.getElementById('optFold').dispatchEvent(new Event('change'));`);
  await sleep(500);
  console.log('ROWS_FULL=' + await c.eval(`document.querySelectorAll('#diffCols .dline').length`));

  c.ws.close && c.ws.close();
})().catch((e) => { console.error('FAIL ' + e.message); process.exit(1); });
