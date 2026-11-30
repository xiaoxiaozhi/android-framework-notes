// 验证单文件版（file://）通过 CORS 调用本地 7788 服务
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'dumpsys-tree.html'), 'utf8');

const harness = `
<script>
window.addEventListener('load', function(){
  var R=[]; function ok(c,m){ if(!c) R.push('FAIL:'+m); }
  function fin(){ document.title=(R.length?'E2E_FAIL '+R.join(' | '):'E2E_OK'); }
  var L=window.__lab; var t0=Date.now();
  var iv=setInterval(function(){
    if(!L) return;
    if(L.state.devices.length){ clearInterval(iv);
      ok(document.getElementById('adbPill').className.indexOf('pill-ok')>=0,'pill='+document.getElementById('adbPill').className);
      L.runCommand('dumpsys window windows');
      var iv2=setInterval(function(){
        if(L.state.nodes>0||Date.now()-t0>40000){ clearInterval(iv2);
          ok(L.state.nodes>300,'nodes='+L.state.nodes);
          ok(document.querySelectorAll('#tree .node').length>=20,'rendered='+document.querySelectorAll('#tree .node').length);
          ok(/节点/.test(document.getElementById('statsBar').textContent),'stats='+document.getElementById('statsBar').textContent.slice(0,40));
          fin();
        }
      },200);
    } else if(Date.now()-t0>20000){ clearInterval(iv);
      ok(false,'no devices: '+document.getElementById('devSub').textContent); fin(); }
  },200);
});
</script>
</body>`;

fs.writeFileSync(path.join(root, 'single_cors_test.html'), html.replace('</body>', harness), 'utf8');
console.log('cors test written');
