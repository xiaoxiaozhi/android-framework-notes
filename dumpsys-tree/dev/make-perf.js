// 生成性能测试页：跑指定命令并记录解析/渲染耗时
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

const harness = `
<script>
window.addEventListener('load', function () {
  var L = window.__lab;
  var cmd = new URLSearchParams(location.search).get('cmd') || 'dumpsys SurfaceFlinger';
  var t0 = Date.now();
  var iv = setInterval(function () {
    if (L && L.state.devices.length) {
      clearInterval(iv);
      var t1 = performance.now();
      fetch('/api/exec', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cmd: cmd, serial: L.state.serial }) })
        .then(function (r) { return r.json(); })
        .then(function (res) {
          var tNet = performance.now() - t1;
          var t2 = performance.now();
          L.ingest(res.text || '', res.cmd, res);
          var tIngest = performance.now() - t2;
          var t3 = performance.now();
          L.applyFilter('mOwnerUid');
          var tFilter = performance.now() - t3;
          var t4 = performance.now();
          L.applyFilter('');
          var tRe = performance.now() - t4;
          document.title = 'PERF net=' + Math.round(tNet) + ' ingest=' + Math.round(tIngest)
            + ' nodes=' + L.state.nodes + ' depth=' + L.state.maxDepth
            + ' filter=' + Math.round(tFilter) + ' restore=' + Math.round(tRe)
            + ' domNodes=' + document.querySelectorAll('#tree .node').length
            + ' bytes=' + res.bytes;
        }).catch(function (e) { document.title = 'PERF_FAIL ' + e.message; });
    } else if (Date.now() - t0 > 15000) { clearInterval(iv); document.title = 'PERF_NOADB'; }
  }, 150);
});
</script>
</body>`;

fs.writeFileSync(path.join(root, 'perf_page.html'), html.replace('</body>', harness), 'utf8');
console.log('perf page written');
