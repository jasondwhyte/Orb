@echo off
cd /d "%~dp0"
if not exist "dist\main\index.js" (
  echo [Orb] Building native engine and app bundle...
  call pnpm run build
)
start "" npx electron .
