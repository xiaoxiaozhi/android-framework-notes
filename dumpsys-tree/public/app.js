/* ============================================================
   dumpsys tree — 前端
   1) 解析：按缩进把 dumpsys 文本还原成层级树
   2) 渲染：懒加载子节点，几万行也不一次性铺开
   3) 桥接：/api/status 取设备，/api/exec 跑 adb
   ============================================================ */
'use strict';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

// 单文件版用 file:// 打开时没有同源服务，回退到本地桥接。
// 端口不写死：server.js 被占会自动往后挪，这里按 7788~7800 逐个探。
const IS_FILE = location.protocol === 'file:';
const BASE_PORT = 7788;
const LAST_PORT = 7800;
let bridgePort = Number(new URLSearchParams(location.search).get('port')) || 0;

function apiBase() {
  return IS_FILE ? 'http://127.0.0.1:' + (bridgePort || BASE_PORT) : '';
}

function bridgePorts() {
  const list = [];
  const fromUrl = Number(new URLSearchParams(location.search).get('port')) || 0;
  if (fromUrl) list.push(fromUrl);
  if (bridgePort) list.push(bridgePort);
  for (let p = BASE_PORT; p <= LAST_PORT; p++) list.push(p);
  return [...new Set(list)];
}

// 挨个端口敲 /api/status，认哪一个是自己的桥接
async function discoverBridge() {
  if (!IS_FILE) return;
  const port = await findBridgePort();
  if (port) bridgePort = port;
}

const state = {
  model: null,      // 树根
  raw: '',          // 原始文本
  devices: [],
  serial: '',
  filter: '',
  selectedRow: null,
  nodes: 0,
  maxDepth: 0,
  rawLines: 0,
  rawBytes: 0,
  meta: null,
  source: '',
  hIdx: -1,
};

/* ------------------------------------------------------------ 解析 */

// 全是分隔符的行（----、====、····）当装饰丢掉
const SEP_RE = /^[\s=\-–—_*·.]+$/;

function parseDump(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const root = { text: '', indent: -1, depth: -1, children: [], line: -1, parent: null };
  const stack = [root];
  let nodes = 0;
  let maxDepth = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;
    if (SEP_RE.test(raw)) continue;
    const expanded = raw.replace(/\t/g, '    ');
    const trimmed = expanded.trim();
    const indent = expanded.length - expanded.trimStart().length;

    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
    const parent = stack[stack.length - 1];
    const node = { text: trimmed, indent, depth: parent.depth + 1, children: [], line: i, parent };
    parent.children.push(node);
    stack.push(node);
    nodes++;
    if (node.depth > maxDepth) maxDepth = node.depth;
  }
  return { root, nodes, maxDepth };
}

function subtreeCount(node) {
  if (node._count !== undefined) return node._count;
  let n = 0;
  for (const c of node.children) n += 1 + subtreeCount(c);
  return (node._count = n);
}

/* ------------------------------------------------------------ 着色 */

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// 顺序有意义：先字符串，再 key=，再十六进制，再布尔，最后数字
const TOKEN_SRC = [
  '"[^"]{0,300}?"',
  '[A-Za-z_$][\\w.$\\[\\]]{0,80}=',
  '(?<![\\w.])0x[0-9a-fA-F]+\\b',
  '(?<![\\w.])-?\\b(?:true|false|null|NaN)\\b',
  '(?<![\\w.])-?\\d+(?:\\.\\d+)?\\b',
].join('|');

function classify(tok) {
  if (tok[0] === '"') return 'v';
  if (tok.endsWith('=')) return 'k';
  if (/^0x/i.test(tok)) return 'n';
  if (/^(true|false|null|NaN)$/.test(tok)) return 'b';
  return 'n';
}

/**
 * 给一行文本上色 + 高亮过滤词。
 * 逐字符打标，再合并同标 run，避免用正则替换 HTML 时误伤标签。
 */
function renderLabel(text, q) {
  const len = text.length;
  const cls = new Array(len).fill('');
  const re = new RegExp(TOKEN_SRC, 'g');
  let m;
  while ((m = re.exec(text))) {
    if (!m[0].length) { re.lastIndex++; continue; }
    const c = classify(m[0]);
    for (let i = m.index; i < m.index + m[0].length && i < len; i++) cls[i] = c;
  }
  const hl = new Array(len).fill(false);
  if (q) {
    const lo = text.toLowerCase();
    const qq = q.toLowerCase();
    let i = 0;
    while ((i = lo.indexOf(qq, i)) >= 0) {
      for (let k = i; k < i + qq.length && k < len; k++) hl[k] = true;
      i += qq.length;
    }
  }
  let html = '';
  let i = 0;
  while (i < len) {
    let j = i;
    while (j < len && cls[j] === cls[i] && hl[j] === hl[i]) j++;
    let chunk = esc(text.slice(i, j));
    if (hl[i]) chunk = '<mark>' + chunk + '</mark>';
    html += cls[i] ? `<span class="${cls[i]}">${chunk}</span>` : chunk;
    i = j;
  }
  return html;
}

