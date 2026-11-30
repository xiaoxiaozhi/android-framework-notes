// 服务名补全的无头验证
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

const harness = `
<script>
window.addEventListener('load', function () {
  var R = [];
  var done = false;
  function ok(c, m) { if (!c) R.push('FAIL:' + m); }
  function fin() {
    if (done) return;
    done = true;
    document.title = R.length ? 'E2E_FAIL ' + R.join(' | ') : 'E2E_OK';
  }
  var inp = document.getElementById('cmd');
  var box = document.getElementById('suggest');
  var phase = 0;

  var iv = setInterval(function () {
    if (done) { clearInterval(iv); return; }
    if (!window.__lab) return;

    if (phase === 0) {
      inp.value = 'dumpsys wi';
      inp.dispatchEvent(new Event('input'));
      phase = 1;
      setTimeout(function () {
        var btns = box.querySelectorAll('.sc');
        ok(!box.hidden, 'suggest hidden');
        ok(btns.length > 0, 'no candidates');
        var names = Array.prototype.map.call(btns, function (b) { return b.dataset.svc; });
        ok(names.indexOf('window') >= 0, 'names=' + names.join(','));
        // 每个候选都必须以输入前缀开头
        ok(names.every(function (n) { return n.indexOf('wi') === 0; }), 'prefix=' + names.join(','));
        phase = 2;
        btns[0].click();
        setTimeout(function () {
          ok(inp.value === 'dumpsys ' + names[0] + ' ', 'fill=' + inp.value);
          inp.value = 'dumpsys zzzzz9';
          inp.dispatchEvent(new Event('input'));
          setTimeout(function () {
            ok(box.hidden, 'should hide for unknown service');
            inp.value = '';
            inp.dispatchEvent(new Event('input'));
            ok(box.hidden, 'should hide for empty query');
            fin();
          }, 250);
        }, 250);
      }, 700);
    }
  }, 200);
});
</script>
</body>`;

fs.writeFileSync(path.join(root, 'suggest_e2e.html'), html.replace('</body>', harness), 'utf8');
console.log('suggest test written');
