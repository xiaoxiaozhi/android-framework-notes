// 单文件版（file://）验证：能调本地服务时走真实 adb，调不到时退到离线粘贴模式
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'dumpsys-tree.html'), 'utf8');

const harness = `
<script>
var BOOTERR = [];
window.addEventListener('error', function (e) { BOOTERR.push((e.message || '?') + '@' + (e.lineno || 0)); });
window.addEventListener('load', function () {
  var R = [];
  function ok(c, m) { if (!c) R.push('FAIL:' + m); }
  function fin() { document.title = (R.length ? 'E2E_FAIL ' + R.join(' | ') : 'E2E_OK') + '||' + BOOTERR.join(';'); }
  var L = window.__lab;
  var t0 = Date.now();

  var iv = setInterval(function () {
    if (!L) return;
    var pillCls = document.getElementById('adbPill').className;
    var online = pillCls.indexOf('pill-ok') >= 0;
    var offline = pillCls.indexOf('pill-bad') >= 0;
    if (!online && !offline && Date.now() - t0 < 20000) return;
    clearInterval(iv);

    // 无论在线/离线，粘贴解析都必须能用
    document.getElementById('sampleBtn').click();
    ok(L.state.nodes >= 8, 'sample nodes=' + L.state.nodes);
    ok(document.querySelectorAll('#tree .node').length >= 5, 'rendered=' + document.querySelectorAll('#tree .node').length);
    ok(document.getElementById('pane-tree').classList.contains('on'), 'tree pane');
    ok(/节点/.test(document.getElementById('statsBar').textContent), 'stats');

    L.applyFilter('mOwnerUid');
    ok(document.querySelectorAll('#tree mark').length >= 1, 'marks=' + document.querySelectorAll('#tree mark').length);
    L.applyFilter('');

    L.applyTheme('light');
    ok(document.documentElement.dataset.theme === 'light', 'light');
    L.applyTheme('dark');
    ok(document.documentElement.dataset.theme === 'dark', 'dark');

    var p = L.parseDump('a\\n  b\\n\\t\\tc\\n c\\n');
    ok(p.nodes === 4, 'parse=' + p.nodes);
    ok(document.documentElement.scrollWidth <= window.innerWidth + 1, 'hscroll');

    if (offline) {
      ok(document.getElementById('devSub').textContent.indexOf('server.js') > 0, 'offline hint');
      document.title = (R.length ? 'E2E_FAIL_OFFLINE ' + R.join(' | ') : 'E2E_OK_OFFLINE') + '||' + BOOTERR.join(';');
    } else {
      ok(/Android/.test(document.getElementById('devSub').textContent), 'devSub=' + document.getElementById('devSub').textContent);
      L.runCommand('dumpsys battery');
      var t1 = Date.now();
      var iv2 = setInterval(function () {
        if (L.state.nodes > 0) {
          clearInterval(iv2);
          ok(L.state.nodes >= 5, 'live nodes=' + L.state.nodes);
          ok(document.getElementById('statsBar').textContent.indexOf('adb') >= 0, 'stats adb');
          document.title = (R.length ? 'E2E_FAIL_ONLINE ' + R.join(' | ') : 'E2E_OK_ONLINE') + '||' + BOOTERR.join(';');
        } else if (Date.now() - t1 > 25000) {
          clearInterval(iv2);
          ok(false, 'live exec timeout');
          fin();
        }
      }, 200);
    }
  }, 200);
});
</script>
</body>`;

fs.writeFileSync(path.join(root, 'single_e2e.html'), html.replace('</body>', harness), 'utf8');
console.log('single e2e written');