/* ------------------------------------------------------------ 渲染 */

const treeEl = $('#tree');
const treeEmpty = $('#treeEmpty');

function makeRow(node) {
  const wrap = document.createElement('div');
  wrap.className = 'node';
  wrap._node = node;

  const row = document.createElement('div');
  row.className = 'row';

  const hasKids = node.children.length > 0;
  const twist = document.createElement('span');
  twist.className = 'twist' + (hasKids ? '' : ' leaf');
  twist.textContent = '▶';
  twist.setAttribute('role', 'button');
  twist.setAttribute('aria-label', hasKids ? '展开/折叠' : '');

  const label = document.createElement('span');
  label.className = 'label';
  label.dataset.text = node.text;
  label.innerHTML = renderLabel(node.text, state.filter);
  if (hasKids) {
    const cnt = document.createElement('span');
    cnt.className = 'cnt';
    cnt.textContent = subtreeCount(node);
    cnt.title = '子节点数';
    label.appendChild(cnt);
  }

  row.appendChild(twist);
  row.appendChild(label);
  wrap.appendChild(row);

  const kids = document.createElement('div');
  kids.className = 'kids';
  wrap.appendChild(kids);

  if (hasKids) {
    twist.addEventListener('click', (e) => { e.stopPropagation(); toggle(wrap); });
    row.addEventListener('dblclick', (e) => {
      if (e.target.closest('.twist')) return;
      toggle(wrap);
    });
  }

  row.addEventListener('click', () => {
    if (state.selectedRow) state.selectedRow.classList.remove('sel');
    row.classList.add('sel');
    state.selectedRow = row;
    showPath(node);
  });

  return wrap;
}

function toggle(wrap, force) {
  const open = force === undefined ? !wrap.classList.contains('open') : force;
  if (open && !wrap._rendered) {
    const kids = wrap.querySelector('.kids');
    const frag = document.createDocumentFragment();
    for (const c of wrap._node.children) frag.appendChild(makeRow(c));
    kids.appendChild(frag);
    wrap._rendered = true;
  }
  wrap.classList.toggle('open', open);
}

function renderTree(model) {
  treeEl.innerHTML = '';

  if (!model || !model.children.length) {
    treeEmpty.style.display = '';
    treeEl.appendChild(treeEmpty);
    return;
  }
  treeEmpty.style.display = 'none';

  const frag = document.createDocumentFragment();
  for (const c of model.children) frag.appendChild(makeRow(c));
  treeEl.appendChild(frag);

  // 首屏展开：根少就多展一层；节点多的输出只展开到预算上限，避免一上去就铺 1w+ DOM
  const depth = model.children.length <= 2 ? 3 : 2;
  const BUDGET = 1600;
  let level = Array.from(treeEl.children).filter((e) => e._node);
  let rendered = level.length;
  for (let d = 0; d < depth; d++) {
    const next = [];
    for (const el of level) {
      if (!el._node || !el._node.children.length) continue;
      if (rendered + el._node.children.length > BUDGET) continue;
      toggle(el, true);
      const kids = Array.from(el.querySelector('.kids').children);
      rendered += kids.length;
      next.push(...kids);
    }
    if (!next.length) break;
    level = next;
  }
}

const MAX_RENDER = 14000; // 一次展开最多铺这么多节点，超过就分块 + 封顶

function expandAll(open) {
  if (!state.model) return;
  if (!open) {
    for (const el of Array.from(treeEl.children)) {
      if (!el._node) continue;
      el.classList.remove('open');
    }
    return;
  }
  // 分块展开：每帧只处理一小批，避免 1w+ 节点阻塞主线程
  const queue = Array.from(treeEl.children).filter((e) => e._node);
  let rendered = treeEl.querySelectorAll('.node').length;
  let stopped = false;
  const step = () => {
    const t0 = performance.now();
    while (queue.length && performance.now() - t0 < 12) {
      const el = queue.shift();
      if (!el._node || !el._node.children.length) continue;
      if (rendered + el._node.children.length > MAX_RENDER) { stopped = true; continue; }
      toggle(el, true);
      const kids = Array.from(el.querySelector('.kids').children);
      rendered += kids.length;
      queue.push(...kids);
    }
    if (queue.length) requestAnimationFrame(step);
    else if (stopped) setStats([{ t: `已展开到 ${rendered} 个节点，再往下请用搜索或逐层展开`, cls: 'warn' }]);
  };
  requestAnimationFrame(step);
}

function expandTo(level) {
  if (!state.model) return;
  let rendered = treeEl.querySelectorAll('.node').length;
  let stopped = false;
  const walk = (wrap, d) => {
    if (d >= level || stopped) return;
    if (!wrap._node || !wrap._node.children.length) return;
    if (rendered + wrap._node.children.length > MAX_RENDER) { stopped = true; return; }
    toggle(wrap, true);
    const kids = Array.from(wrap.querySelector('.kids').children);
    rendered += kids.length;
    for (const c of kids) walk(c, d + 1);
  };
  for (const el of Array.from(treeEl.children)) if (el._node) walk(el, 0);
  if (stopped) setStats([{ t: `已展开到 ${rendered} 个节点上限`, cls: 'warn' }]);
}

