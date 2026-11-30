@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [x] 没找到 node，请先安装 Node.js
  pause
  exit /b 1
)
echo 正在启动 dumpsys tree ...
start "" http://127.0.0.1:7788
node server.js
