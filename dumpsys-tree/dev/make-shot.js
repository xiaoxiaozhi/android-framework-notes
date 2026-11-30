// 生成截图用页面：只跑一条真实命令，保留树展开态
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

const harness = `
<script>
window.addEventListener('load', function () {
  var L = window.__lab;
  var qs = new URLSearchParams(location.search);
  var cmd = qs.get('cmd') || 'dumpsys window windows';
  var theme = qs.get('theme');
  if (theme && L && L.applyTheme) L.applyTheme(theme);
  var t0 = Date.now();
  var iv = setInterval(function () {
    if (L && L.state.devices.length) {
      clearInterval(iv);
      document.getElementById('cmd').value = cmd;
      L.runCommand(cmd);
      var iv2 = setInterval(function () {
        if (L.state.nodes > 0 || Date.now() - t0 > 40000) { clearInterval(iv2); document.title = 'SHOT_READY'; }
      }, 200);
    } else if (Date.now() - t0 > 15000) { clearInterval(iv); document.title = 'SHOT_NOADB'; }
  }, 150);
});
</script>
</body>`;

fs.writeFileSync(path.join(root, 'shot_page.html'), html.replace('</body>', harness), 'utf8');
console.log('shot page written');