function showPath(node) {
  const parts = [];
  let p = node;
  while (p && p.parent) { parts.unshift(p.text.slice(0, 40)); p = p.parent; }
  const path = parts.join(' › ');
  const bar = $('#pathBar');
  bar.style.display = '';
  bar.title = path;
  bar.innerHTML = `<span class="pl">路径</span> ${esc(path.length > 240 ? '…' + path.slice(-240) : path)}`;
}

/* ------------------------------------------------------------ 过滤 */

function matches(node, ql) {
  if (node.text.toLowerCase().includes(ql)) return true;
  return node.children.some((c) => matches(c, ql));
}

function applyFilter(q) {
  state.filter = q || '';
  if (!state.model) return;

  if (!state.filter) {
    renderTree(state.model);
    setStatsFromModel();
    return;
  }

  const ql = state.filter.toLowerCase();
  let hits = 0;
  const frag = document.createDocumentFragment();

  const build = (node) => {
    const self = node.text.toLowerCase().includes(ql);
    const kidEls = [];
    for (const c of node.children) {
      if (!matches(c, ql)) continue;
      const el = build(c);
      if (el) kidEls.push(el);
    }
    if (!self && !kidEls.length) return null;
    if (self) hits++;
    const wrap = makeRow(node);
    if (kidEls.length) {
      const kids = wrap.querySelector('.kids');
      const f = document.createDocumentFragment();
      for (const el of kidEls) f.appendChild(el);
      kids.appendChild(f);
      wrap._rendered = true;
      wrap.classList.add('open');
    }
    return wrap;
  };

  for (const c of state.model.children) {
    if (!matches(c, ql)) continue;
    const el = build(c);
    if (el) frag.appendChild(el);
  }

  const count = frag.childNodes.length;
  treeEl.innerHTML = '';
  treeEl.appendChild(frag);

  if (!count) {
    treeEl.innerHTML = `<div class="empty"><p>没有匹配 <code>${esc(state.filter)}</code> 的行</p></div>`;
    setStats([{ html: `过滤 <b>${esc(state.filter)}</b> · 0 命中`, cls: 'warn' }]);
  } else {
    setStats([
      { html: `过滤 <b>${esc(state.filter)}</b> · 命中 <b>${hits}</b> 行` },
      { html: `显示根 <b>${count}</b> 个` },
      { html: `共 <b>${state.nodes}</b> 节点` },
    ]);
  }
}

/* ------------------------------------------------------------ 状态条 */

function setStats(items) {
  const bar = $('#statsBar');
  bar.innerHTML = items.map((it) =>
    `<span class="stat ${it.cls || ''}">${it.html !== undefined ? it.html : esc(it.t)}</span>`
  ).join('');
}

function setStatsFromModel() {
  const items = [];
  items.push({ html: `<b>${state.nodes}</b> 节点 · 深度 <b>${state.maxDepth}</b>` });
  items.push({ html: `<b>${state.rawLines}</b> 行 · ${fmtBytes(state.rawBytes)}` });
  if (state.meta) {
    items.push({ html: `耗时 <b>${state.meta.ms}ms</b>` });
    items.push({ html: `adb <b>${esc(shortCmd(state.meta.cmd))}</b>` });
  }
  if (state.source === 'paste') items.push({ t: '来自粘贴文本' });
  setStats(items);
}

function shortCmd(cmd) {
  return String(cmd || '').replace(/^.*?adb(\.exe)?\s+/, '');
}

function fmtBytes(n) {
  n = Number(n) || 0;
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(2) + ' MB';
}

/* ------------------------------------------------------------ 设备 */

function pill(kind, text) {
  const el = $('#adbPill');
  el.className = 'pill pill-' + kind;
  $('#adbText').textContent = text;
}

