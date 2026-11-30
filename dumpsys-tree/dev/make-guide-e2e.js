// 「详细」按钮的开关验证：命令说明面板默认收起，点开有内容，再点收起且恢复原快捷条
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
  var iv = setInterval(function () {
    if (done) return;
    var L = window.__lab;
    if (!L || !L.setGuide) return;
    clearInterval(iv);

    var btn = document.getElementById('guideBtn');
    var box = document.getElementById('cmdGuide');
    var quick = document.getElementById('quick');

    // 初始：收起，快捷条可见
    ok(box.hidden === true, 'initial guide hidden');
    ok(quick.hidden === false, 'initial quick visible');
    ok(btn.textContent === '详细', 'initial label=' + btn.textContent);
    ok(btn.getAttribute('aria-expanded') === 'false', 'initial aria');
    ok(quick.querySelectorAll('.qchip').length === 10, 'chips=' + quick.querySelectorAll('.qchip').length);

    // 点开
    btn.click();
    ok(box.hidden === false, 'opened guide hidden=false');
    ok(quick.hidden === true, 'opened quick hidden');
    ok(btn.textContent === '收起详细', 'opened label=' + btn.textContent);
    ok(btn.getAttribute('aria-expanded') === 'true', 'opened aria');
    ok(btn.classList.contains('on'), 'opened class');

    var cards = box.querySelectorAll('.gcard');
    ok(cards.length === 10, 'cards=' + cards.length);
    var txt = box.textContent;
    ok(txt.indexOf('窗口管理器') >= 0, 'guide text missing');
    // 每张卡都要有 命令 / 看什么 / 什么时候用
    var full = Array.prototype.every.call(cards, function (c) {
      return c.querySelector('.gcmd') && c.querySelectorAll('.grow').length === 2;
    });
    ok(full, 'card shape');

    // 点卡片里的命令 → 填进命令框
    cards[1].querySelector('.gcmd').click();
    ok(document.getElementById('cmd').value === 'dumpsys activity activities',
       'fill=' + document.getElementById('cmd').value);

    // 再点收起 → 恢复原样
    btn.click();
    ok(box.hidden === true, 'closed guide hidden');
    ok(quick.hidden === false, 'closed quick visible');
    ok(btn.textContent === '详细', 'closed label=' + btn.textContent);
    ok(btn.getAttribute('aria-expanded') === 'false', 'closed aria');
    ok(!btn.classList.contains('on'), 'closed class');

    // 再开一次：不应重复插入卡片
    btn.click();
    ok(box.querySelectorAll('.gcard').length === 10, 'reopen cards=' + box.querySelectorAll('.gcard').length);

    // 无横向溢出
    ok(document.documentElement.scrollWidth <= window.innerWidth + 1,
       'hscroll ' + document.documentElement.scrollWidth + '>' + window.innerWidth);

    fin();
  }, 120);
});
</script>
</body>`;

fs.writeFileSync(path.join(root, 'guide_e2e.html'), html.replace('</body>', harness), 'utf8');
console.log('guide test written');
