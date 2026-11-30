# dumpsys tree

把 `adb shell dumpsys …` 的缩进文本变成可折叠的层级树。顶部显示 adb 状态和已连接设备，每执行一次命令都会刷新一次设备和 adb 状态。

## 跑起来

```bash
node server.js          # 或双击 start.bat
```

然后打开 http://127.0.0.1:7788

- 端口默认 7788，被占用会自动往后找（7789、7790…）。
- 服务只监听 `127.0.0.1`，局域网访问不到。
- 需要本机有 adb。找不到时会去 `ADB_PATH`、`ANDROID_HOME/platform-tools`、`D:\AndroidSdk`、`%LOCALAPPDATA%\Android\Sdk` 等常见位置翻一遍。

## 怎么用

1. 顶部一行是 adb 状态（在线设备数）+ 设备下拉，下面是设备详情：型号、Android 版本、分辨率、密度、电量、温度、开机时长、当前前台窗口。
2. 命令框里敲 `dumpsys window windows` 之类的命令，回车或点执行。
   - 不用写 `adb`、`shell`，会自动补；写了也认。
   - 会自动带上当前选中设备的 `-s <serial>`；命令里自己写 `-s` 就以你的为准。
   - `dumpsys`、`logcat`、`getprop` 这类默认走 shell；`devices`、`connect`、`version` 这类主机命令不补 `-s`。
3. 结果有三个视图：
   - **层级树**：按缩进还原树。`▶` 点一下展开/折叠，双击整行也行。行尾的灰色数字是子节点数。
   - **原文**：原始文本，方便对照。
   - **粘贴文本**：没有设备时也能用，把 dumpsys 输出贴进去本地解析（不上传）。
4. 工具栏：过滤节点（只留下命中行及其父链，命中处高亮）、展开/折叠/2 层、复制 JSON。
5. 快捷命令右边有个「详细」按钮：点一下把快捷条换成命令说明卡（每条命令是干什么的、输出里能看什么、什么时候用），点「收起详细」就回到原来的快捷条。点说明卡里的命令名照样能填进命令框。
6. 键盘与补全：`Ctrl+Enter` 执行，`Ctrl+K` 聚焦命令框，`↑`/`↓` 翻历史，`Ctrl+Shift+L` 切深浅色，搜索框里 `Esc` 清空。输入 `dumpsys ` 后会自动列出本机 216 个服务名，点一下就填进命令框。

## 文件

| 文件 | 说明 |
| --- | --- |
| `server.js` | 本地桥接：`/api/status`、`/api/exec`、`/api/services`，零依赖 |
| `public/index.html` | 页面骨架 |
| `public/style.css` | 深/浅两套主题变量 |
| `public/app.js` | 解析、渲染、命令执行 |
| `dumpsys-tree.html` | 单文件版（CSS/JS 内联），双击也能用「粘贴文本」；要执行 adb 仍需 `node server.js` |
| `build-single.js` | 由 public 下的三个文件重新生成单文件版 |
| `dev/` | 无头验证脚本（E2E / 截图 / 性能） |
| `start.bat` | Windows 一键启动并打开浏览器 |

## 设计取舍

- **解析规则**：只按行首空格数建树（tab 当 4 空格）。遇到缩进回退就弹栈挂到最近的父节点。所以任何缩进式 dump（`dumpsys window`、`activity`、`SurfaceFlinger`…）都能直接出树，不需要给每个服务写解析器。
- **渲染**：子节点懒加载，一次最多铺 1.6w 节点，再多就用过滤或逐层展开，避免超大 dump（如 `dumpsys package` 1.9w 节点）卡住主线程。
- **着色**：先按字符打标再合并，不用正则替换 HTML，长行里 `key=value`、十六进制、数字、布尔、引号串都能上色而不破坏结构。
- **安全**：只绑 127.0.0.1，POST 校验 Origin，静态文件路径做前缀校验，命令通过 `execFile` 传参数数组（不经 shell，除了你自己写的管道）。