function renderDevices(st) {
  state.devices = st.devices || [];
  const online = state.devices.filter((d) => d.state === 'device');
  const sel = $('#devSel');

  const keep = state.serial && state.devices.some((d) => d.serial === state.serial) ? state.serial : '';
  sel.innerHTML = '';
  if (!state.devices.length) {
    sel.innerHTML = '<option value="">无设备</option>';
    state.serial = '';
  } else {
    for (const d of state.devices) {
      const o = document.createElement('option');
      o.value = d.serial;
      o.textContent = `${d.serial}${d.state === 'device' ? '' : ' [' + d.state + ']'}`;
      sel.appendChild(o);
    }
    state.serial = keep || (online[0] ? online[0].serial : state.devices[0].serial);
    sel.value = state.serial;
  }

  const cur = state.devices.find((d) => d.serial === state.serial);
  const nameEl = $('#devName');
  const subEl = $('#devSub');
  const chips = $('#devChips');
  const meta = $('#devMeta');
  chips.innerHTML = '';
  meta.innerHTML = '';

  if (!st.ok) pill('bad', 'adb 不可用');
  else if (!state.devices.length) pill('warn', 'adb 正常 · 无设备');
  else if (!online.length) pill('warn', `adb 正常 · ${state.devices.length} 个未就绪`);
  else pill('ok', `adb 正常 · ${online.length}/${state.devices.length} 在线`);

  if (!cur) {
    nameEl.textContent = st.ok ? '尚未连接设备' : 'adb 未就绪';
    nameEl.style.color = st.ok ? '' : 'var(--bad)';
    subEl.textContent = st.ok ? '插上设备，或先 adb connect 一台' : (st.error || '');
    $('#foot').textContent = `adb: ${st.adbPath || '未找到'}${st.adbVersion ? ' (' + st.adbVersion + ')' : ''} · 桥接 127.0.0.1:${st.server ? st.server.port : ''}`;
    return;
  }

  const d = cur.detail || {};
  nameEl.textContent = d.model || cur.model || cur.serial;
  nameEl.style.color = cur.state === 'device' ? '' : 'var(--bad)';
  subEl.textContent = [
    cur.serial,
    cur.state === 'device' ? 'online' : cur.state,
    d.release ? `Android ${d.release}${d.sdk ? ' (API ' + d.sdk + ')' : ''}` : '',
    d.abi || cur.device || '',
  ].filter(Boolean).join('  ·  ');

  const chip = (label, val, cls) => {
    if (!val) return;
    const c = document.createElement('span');
    c.className = 'chip ' + (cls || '');
    c.innerHTML = `${esc(label)} <b>${esc(val)}</b>`;
    chips.appendChild(c);
  };
  chip('分辨率', d.size);
  chip('密度', d.density);
  if (d.battery && d.battery.level) {
    chip('电量', d.battery.level, Number(d.battery.level.replace('%', '')) < 20 ? 'warn' : 'ok');
  }
  chip('温度', d.battery && d.battery.temperature);
  chip('供电', d.battery && d.battery.powered, 'ok');
  chip('开机', d.uptime);
  chip('transport', cur.transportId);
  if (d.detailError) chip('详情', '读取失败', 'warn');

  const lines = [];
  if (d.focus) lines.push(esc(d.focus.split('\n')[0].slice(0, 88)));
  lines.push(`更新于 ${new Date(st.checkedAt).toLocaleTimeString('zh-CN', { hour12: false })} · ${st.ms}ms`);
  meta.innerHTML = lines.join('<br>');
  $('#foot').textContent = `adb: ${st.adbPath}${st.adbVersion ? ' (' + st.adbVersion + ')' : ''} · 桥接 127.0.0.1:${st.server ? st.server.port : ''}`;
}

async function refreshStatus(silent) {
  const spin = $('#refreshSpin');
  spin.classList.add('on');
  try {
    if (IS_FILE) await discoverBridge();
    const r = await fetch(apiBase() + '/api/status', { cache: 'no-store' });
    const st = await r.json();
    renderDevices(st);
    $('#bootBtn').hidden = true;
    if (!st.ok) throw new Error(st.error || 'adb 不可用');
    if (!silent) setStats([{ html: `adb / 设备状态已刷新 · <b>${(st.devices || []).length}</b> 台设备` }]);
  } catch (e) {
    pill('bad', '桥接服务未连接');
    $('#devName').textContent = '连不上本地桥接服务';
    $('#devSub').textContent = IS_FILE
      ? '点右上角「启动服务」，或在项目目录跑 node server.js'
      : '先在项目目录运行 node server.js';
    $('#devChips').innerHTML = '';
    $('#devMeta').innerHTML = '已切到离线模式，可用「粘贴文本」手工解析';
    $('#devSel').innerHTML = '<option value="">离线</option>';
    $('#bootBtn').hidden = !IS_FILE;
    if (!silent) setStats([{ t: String(e.message || e), cls: 'bad' }]);
    if (IS_FILE && !state.model) switchTab('paste');
  } finally {
    spin.classList.remove('on');
  }
}

/* ------------------------------------------------------------ 启动桥接 */

// 页面是 file:// 时没法直接拉 node，只能靠自定义协议把本机抬起（dev/boot-launcher.js）。
// 没注册过协议时浏览器会静静失败，所以这里轮询若干次，等 2s 没起色就给手动命令。
let booting = false;

