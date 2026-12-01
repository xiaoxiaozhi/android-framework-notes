/* ============================================================
   dumpsys-tree 纯函数 diff 引擎（无 DOM 依赖，可单独 node 测）
   - normalize：归一化易变字段（地址/句柄、数字、时间）
   - diff：patience diff（唯一行做锚点 + LIS），对缩进式 dump 效果好
   - pairMods：把紧邻的 -/+ 块按相似度配成「修改」，避免整块红绿
   - scopes：按缩进还原每行所属的祖先路径
   ============================================================ */
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.DiffX = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ---------------------------------------------------------- 归一化 */

  const ADDR_RULES = [
    [/0x[0-9a-fA-F]+/g, '0x#'],
    [/\bu0a\d+\b/g, 'u0a#'],
    [/Session\{[^}]*\}/g, 'Session{#}'],
    [/BinderProxy@[0-9a-f]+/g, 'BinderProxy@#'],
    [/WindowToken\{[0-9a-f]+/g, 'WindowToken{#'],
    [/WallpaperWindowToken\{[0-9a-f]+/g, 'WallpaperWindowToken{#'],
    [/\b[0-9a-f]{7,9}\b/g, '#H'],            // Window{3fda154 ...} 这类句柄
    [/@[0-9a-f]{5,}/g, '@#'],
  ];

  function normalizeLine(s, opts) {
    let t = String(s == null ? '' : s);
    opts = opts || {};
    if (opts.addr !== false) for (const [re, to] of ADDR_RULES) t = t.replace(re, to);
    if (opts.time) {
      t = t.replace(/\b\d{1,2}:\d{2}:\d{2}(\.\d+)?\b/g, 'T')
           .replace(/\b\d+(\.\d+)?\s?(ms|ns|us|µs)\b/g, '#DUR')
           .replace(/\b\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?\b/g, 'TS');
    }
    if (opts.num) t = t.replace(/-?\d+(\.\d+)?/g, '#');
    return t.replace(/\s+$/, '');
  }

  function normalize(lines, opts) {
    const out = new Array(lines.length);
    const drop = opts && opts.ignoreRe;
    for (let i = 0; i < lines.length; i++) {
      out[i] = drop && drop.test(lines[i]) ? '\u0000IGNORED' : normalizeLine(lines[i], opts);
    }
    return out;
  }

  /* -------------------------------------------------------------- diff */

  function diff(a, b) {
    const out = [];
    const state = { calls: 0, budget: 40000 };
    walk(a, 0, a.length, b, 0, b.length, out, 0, state);
    return out;
  }

  function walk(a, a0, a1, b, b0, b1, out, depth, state) {
    state.calls++;

    let p = 0;
    while (a0 + p < a1 && b0 + p < b1 && a[a0 + p] === b[b0 + p]) p++;
    for (let i = 0; i < p; i++) out.push({ t: '=', ai: a0 + i, bi: b0 + i });
    a0 += p; b0 += p;

    let s = 0;
    while (a1 - s > a0 && b1 - s > b0 && a[a1 - 1 - s] === b[b1 - 1 - s]) s++;
    const aEnd = a1 - s, bEnd = b1 - s;
    const suffix = s;

    if (a0 === aEnd) {
      for (let j = b0; j < bEnd; j++) out.push({ t: '+', bi: j });
    } else if (b0 === bEnd) {
      for (let i = a0; i < aEnd; i++) out.push({ t: '-', ai: i });
    } else if (depth >= 64 || state.calls > state.budget) {
      for (let i = a0; i < aEnd; i++) out.push({ t: '-', ai: i });
      for (let j = b0; j < bEnd; j++) out.push({ t: '+', bi: j });
    } else {
      const anchors = uniqueAnchors(a, a0, aEnd, b, b0, bEnd);
      if (!anchors.length) {
        for (let i = a0; i < aEnd; i++) out.push({ t: '-', ai: i });
        for (let j = b0; j < bEnd; j++) out.push({ t: '+', bi: j });
      } else {
        let pa = a0, pb = b0;
        for (let k = 0; k < anchors.length; k++) {
          const ia = anchors[k][0], ib = anchors[k][1];
          if (ia > pa || ib > pb) walk(a, pa, ia, b, pb, ib, out, depth + 1, state);
          out.push({ t: '=', ai: ia, bi: ib });
          pa = ia + 1; pb = ib + 1;
        }
        if (pa < aEnd || pb < bEnd) walk(a, pa, aEnd, b, pb, bEnd, out, depth + 1, state);
      }
    }

    for (let i = 0; i < suffix; i++) out.push({ t: '=', ai: aEnd + i, bi: bEnd + i });
  }

  // 两端都只出现一次的行 → 按出现顺序求 LIS，作为锚点
  function uniqueAnchors(a, a0, a1, b, b0, b1) {
    const cntA = new Map(), cntB = new Map();
    for (let i = a0; i < a1; i++) cntA.set(a[i], (cntA.get(a[i]) || 0) + 1);
    for (let j = b0; j < b1; j++) cntB.set(b[j], (cntB.get(b[j]) || 0) + 1);

    const idxB = new Map();
    for (let j = b0; j < b1; j++) if (cntB.get(b[j]) === 1) idxB.set(b[j], j);

    const pairs = [];
    for (let i = a0; i < a1; i++) {
      const s = a[i];
      if (cntA.get(s) !== 1 || cntB.get(s) !== 1) continue;
      const j = idxB.get(s);
      if (j === undefined) continue;
      pairs.push([i, j]);
    }
    if (!pairs.length) return [];

    // LIS on j（patience sorting）
    const tails = [], tailIdx = [], prev = new Array(pairs.length).fill(-1);
    for (let k = 0; k < pairs.length; k++) {
      const j = pairs[k][1];
      let lo = 0, hi = tails.length;
      while (lo < hi) { const m = (lo + hi) >> 1; if (tails[m] < j) lo = m + 1; else hi = m; }
      if (lo > 0) prev[k] = tailIdx[lo - 1];
      tails[lo] = j; tailIdx[lo] = k;
    }
    const res = [];
    let k = tailIdx[tails.length - 1];
    while (k >= 0) { res.push(pairs[k]); k = prev[k]; }
    return res.reverse();
  }

  /* -------------------------------------------------------- 修改配对 */

  function similarity(x, y) {
    if (x === y) return 1;
    const n = Math.min(x.length, y.length);
    if (n < 4) return 0;
    let p = 0;
    while (p < n && x[p] === y[p]) p++;
    let s = 0;
    while (s < n - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;
    const maxLen = Math.max(x.length, y.length) || 1;
    return (p + s) / maxLen;
  }

  function pairMods(ops, A, B, threshold) {
    const th = threshold == null ? 0.5 : threshold;
    const out = [];
    let i = 0;
    while (i < ops.length) {
      if (ops[i].t === '=') { out.push(ops[i]); i++; continue; }

      let j = i;
      const dels = [], adds = [];
      while (j < ops.length && ops[j].t !== '=') {
        if (ops[j].t === '-') dels.push(ops[j].ai); else adds.push(ops[j].bi);
        j++;
      }

      const paired = new Map();     // ai -> bi
      const usedB = new Set();
      let lastBi = -1;

      if (dels.length && adds.length) {
        const big = dels.length * adds.length > 40000;
        for (let d = 0; d < dels.length; d++) {
          const ai = dels[d];
          let best = -1, bestScore = th;
          if (big) {
            // 块太大就按序号配，避免 O(n*m)
            const bi = adds[d];
            if (bi !== undefined && !usedB.has(bi) && bi > lastBi && similarity(A[ai], B[bi]) >= 0.3) best = bi;
          } else {
            for (const bi of adds) {
              if (usedB.has(bi) || bi <= lastBi) continue;
              const sc = similarity(A[ai], B[bi]);
              if (sc >= bestScore) { bestScore = sc; best = bi; }
            }
          }
          if (best >= 0) { paired.set(ai, best); usedB.add(best); lastBi = best; }
        }
      }

      for (const ai of dels) {
        if (paired.has(ai)) out.push({ t: '~', ai, bi: paired.get(ai) });
        else out.push({ t: '-', ai });
      }
      for (const bi of adds) {
        if (!usedB.has(bi)) out.push({ t: '+', bi });
      }
      i = j;
    }
    return out;
  }

  /* ---------------------------------------------------------- 摘要信息 */

  // 公共前后缀，用于给「修改」行加内联高亮
  function spans(x, y) {
    x = String(x || ''); y = String(y || '');
    const n = Math.min(x.length, y.length);
    let p = 0;
    while (p < n && x[p] === y[p]) p++;
    let s = 0;
    while (s < n - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;
    return { pre: p, xs: x.slice(p, x.length - s), ys: y.slice(p, y.length - s), suf: s };
  }

  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC_MAP[c]);
  }

  function stats(ops) {
    let add = 0, del = 0, mod = 0, same = 0;
    for (const o of ops) {
      if (o.t === '+') add++;
      else if (o.t === '-') del++;
      else if (o.t === '~') mod++;
      else same++;
    }
    return { add, del, mod, same, changed: add + del + mod };
  }

  /* ------------------------------------------------------------ 层级 */

  // 按行首缩进还原祖先链，path 只保留最近 3 级，够定位又不至于太长
  function scopes(lines) {
    const out = new Array(lines.length);
    const stack = [];
    for (let i = 0; i < lines.length; i++) {
      const expanded = String(lines[i] == null ? '' : lines[i]).replace(/\t/g, '    ');
      const text = expanded.trim();
      const indent = expanded.length - expanded.trimStart().length;
      while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
      out[i] = { indent, text, path: stack.slice(-3).map((s) => s.text) };
      if (text) stack.push({ indent, text });
    }
    return out;
  }

  // 「只看差异」时展开上下文：标记要显示的行号集合
  function visibleSet(ops, ctx) {
    const keep = new Set();
    if (ctx < 0) { for (let i = 0; i < ops.length; i++) keep.add(i); return keep; }
    for (let i = 0; i < ops.length; i++) {
      if (ops[i].t === '=') continue;
      for (let k = Math.max(0, i - ctx); k <= Math.min(ops.length - 1, i + ctx); k++) keep.add(k);
    }
    return keep;
  }

  return {
    normalizeLine,
    normalize,
    diff,
    pairMods,
    similarity,
    spans,
    escHtml,
    stats,
    scopes,
    visibleSet,
  };
});
