// 生成 e2e 页面：把断言脚本注入 index.html 副本
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

const harness = `
<script>
var BOOTERR = [];
window.addEventListener('error', function (e) { BOOTERR.push((e.message || '?') + '@' + (e.lineno || 0)); });
window.addEventListener('load', function () {
  var R = [];
  function ok(c, m) { if (!c) R.push('FAIL:' + m); }
  function fin() { document.title = (R.length ? 'E2E_FAIL ' + R.join(' | ') : 'E2E_OK') + (BOOTERR.length ? ' ERR ' + BOOTERR.join(';') : ''); }
  function waitFor(fn, ms, cb) {
    var s = Date.now();
    var iv = setInterval(function () {
      var v = false;
      try { v = !!fn(); } catch (e) { v = false; }
      if (v) { clearInterval(iv); cb(true); }
      else if (Date.now() - s > ms) { clearInterval(iv); cb(false); }
    }, 120);
  }
  var L = window.__lab;

  waitFor(function () { return L && L.state.devices.length > 0; }, 15000, function (got) {
    ok(got, 'status timeout');
    ok(document.getElementById('adbPill').className.indexOf('pill-ok') >= 0, 'pill=' + document.getElementById('adbPill').className);
    ok(document.getElementById('devChips').children.length >= 3, 'chips=' + document.getElementById('devChips').children.length);
    ok(/Android 13/.test(document.getElementById('devSub').textContent), 'devSub=' + document.getElementById('devSub').textContent);

    L.runCommand('dumpsys window windows');

    waitFor(function () { return L.state.nodes > 100; }, 40000, function (got2) {
      ok(got2, 'exec timeout');
      var tree = document.getElementById('tree');
      var roots = tree.children.length;
      var nodes = tree.querySelectorAll('.node').length;
      ok(L.state.nodes > 300, 'parsed=' + L.state.nodes);
      ok(L.state.maxDepth >= 3, 'depth=' + L.state.maxDepth);
      ok(roots >= 1 && nodes >= 20, 'roots=' + roots + ' rendered=' + nodes);
      ok(tree.querySelectorAll('.node.open').length >= 2, 'opened=' + tree.querySelectorAll('.node.open').length);
      ok(document.getElementById('pane-tree').classList.contains('on'), 'pane');
      ok(/\\d+ 节点/.test(document.getElementById('statsBar').textContent), 'stats=' + document.getElementById('statsBar').textContent);
      ok(document.getElementById('raw').textContent.length > 1000, 'raw=' + document.getElementById('raw').textContent.length);
      ok(document.getElementById('adbPill').className.indexOf('pill-ok') >= 0, 'pill after exec');

      L.applyFilter('mOwnerUid');
      var marks = tree.querySelectorAll('mark').length;
      var fnodes = tree.querySelectorAll('.node').length;
      ok(marks >= 3, 'marks=' + marks);
      ok(fnodes >= 3, 'filtered nodes=' + fnodes);
      ok(/命中/.test(document.getElementById('statsBar').textContent), 'filter stats=' + document.getElementById('statsBar').textContent);

      L.applyFilter('');
      ok(tree.querySelectorAll('.node').length >= 20, 'restore nodes=' + tree.querySelectorAll('.node').length);

      var firstTwist = tree.querySelector('.twist');
      if (firstTwist) firstTwist.click();
      var firstRow = tree.querySelector('.row');
      if (firstRow) firstRow.click();
      ok(document.getElementById('pathBar').style.display !== 'none', 'pathbar hidden');
      ok(document.getElementById('pathBar').textContent.indexOf('WINDOW') >= 0, 'path=' + document.getElementById('pathBar').textContent.slice(0, 40));

      document.querySelector('[data-tab="paste"]').click();
      ok(document.getElementById('pane-paste').classList.contains('on'), 'paste pane');
      document.getElementById('sampleBtn').click();
      ok(document.getElementById('pane-tree').classList.contains('on'), 'back to tree');
      ok(L.state.source === 'paste', 'source=' + L.state.source);
      ok(/粘贴/.test(document.getElementById('statsBar').textContent), 'paste stats');

      var h1 = L.renderLabel('mOwnerUid=10099 package=com.android.systemui', '');
      ok(h1.indexOf('class="k"') > 0, 'key color');
      ok(h1.indexOf('class="n"') > 0, 'num color');
      var h2 = L.renderLabel('abc mOwnerUid=1', 'mowneruid');
      ok(h2.indexOf('<mark>') > 0, 'mark');
      ok(h2.indexOf('class="k"><mark>') >= 0, 'mark inside span');

      ok(document.documentElement.scrollWidth <= window.innerWidth + 1,
         'hscroll ' + document.documentElement.scrollWidth + '>' + window.innerWidth);

      L.ingest('', '(empty)', null);
      ok(tree.querySelectorAll('.node').length === 0, 'empty should clear');
      L.ingest('a\\n\\tb\\n\\t\\tc\\n  d\\ne', 'x', { ms: 5 });
      ok(L.state.nodes === 5, 'tabparse=' + L.state.nodes);

      setTimeout(fin, 150);
    });
  });
});
</script>
</body>`;

fs.writeFileSync(path.join(root, 'e2e_page.html'), html.replace('</body>', harness), 'utf8');
console.log('e2e page written');