function bootHint() {
  const box = $('#devMeta');
  // 从当前页面 URL 推项目目录，避免写死路径
  let here = '';
  try {
    here = decodeURIComponent(location.href.replace(/[^/]*$/, '')).replace(/^file:\/\//, '').replace(/\/$/, '');
  } catch { /* ignore */ }
  box.innerHTML = '<b>没起来。</b>先双击 <code>install-protocol.bat</code> 注册协议，再点一次「启动服务」。<br>' +
    '或者手动开一个终端：<code>cd /d ' + esc(here.replace(/\//g, '\\')) + '</code> 然后 <code>node server.js</code>';
}

async function bootBridge() {
  if (booting) return;
  booting = true;
  const btn = $('#bootBtn');
  btn.disabled = true;
  const old = btn.textContent;
  btn.textContent = '启动中…';
  $('#devSub').textContent = '正在请求本机启动 node server.js …';

  // 用真链接点击唤起自定义协议：这是在用户手势里发生的导航，浏览器才肯放行。
  // （iframe / location.href 在 file:// 与无头环境下都会被静默拦掉）
  const a = document.createElement('a');
  a.href = 'dumpsys-tree://start/';
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => a.remove(), 2000);

  const t0 = Date.now();
  while (Date.now() - t0 < 12000) {
    await new Promise((r) => setTimeout(r, 600));
    const port = await findBridgePort();
    if (port) {
      bridgePort = port;
      btn.textContent = old;
      btn.disabled = false;
      booting = false;
      await refreshStatus(false);
      return;
    }
  }

  btn.textContent = old;
  btn.disabled = false;
  booting = false;
  pill('bad', '桥接服务未连接');
  $('#devName').textContent = '没能自动启动';
  bootHint();
}

// 只探测、不记全局，bootBridge 里用
async function findBridgePort() {
  for (const port of bridgePorts()) {
    try {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), 800);
      const r = await fetch('http://127.0.0.1:' + port + '/api/status', { cache: 'no-store', signal: ctl.signal });
      clearTimeout(t);
      const j = await r.json();
      if (j && j.server && j.server.host === '127.0.0.1') return port;
    } catch { /* next */ }
  }
  return 0;
}

/* ------------------------------------------------------------ 执行 */

let running = false;

async function runCommand(cmdArg) {
  const cmd = (cmdArg !== undefined ? cmdArg : $('#cmd').value).trim();
  if (!cmd || running) return;
  if (cmdArg !== undefined) $('#cmd').value = cmd;

  running = true;
  const btn = $('#runBtn');
  btn.disabled = true;
  btn.textContent = '执行中…';
  setStats([{ html: `执行 <b>${esc(shortCmd(cmd))}</b> …` }]);

  try {
    const r = await fetch(apiBase() + '/api/exec', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cmd, serial: state.serial }),
    });
    const res = await r.json();

    // 每次执行后都刷新一次 adb / 设备状态
    await refreshStatus(true);

    if (!res.ok && !res.text) {
      $('#raw').textContent = res.error || '执行失败';
      setStats([{ t: '执行失败：' + (res.error || '未知错误'), cls: 'bad' }]);
      switchTab('raw');
      return;
    }

    ingest(res.text || '', res.cmd || cmd, res);
    switchTab('tree');
    if (!res.ok) {
      const extra = document.createElement('span');
      extra.className = 'stat bad';
      extra.textContent = res.error || '命令返回非零';
      $('#statsBar').appendChild(extra);
    }
    pushHistory(cmd);
  } catch (e) {
    setStats([{ t: '请求失败：' + String(e.message || e), cls: 'bad' }]);
  } finally {
    running = false;
    btn.disabled = false;
    btn.innerHTML = '执行<kbd>Ctrl ↵</kbd>';
  }
}

function ingest(text, cmd, meta) {
  state.raw = text;
  state.rawLines = text ? text.split('\n').length : 0;
  state.rawBytes = new Blob([text]).size;
  state.meta = meta ? { ms: meta.ms, cmd } : null;
  state.source = meta ? 'adb' : 'paste';

  const parsed = parseDump(text);
  state.model = parsed.root;
  state.nodes = parsed.nodes;
  state.maxDepth = parsed.maxDepth;

  $('#raw').textContent = text || '(空输出)';
  $('#pathBar').style.display = 'none';
  state.selectedRow = null;

  // 对比视图的快照库（最多 8 份，放 localStorage）
  if (window.DiffLab && typeof window.DiffLab.saveSnapshot === 'function') {
    try { window.DiffLab.saveSnapshot(text, state.meta ? state.meta.cmd : cmd); } catch { /* ignore */ }
  }

  applyFilter($('#search').value.trim());
  if (state.nodes === 0) {
    treeEl.innerHTML = '<div class="empty"><p>这次输出没有缩进层级，切到「原文」看原始内容。</p></div>';
  }
}

/* ------------------------------------------------------------ 视图切换 */

function switchTab(name) {
  for (const t of $$('.tab')) t.classList.toggle('on', t.dataset.tab === name);
  for (const p of $$('.pane')) p.classList.toggle('on', p.id === 'pane-' + name);
}

/* ------------------------------------------------------------ 历史 */

const HKEY = 'dumpsys-tree.history';

function readHistory() {
  try { return JSON.parse(localStorage.getItem(HKEY) || '[]'); } catch { return []; }
}

