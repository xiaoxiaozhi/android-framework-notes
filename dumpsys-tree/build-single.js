#!/usr/bin/env node
/**
 * 打包成单文件 HTML：把 style.css / app.js 内联进 index.html
 * 产物 public/../dumpsys-tree.html（双击即可打开，但调 adb 仍需跑 server.js）
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const root = __dirname;
const pub = path.join(root, 'public');
const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');
const css = fs.readFileSync(path.join(pub, 'style.css'), 'utf8');
const js = fs.readFileSync(path.join(pub, 'app.js'), 'utf8');
const diff = fs.readFileSync(path.join(pub, 'diff.js'), 'utf8');
const diffView = fs.readFileSync(path.join(pub, 'diff-view.js'), 'utf8');

let out = html
  .replace('<link rel="stylesheet" href="/static/style.css">', () => `<style>\n${css}\n</style>`)
  .replace('<script src="/static/diff.js"></script>\n<script src="/static/diff-view.js"></script>\n<script src="/static/app.js"></script>',
    () => `<script>\n${diff}\n</script>\n<script>\n${diffView}\n</script>\n<script>\n${js}\n</script>`);

out = out.replace('<title>dumpsys tree</title>',
  () => '<title>dumpsys tree</title>\n<!-- 单文件版：直接双击也能用「粘贴文本」，执行 adb 需先在项目目录运行 node server.js -->');

const dest = path.join(root, 'dumpsys-tree.html');
fs.writeFileSync(dest, out, 'utf8');
console.log(`单文件 → ${dest} (${(Buffer.byteLength(out) / 1024).toFixed(1)} KB)`);
