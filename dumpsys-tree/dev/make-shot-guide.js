const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const harness = `
<script>
window.addEventListener('load', function () {
  var qs = new URLSearchParams(location.search);
  var theme = qs.get('theme');
  var cmd = qs.get('cmd');
  var iv = setInterval(function () {
    var L = window.__lab;
    if (!L || !L.setGuide) return;
    clearInterval(iv);
    if (theme) L.applyTheme(theme);
    if (qs.get('guide') === '1') L.setGuide(true);
    if (!cmd) { document.title = 'SHOT_READY'; return; }
    document.getElementById('cmd').value = cmd;
    var t0 = Date.now();
    (function loop() {
      if (L.state.nodes > 0 || Date.now() - t0 > 30000) { document.title = 'SHOT_READY'; return; }
      setTimeout(loop, 150);
    })();
  }, 120);
});
</script>
</body>`;
fs.writeFileSync(path.join(root, 'shot_guide.html'), html.replace('</body>', harness), 'utf8');
console.log('shot guide page written');