function pushHistory(cmd) {
  const list = [cmd, ...readHistory().filter((x) => x !== cmd)].slice(0, 40);
  try { localStorage.setItem(HKEY, JSON.stringify(list)); } catch { /* 忽略 */ }
  state.hIdx = -1;
}

function historyNav(dir) {
  const list = readHistory();
  if (!list.length) return;
  state.hIdx = Math.max(-1, Math.min(list.length - 1, state.hIdx + dir));
  $('#cmd').value = state.hIdx < 0 ? '' : list[state.hIdx];
}

/* ------------------------------------------------------------ 快捷命令 */

const QUICK = [
  'dumpsys window windows',
  'dumpsys window containers',
  'dumpsys activity activities',
  'dumpsys activity top',
  'dumpsys -l',
  'dumpsys SurfaceFlinger',
  'dumpsys package',
  'dumpsys meminfo',
  'dumpsys input',
  'dumpsys display',
  'dumpsys battery',
];

// 每条快捷命令的说明：是什么、能看到什么、什么时候用
const GUIDE = {
  'dumpsys window windows': {
    what: '窗口管理器里所有窗口的快照。',
    shows: '每个 Window 的层级、mAttrs（类型/标志/重力）、Requested 与 Frames 尺寸、isVisible / isOnScreen、焦点与输入法状态。',
    use: '界面错位、悬浮窗盖不住、状态栏/导航栏异常、窗口不显示、想确认某个窗口的 frame 到底多大。',
  },
  'dumpsys window containers': {
    what: '窗口容器树：从 Display 一路往下到 WindowToken / Window 的父子结构。',
    shows: '每个容器的 type / mode / override-mode、requested-bounds 与 bounds、以及 #n 的层级编号；Task、Activity、WindowToken、NavigationBar、NotificationShade 各自挂在哪一层一目了然。',
    use: '判断某个窗口归属哪个 Task/Display、分屏或自由窗口的容器嵌套对不对、Activity 被塞进了哪个 Task、容器 bounds 与窗口实际 frame 对不上。比 `window windows` 更结构化，行数也少得多。',
  },
  'dumpsys activity activities': {
    what: 'Activity 栈与任务（Task）的完整状态。',
    shows: '每台设备的 Task 栈、TaskRecord（taskId / bounds / windowingMode）、ActivityRecord（状态、mVisible、mResumed）、前台与可见性判断。',
    use: 'Activity 没起来、起来了不可见、返回栈错乱、分屏/自由窗口 bounds 不对、判断谁在前台。',
  },
  'dumpsys activity top': {
    what: '当前栈顶 Activity 的详细状态。',
    shows: '栈顶 ActivityRecord 的全部字段、它所在 Task 的信息、View 层级摘要（ViewRootImpl）、窗口与配置。',
    use: '只想看“现在屏幕上这个页面”的状态，比 activities 输出小很多，适合快速定位。',
  },
  'dumpsys -l': {
    what: '列出本机所有可用的 dumpsys 服务名。',
    shows: '一百多个 service 名称（window、activity、package、power、SurfaceFlinger…）。',
    use: '不知道该 dump 哪个服务时先看这张表，或者用来确认某服务在当前 ROM 上是否存在。',
  },
  'dumpsys SurfaceFlinger': {
    what: '合成器（SurfaceFlinger）的图层与合成状态。',
    shows: 'Layer 层级树、每个图层的 buffer 尺寸/格式/Z 序、可见区域、合成方式（HWC/GPU）、帧率与 FPS 统计、Display 配置。',
    use: '花屏/黑块/图层叠加顺序错、怀疑掉帧、要看实际合成的图层和 buffer 格式。',
  },
  'dumpsys package': {
    what: '包管理器的全量信息（输出很大）。',
    shows: '已安装包列表、每个包的 versionName/versionCode、userId、权限、组件（Activity/Service/Receiver）、安装来源与签名摘要。',
    use: '确认包是否安装、版本号、uid、权限是否授予、组件是否注册；建议配合过滤框用。',
  },
  'dumpsys meminfo': {
    what: '内存占用概览。',
    shows: '整机内存（Total/Free/Used）、按类别拆分（Java/Native/Code/Stack/Graphics）、各进程 PSS 排行。',
    use: '怀疑内存泄漏、OOM、进程占内存异常；加包名（如 `dumpsys meminfo com.xxx`）看单个应用。',
  },
  'dumpsys input': {
    what: '输入子系统状态。',
    shows: '输入设备列表与能力、InputDispatcher 的焦点窗口与触摸状态、等待队列、ANR 相关的输入超时信息。',
    use: '点击没反应、触摸事件丢了、焦点窗口不对、怀疑输入分发卡住（配合 ANR trace 看）。',
  },
  'dumpsys display': {
    what: 'DisplayManager 的显示设备与配置。',
    shows: '每块屏幕的 id、分辨率、密度（dpi）、刷新率、旋转、支持的 mode 列表、HDR 能力、亮度。',
    use: '分辨率/密度/刷新率不对、旋转异常、多屏（投屏/外接）识别问题。',
  },
  'dumpsys battery': {
    what: '电量与充电状态。',
    shows: 'level、status（充电/放电/满）、健康度、温度、电压、电流、AC/USB/Wireless 供电状态。',
    use: '测试时想改电量（配合 `dumpsys battery set level N`）、排查耗电/发热、确认是否在充电。',
  },
};

