@echo off
REM Pandex backend for the Nile testnet: double-click this file (or run start-nile.cmd in PowerShell).
REM It updates the code, rebuilds what is needed, keeps a stable sign-in secret, and starts the backend.
cd /d "%~dp0"

echo === Updating code ===
git pull

echo === Building contracts (ABIs) ===
pushd ..\contracts
call npm install --no-audit --no-fund --loglevel=error
call npm run compile
popd

echo === Installing backend ===
call npm install --no-audit --no-fund --loglevel=error

if not exist data mkdir data
if not exist data\session-secret.txt (
  powershell -NoProfile -Command "([guid]::NewGuid().ToString('N')+[guid]::NewGuid().ToString('N')) | Out-File -Encoding ascii -NoNewline data\session-secret.txt"
)
set /p SESSION_SECRET=<data\session-secret.txt

set TRON_NODE=https://nile.trongrid.io
set LAUNCHPAD_ADDRESS=TGEWJV6n3s7WS425iWFiYV5bdxqjwWjJxf
set START_BLOCK=73145783
set REWARD_TOKENS=USDT:TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf:6,SUN:TWrZRHY9aKQZcyjpovdH6qeCEyYZrRQDZt:18

echo === Starting Pandex backend on http://127.0.0.1:8787 (keep this window open) ===
call npm start
pause
