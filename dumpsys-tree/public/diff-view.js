/* ============================================================
   dumpsys-tree 对比视图
   - 两份同样式 dumpsys 输出 → 行级 patience diff
   - 归一化易变句柄，避免「每次都不一样」的地址噪声
   - 左右分栏同步滚动，「只看差异」折叠相同行
   - 快照：每次执行都存一份（最多 8 份），可从下拉里挑
   ============================================================ */
'use strict';

(function () {
  const D = window.DiffX;
  if (!D) return;

  const SNAP_KEY = 'dumpsys-tree.snapshots';
  const MAX_SNAP = 8;
  const SNAP_BUDGET = 3.5 * 1024 * 1024;   // localStorage 大约 5MB，留点余量

  const S = {
    A: '',
    B: '',
    ops: null,
    snaps: [],
    running: false,
    limit: 4000,
  };

  const ROW_LIMIT = 4000;     // 一次最多铺这么多行，再多给「继续显示」按钮

  const el = {};
  function wire() {
    el.tab = document.querySelector('[data-tab="diff"]');
    el.pane = document.getElementById('pane-diff');
    el.empty = document.getElementById('diffEmpty');
    el.stage = document.getElementById('diffStage');
    el.stats = document.getElementById('diffStats');
    el.cols = document.getElementById('diffCols');
    el.textA = document.getElementById('dTextA');
    el.textB = document.getElementById('dTextB');
    el.hintA = document.getElementById('dHintA');
    el.hintB = document.getElementById('dHintB');
    el.msg = document.getElementById('diffMsg');
    el.snapA = document.getElementById('dSnapA');
    el.snapB = document.getElementById('dSnapB');
    el.optAddr = document.getElementById('optAddr');
    el.optTime = document.getElementById('optTime');
    el.optNum = document.getElementById('optNum');
    el.optFold = document.getElementById('optFold');
    el.optCtx = document.getElementById('optCtx');
  }

  /* ---------------------------------------------------------- 快照库 */

  function readSnaps() {
    try {
      const arr = JSON.parse(localStorage.getItem(SNAP_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch { return []; }
  }

  function snapLabel(s) {
    const d = new Date(s.at);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    return `${hh}:${mm}:${ss} · ${s.cmd || '(粘贴)'} · ${s.lines} 行`;
  }

  function renderSnaps() {
    for (const sel of [el.snapA, el.snapB]) {
      if (!sel) continue;
      const keep = sel.value;
      sel.innerHTML = '<option value="">快照…</option>';
      for (const s of S.snaps) {
        const o = document.createElement('option');
        o.value = s.id;
        o.textContent = snapLabel(s);
        sel.appendChild(o);
      }
      if (keep) sel.value = keep;
    }
  }

  // 每次执行/粘贴都留一份，方便回头对比；太大或纯文本不做持久化
  function saveSnapshot(text, cmd) {
    if (!text || text.length > 4 * 1024 * 1024) return null;
    S.lastCmd = cmd || '';
    S.lastText = text;
    const s = {
      id: String(Date.now()) + Math.random().toString(36).slice(2, 7),
      at: Date.now(),
      cmd: cmd || '',
      lines: text.split('\n').length,
      text,
    };
    S.snaps.unshift(s);
    S.snaps = S.snaps.slice(0, MAX_SNAP);

    // 超预算就从最旧的开始丢，保证写进去的是一份完整的
    const store = S.snaps.slice();
    let json = '';
    while (store.length) {
      json = JSON.stringify(store);
      if (json.length <= SNAP_BUDGET) break;
      store.pop();
    }
    try { localStorage.setItem(SNAP_KEY, json || '[]'); } catch { /* 配额满了就只留内存 */ }
    renderSnaps();
    return s;
  }

  // 「对比上次」：同一命令的上一次输出当基线，这次当当前
  function diffWithPrevious() {
    const cmd = S.lastCmd || '';
    const cur = S.lastText || (window.__lab && window.__lab.getRaw ? window.__lab.getRaw() : '');
    if (!cur) { el.msg.textContent = '还没有执行结果'; return false; }

    // 跳过刚存进来的这一份（内容与当前相同）
    let prev = null;
    let skippedSelf = false;
    for (const s of S.snaps) {
      if (s.cmd !== cmd) continue;
      if (!skippedSelf && s.text === cur) { skippedSelf = true; continue; }
      prev = s;
      break;
    }
    if (!prev) {
      // 没有同命令的历史：退化成「当前 vs 空」，并给出提示
      el.textA.value = '';
      el.hintA.textContent = '无历史';
      el.msg.textContent = cmd ? `没有更早的「${cmd}」结果，先再执行一次再对比` : '没有可对比的历史结果';
    } else {
      el.textA.value = prev.text;
      el.hintA.textContent = snapLabel(prev);
      el.msg.textContent = '';
    }
    el.textB.value = cur;
    el.hintB.textContent = '当前结果';
    compute();
    return !!prev;
  }

  function loadSnaps() {
    S.snaps = readSnaps();
    renderSnaps();
  }

  /* ------------------------------------------------------------ 渲染 */

  function splitLines(t) {
    const lines = String(t || '').replace(/\r\n?/g, '\n').split('\n');
    // 末尾换行会产生一个空行，去掉它，避免左右行数永远差 1
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    return lines;
  }

  function cfg() {
    return {
      addr: el.optAddr.checked,
      time: el.optTime.checked,
      num: el.optNum.checked,
    };
  }

  function pad(n, w) {
    const s = String(n);
    return s.length >= w ? s : ' '.repeat(w - s.length) + s;
  }

  function renderDiff(res) {
    const { ops, A, B, scopesA, scopesB, folded, ctx } = res;
    const st = D.stats(ops);

    el.stats.innerHTML = [
      `<span class="s-add">新增 <b>${st.add}</b></span>`,
      `<span class="s-del">删除 <b>${st.del}</b></span>`,
      `<span class="s-mod">修改 <b>${st.mod}</b></span>`,
      `<span>相同 <b>${st.same}</b></span>`,
      `<span>A <b>${A.length}</b> 行 · B <b>${B.length}</b> 行</span>`,
      folded ? `<span>已折叠相同行（上下文 ${ctx} 行）</span>` : '<span>显示全部行</span>',
    ].join('');

    const L = document.createElement('div');
    L.className = 'dcol';
    const R = document.createElement('div');
    R.className = 'dcol';

    L.innerHTML = '<div class="dcolHead"><span>A · 基线</span><span class="dhint" id="dcA"></span></div>';
    R.innerHTML = '<div class="dcolHead"><span>B · 当前</span><span class="dhint" id="dcB"></span></div>';

    const lb = document.createElement('div');
    lb.className = 'dcolBody';
    const rb = document.createElement('div');
    rb.className = 'dcolBody';
    L.appendChild(lb);
    R.appendChild(rb);

    const w = Math.max(String(A.length).length, String(B.length).length, 3);
    const fragL = document.createDocumentFragment();
    const fragR = document.createDocumentFragment();

    // 路径只在「和上一行不同」时才显示，否则每行都顶着一串相同的祖先，纯噪声
    const lastPath = { L: null, R: null };
    let side = 'L';

    const makeLine = (cls, no, html, scopes, idx) => {
      const d = document.createElement('div');
      d.className = 'dline ' + cls;
      const n = document.createElement('span');
      n.className = 'dno';
      n.textContent = no == null ? '' : pad(no, w);
      const t = document.createElement('span');
      t.className = 'dtxt';
      const path = scopes && scopes.path ? scopes.path : null;
      const key = path ? path.join('\u0000') : '';
      // 变化行总带路径（关键定位信息），相同行只在路径变化时打一次，避免满屏重复
      const alwaysShow = cls === 'add' || cls === 'del' || cls === 'mod';
      if (path && path.length && cls !== 'blank' && (alwaysShow || lastPath[side] !== key)) {
        const sc = document.createElement('span');
        sc.className = 'dscope';
        sc.textContent = '› ' + path.map((p) => p.slice(0, 52)).join(' › ');
        t.appendChild(sc);
      }
      if (cls !== 'blank') lastPath[side] = key;
      const body = document.createElement('span');
      body.innerHTML = html;
      t.appendChild(body);
      d.append(n, t);
      if (idx != null) d.dataset.line = String(idx);
      return d;
    };

    const mkL = (cls, no, html, scopes, idx) => { side = 'L'; return makeLine(cls, no, html, scopes, idx); };
    const mkR = (cls, no, html, scopes, idx) => { side = 'R'; return makeLine(cls, no, html, scopes, idx); };

    let i = 0;
    const visible = D.visibleSet(ops, folded ? ctx : -1);
    let emitted = 0;
    let cutAt = -1;

    while (i < ops.length) {
      if (emitted >= S.limit) { cutAt = i; break; }
      const o = ops[i];

      // 不在可见范围：右侧补一条「折叠」提示，左右等高
      if (!visible.has(i)) {
        let j = i;
        while (j < ops.length && !visible.has(j)) j++;
        const cnt = j - i;
        const gapHtml = `<span class="dimtxt">⋯ 相同 ${cnt} 行</span>`;
        fragL.appendChild(mkL('blank', null, gapHtml));
        fragR.appendChild(mkR('blank', null, gapHtml));
        emitted++;
        i = j;
        continue;
      }

      if (o.t === '=') {
        const text = A[o.ai];
        fragL.appendChild(mkL('', o.ai + 1, D.escHtml(text), scopesA[o.ai], o.ai));
        fragR.appendChild(mkR('', o.bi + 1, D.escHtml(B[o.bi]), scopesB[o.bi], o.bi));
        emitted++;
      } else if (o.t === '-') {
        fragL.appendChild(mkL('del', o.ai + 1, D.escHtml(A[o.ai]), scopesA[o.ai], o.ai));
        fragR.appendChild(mkR('blank', null, ''));
        emitted++;
      } else if (o.t === '+') {
        fragL.appendChild(mkL('blank', null, ''));
        fragR.appendChild(mkR('add', o.bi + 1, D.escHtml(B[o.bi]), scopesB[o.bi], o.bi));
        emitted++;
      } else if (o.t === '~') {
        // 归一化后相同的部分不高亮，只标真正不同的片段
        const spN = D.spans(D.normalizeLine(A[o.ai], cfg()), D.normalizeLine(B[o.bi], cfg()));
        const pre = spN.pre, suf = spN.suf;
        const x = A[o.ai].slice(pre, A[o.ai].length - suf);
        const y = B[o.bi].slice(pre, B[o.bi].length - suf);
        const headA = A[o.ai].slice(0, pre);
        const tailA = suf ? A[o.ai].slice(A[o.ai].length - suf) : '';
        const headB = B[o.bi].slice(0, pre);
        const tailB = suf ? B[o.bi].slice(B[o.bi].length - suf) : '';
        fragL.appendChild(mkL('mod',
          o.ai + 1,
          D.escHtml(headA) + (x ? `<del>${D.escHtml(x)}</del>` : '') + D.escHtml(tailA),
          scopesA[o.ai], o.ai));
        fragR.appendChild(mkR('mod',
          o.bi + 1,
          D.escHtml(headB) + (y ? `<ins>${D.escHtml(y)}</ins>` : '') + D.escHtml(tailB),
          scopesB[o.bi], o.bi));
        emitted++;
      }
      i++;
    }

    if (cutAt >= 0) {
      let rest = 0;
      for (let k = cutAt; k < ops.length; k++) if (visible.has(k)) rest++;
      const mkBtn = () => {
        const b = document.createElement('button');
        b.className = 'btn ghost more';
        b.textContent = `继续显示剩余 ${rest} 行`;
        b.addEventListener('click', () => { S.limit += ROW_LIMIT; compute(); });
        return b;
      };
      fragL.appendChild(mkBtn());
      fragR.appendChild(mkBtn());
    }

    const blankA = !A.join('').trim();
    const blankB = !B.join('').trim();
    if (blankA || blankB) {
      el.stats.innerHTML += '<span class="stat warn">有一侧是空的，另一侧全部按新增/删除算</span>';
    }

    // 完全一致时给个明确结论，免得只看到两行「相同 N 行」
    if (!blankA && !blankB && st.changed === 0) {
      el.stats.innerHTML += '<span class="stat ok">两份输出完全一致（按当前忽略选项）</span>';
    }

    lb.appendChild(fragL);
    rb.appendChild(fragR);

    el.cols.innerHTML = '';
    el.cols.append(L, R);

    const dcA = L.querySelector('#dcA');
    const dcB = R.querySelector('#dcB');
    if (dcA) dcA.textContent = `${A.length} 行`;
    if (dcB) dcB.textContent = `${B.length} 行`;

    syncScroll(lb, rb);
    el.empty.hidden = true;
    el.stage.hidden = false;
  }

  // 左右同步滚动
  function syncScroll(a, b) {
    let lock = false;
    const bind = (src, dst) => {
      src.addEventListener('scroll', () => {
        if (lock) return;
        lock = true;
        const ratio = src.scrollHeight > src.clientHeight
          ? src.scrollTop / (src.scrollHeight - src.clientHeight)
          : 0;
        dst.scrollTop = ratio * Math.max(0, dst.scrollHeight - dst.clientHeight);
        requestAnimationFrame(() => { lock = false; });
      });
    };
    bind(a, b);
    bind(b, a);
  }

  /* ------------------------------------------------------------ 计算 */

  function compute() {
    S.limit = ROW_LIMIT;
    const A = splitLines(el.textA.value);
    const B = splitLines(el.textB.value);
    if (!el.textA.value.trim() && !el.textB.value.trim()) {
      el.empty.hidden = false;
      el.stage.hidden = true;
      el.msg.textContent = '两侧都空，先填内容';
      return;
    }
    if (A.length === 1 && !A[0]) { el.msg.textContent = '左侧为空'; }
    if (B.length === 1 && !B[0]) { el.msg.textContent = '右侧为空'; }

    const c = cfg();
    const na = D.normalize(A, c);
    const nb = D.normalize(B, c);

    const ops = D.pairMods(D.diff(na, nb), A, B, 0.5);
    const folded = el.optFold.checked;
    const ctx = Number(el.optCtx.value) || 0;

    el.msg.textContent = '';
    renderDiff({
      ops, A, B,
      scopesA: D.scopes(A),
      scopesB: D.scopes(B),
      folded, ctx,
    });

    // 差异行之间跳转（键盘 n / p）
    el.pane._jumpDiff = (dir) => jumpDiff(dir);
  }

  let jumpIdx = -1;
  function jumpDiff(dir) {
    const rows = el.cols.querySelectorAll('.dline.del, .dline.add, .dline.mod');
    if (!rows.length) return;
    jumpIdx = Math.max(0, Math.min(rows.length - 1, jumpIdx + dir));
    const r = rows[jumpIdx];
    r.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  /* ------------------------------------------------------------ 动作 */

  function useCurrentAsA(msg) {
    const text = window.__lab && window.__lab.getRaw ? window.__lab.getRaw() : '';
    if (!text) { el.msg.textContent = '层级树里还没有结果，先执行一条命令'; return; }
    el.textA.value = text;
    el.hintA.textContent = '来自当前结果';
    if (msg !== false) el.msg.textContent = '已把当前结果放到 A';
    compute();
  }

  function setAsBaseline() {
    useCurrentAsA(false);
    el.msg.textContent = '当前结果已设为基线，再执行一次命令后点「对比上次」或「A ⇄ B」';
  }

  function snapshotInto(side, id) {
    const s = S.snaps.find((x) => x.id === id);
    if (!s) return;
    if (side === 'A') {
      el.textA.value = s.text;
      el.hintA.textContent = snapLabel(s);
    } else {
      el.textB.value = s.text;
      el.hintB.textContent = snapLabel(s);
    }
    compute();
  }

  function fillSample() {
    el.textA.value = SAMPLE_A.join('\n');
    el.textB.value = SAMPLE_B.join('\n');
    el.hintA.textContent = '示例';
    el.hintB.textContent = '示例';
    compute();
  }

  const SAMPLE_A = [
    'ROOT type=undefined mode=fullscreen override-mode=undefined requested-bounds=[0,0][0,0] bounds=[0,0][1440,2960]',
    '  #0 Display 0 name="内置屏幕" type=undefined mode=fullscreen override-mode=fullscreen requested-bounds=[0,0][1440,2960] bounds=[0,0][1440,2960]',
    '   #2 Leaf:36:36 type=undefined mode=fullscreen override-mode=undefined requested-bounds=[0,0][0,0] bounds=[0,0][1440,2960]',
    '    #1 WindowToken{7ef270e type=2024 android.os.BinderProxy@3c9e909} type=undefined mode=fullscreen',
    '     #0 18e152f ScreenDecorOverlayBottom type=undefined mode=fullscreen bounds=[0,0][1440,2960]',
    '   #1 HideDisplayCutout:32:35 type=undefined mode=fullscreen bounds=[0,0][1440,2960]',
    '   #0 WindowedMagnification:0:31 type=undefined mode=fullscreen bounds=[0,0][1440,2960]',
    '    #5 Leaf:24:25 type=undefined mode=fullscreen bounds=[0,0][1440,2960]',
    '     #0 WindowToken{2f85abe type=2019 android.os.BinderProxy@daf1a40} type=undefined mode=fullscreen',
    '      #0 c58b71f NavigationBar0 type=undefined mode=fullscreen bounds=[0,0][1440,2960]',
    '    #4 HideDisplayCutout:18:23 type=undefined mode=fullscreen bounds=[0,0][1440,2960]',
    '       #0 WindowToken{7e13656 type=2040 android.os.BinderProxy@300b618} type=undefined mode=fullscreen',
    '        #0 5f686d7 NotificationShade type=undefined mode=fullscreen bounds=[0,0][1440,2960]',
    '',
    'Window{18e152f u0 ScreenDecorOverlayBottom}',
    'Window{c58b71f u0 NavigationBar0}',
    'Window{5f686d7 u0 NotificationShade}',
    'Window{3fda154 u0 com.example.framworkcontent/com.example.framworkcontent.WindowDemoActivity}',
  ];

  const SAMPLE_B = [
    'ROOT type=undefined mode=fullscreen override-mode=undefined requested-bounds=[0,0][0,0] bounds=[0,0][1440,2960]',
    '  #0 Display 0 name="内置屏幕" type=undefined mode=fullscreen override-mode=fullscreen requested-bounds=[0,0][1440,2960] bounds=[0,0][1440,2960]',
    '   #2 Leaf:36:36 type=undefined mode=fullscreen override-mode=undefined requested-bounds=[0,0][0,0] bounds=[0,0][1440,2960]',
    '    #1 WindowToken{7ef270e type=2024 android.os.BinderProxy@3c9e909} type=undefined mode=fullscreen',
    '     #0 18e152f ScreenDecorOverlayBottom type=undefined mode=fullscreen bounds=[0,0][1440,2960]',
    '   #1 HideDisplayCutout:32:35 type=undefined mode=fullscreen bounds=[0,0][1440,2960]',
    '   #0 WindowedMagnification:0:31 type=undefined mode=fullscreen bounds=[0,0][1440,2960]',
    '    #5 Leaf:24:25 type=undefined mode=fullscreen bounds=[0,0][1440,2960]',
    '     #0 WindowToken{2f85abe type=2019 android.os.BinderProxy@daf1a40} type=undefined mode=fullscreen',
    '      #0 c58b71f NavigationBar0 type=undefined mode=fullscreen bounds=[0,0][1440,2960]',
    '    #4 HideDisplayCutout:18:23 type=undefined mode=fullscreen bounds=[0,0][1440,2960]',
    '       #0 WindowToken{7e13656 type=2040 android.os.BinderProxy@300b618} type=undefined mode=display',
    '        #0 5f686d7 NotificationShade type=undefined mode=fullscreen bounds=[0,0][1440,2960]',
    '    #3 Task=12 type=undefined mode=multi-window override-mode=multi-window requested-bounds=[0,0][720,2960] bounds=[0,0][720,2960]',
    '     #0 Leaf:2:2 type=undefined mode=multi-window bounds=[0,0][720,2960]',
    '',
    'Window{18e152f u0 ScreenDecorOverlayBottom}',
    'Window{c58b71f u0 NavigationBar0}',
    'Window{5f686d7 u0 NotificationShade}',
    'Window{9aa11bc u0 com.example.framworkcontent/com.example.framworkcontent.WindowDemoActivity}',
    'Window{a733c15 u0 com.android.systemui.wallpapers.ImageWallpaper}',
  ];

  /* ------------------------------------------------------------ 初始化 */

  function initDiff() {
    wire();
    if (!el.pane) return;

    loadSnaps();

    el.textA.addEventListener('input', () => { el.hintA.textContent = '手输'; });
    el.textB.addEventListener('input', () => { el.hintB.textContent = '手输'; });

    document.getElementById('diffRun').addEventListener('click', compute);
    document.getElementById('diffWithPrev').addEventListener('click', diffWithPrevious);
    document.getElementById('diffUseCurrent').addEventListener('click', () => useCurrentAsA(true));
    document.getElementById('diffFillSample').addEventListener('click', fillSample);
    document.getElementById('diffSwapAB').addEventListener('click', swap);
    document.getElementById('diffSnapBaseline').addEventListener('click', setAsBaseline);
    document.getElementById('diffCopy').addEventListener('click', copySummary);
    document.getElementById('dClearA').addEventListener('click', () => {
      el.textA.value = ''; el.hintA.textContent = '未设置'; compute();
    });
    document.getElementById('dClearB').addEventListener('click', () => {
      el.textB.value = ''; el.hintB.textContent = '未设置'; compute();
    });
    el.snapA.addEventListener('change', (e) => snapshotInto('A', e.target.value));
    el.snapB.addEventListener('change', (e) => snapshotInto('B', e.target.value));

    for (const c of [el.optAddr, el.optTime, el.optNum, el.optFold]) {
      c.addEventListener('change', () => { if (el.stage && !el.stage.hidden) compute(); });
    }
    el.optCtx.addEventListener('change', () => { if (el.stage && !el.stage.hidden) compute(); });

    // 差异面板里 n / p 跳转
    el.pane.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'TEXTAREA') return;
      if (e.key === 'n') { jumpDiff(1); e.preventDefault(); }
      else if (e.key === 'p') { jumpDiff(-1); e.preventDefault(); }
    });

    // 首次进入时如果已有结果，自动放左边
    if (!el.textA.value) {
      const raw = window.__lab && window.__lab.getRaw ? window.__lab.getRaw() : '';
      if (raw) {
        el.textA.value = raw;
        el.hintA.textContent = '来自当前结果';
      }
    }
  }

  function swap() {
    const a = el.textA.value, b = el.textB.value;
    el.textA.value = b; el.textB.value = a;
    const ha = el.hintA.textContent, hb = el.hintB.textContent;
    el.hintA.textContent = hb; el.hintB.textContent = ha;
    if (el.stage && !el.stage.hidden) compute();
  }

  function summaryText() {
    if (!el.stage || el.stage.hidden) return '';
    const A = splitLines(el.textA.value), B = splitLines(el.textB.value);
    const c = cfg();
    const ops = D.pairMods(D.diff(D.normalize(A, c), D.normalize(B, c)), A, B, 0.5);
    const st = D.stats(ops);
    const scA = D.scopes(A), scB = D.scopes(B);
    const out = [`# dumpsys diff · +${st.add} -${st.del} ~${st.mod}  (A ${A.length} 行 / B ${B.length} 行)`, ''];
    for (const o of ops) {
      if (o.t === '=') continue;
      const path = (nodes, i) => (nodes[i] && nodes[i].path.length ? nodes[i].path.join(' › ') + ' › ' : '');
      if (o.t === '~') {
        out.push(`~ ${path(scA, o.ai)}`);
        out.push(`  - ${A[o.ai]}`);
        out.push(`  + ${B[o.bi]}`);
      } else if (o.t === '-') {
        out.push(`- ${path(scA, o.ai)}${A[o.ai]}`);
      } else {
        out.push(`+ ${path(scB, o.bi)}${B[o.bi]}`);
      }
    }
    return out.join('\n');
  }

  async function copySummary() {
    const text = summaryText();
    if (!text) { el.msg.textContent = '先对比一次'; return; }
    try {
      await navigator.clipboard.writeText(text);
      el.msg.textContent = `已复制 ${text.split('\n').filter((l) => /^[-+~]/.test(l)).length} 处差异`;
    } catch {
      el.msg.textContent = '复制失败（浏览器限制剪贴板）';
    }
  }

  window.DiffLab = {
    init: initDiff,
    compute,
    saveSnapshot,
    diffWithPrevious,
    useCurrentAsA,
    swap,
    fillSample,
    summaryText,
    get state() { return S; },
    setText(a, b) { el.textA.value = a; el.textB.value = b; compute(); },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initDiff);
  } else {
    initDiff();
  }
})();