function renderQuick() {
  const box = $('#quick');
  box.innerHTML = '';
  for (const q of QUICK) {
    const b = document.createElement('button');
    b.className = 'qchip';
    b.textContent = q;
    b.title = '填入命令，再按执行';
    b.addEventListener('click', () => {
      $('#cmd').value = q;
      $('#cmd').focus();
    });
    box.appendChild(b);
  }
}

function buildGuide() {
  const box = $('#cmdGuide');
  box.innerHTML = '';
  for (const q of QUICK) {
    const g = GUIDE[q];
    if (!g) continue;
    const card = document.createElement('div');
    card.className = 'gcard';

    const t = document.createElement('div');
    t.className = 'ghead';
    const code = document.createElement('code');
    code.textContent = q;
    code.className = 'gcmd';
    code.title = '点击填入命令框';
    code.addEventListener('click', () => {
      $('#cmd').value = q;
      $('#cmd').focus();
    });
    t.appendChild(code);
    const w = document.createElement('span');
    w.className = 'gwhat';
    w.textContent = g.what;
    t.appendChild(w);
    card.appendChild(t);

    const rows = [['看什么', g.shows], ['什么时候用', g.use]];
    for (const [k, v] of rows) {
      const r = document.createElement('div');
      r.className = 'grow';
      const kk = document.createElement('span');
      kk.className = 'gk';
      kk.textContent = k;
      const vv = document.createElement('span');
      vv.className = 'gv';
      vv.textContent = v;
      r.append(kk, vv);
      card.appendChild(r);
    }
    box.appendChild(card);
  }
}

let guideOpen = false;

function setGuide(open) {
  guideOpen = !!open;
  const box = $('#cmdGuide');
  const btn = $('#guideBtn');
  const quick = $('#quick');
  if (guideOpen) {
    if (!box.childElementCount) buildGuide();
    box.hidden = false;
    quick.hidden = true;
  } else {
    box.hidden = true;
    quick.hidden = false;
  }
  btn.textContent = guideOpen ? '收起详细' : '详细';
  btn.classList.toggle('on', guideOpen);
  btn.setAttribute('aria-expanded', String(guideOpen));
  btn.title = guideOpen ? '收起命令说明，回到快捷命令条' : '展开每条快捷命令的说明与用途';
}

function toggleGuide() { setGuide(!guideOpen); }

/* ------------------------------------------------------------ 剪贴板 */

function toPlain(n) {
  return n.children.length
    ? { text: n.text, children: n.children.map(toPlain) }
    : { text: n.text };
}

async function copyJSON() {
  if (!state.model) return;
  const json = JSON.stringify(state.model.children.map(toPlain), null, 2);
  try {
    await navigator.clipboard.writeText(json);
    setStats([{ html: `已复制 <b>${fmtBytes(json.length)}</b> JSON` }]);
  } catch {
    setStats([{ t: '复制失败（浏览器限制了剪贴板）', cls: 'warn' }]);
  }
}

/* ------------------------------------------------------------ 粘贴示例 */

const SAMPLE = `WINDOW MANAGER WINDOWS (dumpsys window windows)
  Window #0 Window{d5c0c5a u0 ScreenDecorOverlayBottom}:
    mDisplayId=0 rootTaskId=1 mSession=Session{bfece6f 859:u0a10099}
    mOwnerUid=10099 showForAllUsers=true package=com.android.systemui appop=NONE
    mAttrs={(0,0)(fillxwrap) gr=BOTTOM CENTER_VERTICAL ty=NAVIGATION_BAR_PANEL fmt=TRANSLUCENT
      fl=NOT_FOCUSABLE NOT_TOUCHABLE NOT_TOUCH_MODAL LAYOUT_IN_SCREEN
      vsysui=LAYOUT_STABLE
    }
    Requested w=1440 h=84 mLayoutSeq=13
    Frames: parent=[0,0][1440,2960] display=[0,0][1440,2960] frame=[0,2876][1440,2960]
    isVisible=false
  Window #1 Window{4daa908 u0 StatusBar}:
    mOwnerUid=10099 package=com.android.systemui
    mAttrs={(0,0)(fillxwrap) gr=TOP CENTER_VERTICAL ty=STATUS_BAR}
    Requested w=1440 h=84
    isVisible=true`;

/* ------------------------------------------------------------ 服务名补全 */

let services = [];
let servicesLoaded = false;

async function loadServices(force) {
  if (servicesLoaded && !force) return services;
  try {
    const r = await fetch(apiBase() + '/api/services', { cache: 'no-store' });
    const d = await r.json();
    services = Array.isArray(d.services) ? d.services : [];
    servicesLoaded = services.length > 0;
  } catch {
    services = [];
  }
  return services;
}

