@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo [x] 没找到 node，请先安装 Node.js
  pause
  exit /b 1
)

if /i "%~1"=="--uninstall" (
  node dev\boot-launcher.js --uninstall
  pause
  exit /b 0
)

node dev\boot-launcher.js --install
echo.
echo 页面上的「启动服务」按钮现在可以直接拉起 node server.js。
pause