// 输入 “dumpsys xxx” 时给出服务名候选
function updateSuggest() {
  const box = $('#suggest');
  const v = $('#cmd').value;
  const m = v.match(/^\s*dumpsys\s+([\w.]*)$/i);
  if (!m || !services.length) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  const pre = (m[1] || '').toLowerCase();
  const hit = services.filter((s) => s.toLowerCase().startsWith(pre)).slice(0, 10);
  if (!hit.length) {
    box.hidden = true;
    box.innerHTML = '';
    return;
  }
  box.innerHTML = '<span class="hint">服务</span>' +
    hit.map((s) => `<button class="sc${s.toLowerCase() === pre ? ' on' : ''}" data-svc="${esc(s)}">${esc(s)}</button>`).join('');
  box.hidden = false;
  for (const b of Array.from(box.querySelectorAll('.sc'))) {
    b.addEventListener('click', () => {
      $('#cmd').value = 'dumpsys ' + b.dataset.svc + ' ';
      $('#cmd').focus();
      updateSuggest();
    });
  }
}

/* ------------------------------------------------------------ 主题 */

const TKEY = 'dumpsys-tree.theme';

function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  const b = $('#themeBtn');
  if (b) {
    // 按钮显示“将要切到的主题”，避免依赖 emoji 字体
    b.textContent = t === 'dark' ? '浅色' : '深色';
    b.title = t === 'dark' ? '切到浅色 (Ctrl+Shift+L)' : '切到深色 (Ctrl+Shift+L)';
  }
  try { localStorage.setItem(TKEY, t); } catch { /* ignore */ }
}

function initTheme() {
  let t = '';
  try { t = localStorage.getItem(TKEY) || ''; } catch { t = ''; }
  if (!t) t = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  applyTheme(t === 'light' ? 'light' : 'dark');
}

function toggleTheme() {
  applyTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
}

/* ------------------------------------------------------------ 启动 */

function init() {
  initTheme();
  renderQuick();

  $('#runBtn').addEventListener('click', () => runCommand());
  $('#cmd').addEventListener('input', updateSuggest);
  $('#cmd').addEventListener('focus', () => { loadServices(); updateSuggest(); });
  $('#cmd').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { runCommand(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { historyNav(-1); e.preventDefault(); }
    else if (e.key === 'ArrowDown') { historyNav(1); e.preventDefault(); }
  });

  $('#refreshBtn').addEventListener('click', () => refreshStatus(false));
  $('#bootBtn').addEventListener('click', bootBridge);
  $('#guideBtn').addEventListener('click', toggleGuide);
  $('#themeBtn').addEventListener('click', toggleTheme);
  $('#devSel').addEventListener('change', (e) => {
    state.serial = e.target.value;
    refreshStatus(true);
  });

  for (const t of $$('.tab')) t.addEventListener('click', () => switchTab(t.dataset.tab));

  for (const b of $$('[data-expand]')) {
    b.addEventListener('click', () => {
      const v = b.dataset.expand;
      if (v === 'all') expandAll(true);
      else if (v === 'none') expandAll(false);
      else expandTo(Number(v));
    });
  }

  let fT = null;
  $('#search').addEventListener('input', (e) => {
    clearTimeout(fT);
    fT = setTimeout(() => applyFilter(e.target.value.trim()), 200);
  });
  $('#search').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.target.value = ''; applyFilter(''); }
  });

  $('#copyBtn').addEventListener('click', copyJSON);

  $('#diffLastBtn').addEventListener('click', () => {
    switchTab('diff');
    if (window.DiffLab) window.DiffLab.diffWithPrevious();
  });

  $('#parseBtn').addEventListener('click', () => {
    const txt = $('#pasteArea').value;
    if (!txt.trim()) return;
    ingest(txt, '(粘贴文本)', null);
    switchTab('tree');
  });

  $('#sampleBtn').addEventListener('click', () => {
    $('#pasteArea').value = SAMPLE;
    $('#parseBtn').click();
  });

  document.addEventListener('keydown', (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === 'Enter') { runCommand(); e.preventDefault(); }
    else if (mod && e.key.toLowerCase() === 'k') {
      $('#cmd').focus();
      $('#cmd').select();
      e.preventDefault();
    } else if (mod && e.shiftKey && e.key.toLowerCase() === 'l') {
      toggleTheme();
      e.preventDefault();
    }
  });

  window.addEventListener('focus', () => refreshStatus(true));
  refreshStatus(true);
  loadServices();
}

// 给无头验证留的钩子
window.__lab = {
  state,
  bridgePort: () => bridgePort,
  getRaw: () => state.raw,
  runCommand,
  applyFilter,
  ingest,
  parseDump,
  renderLabel,
  applyTheme,
  toggleGuide,
  setGuide,
  refreshStatus: () => refreshStatus(true),
  switchTab,
};

init();
