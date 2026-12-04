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
if not exist data\stats-key.txt (
  powershell -NoProfile -Command "[guid]::NewGuid().ToString('N') | Out-File -Encoding ascii -NoNewline data\stats-key.txt"
)
set /p STATS_KEY=<data\stats-key.txt
echo Team stats key (Stats page): %STATS_KEY%

set TRON_NODE=https://nile.trongrid.io
REM Contract addresses come from the latest Nile deployment file (no edits needed after a redeploy).
set DEP=../contracts/deployments/nile.json
for /f "delims=" %%a in ('node -p "require('%DEP%').launchpad"') do set LAUNCHPAD_ADDRESS=%%a
for /f "delims=" %%a in ('node -p "require('%DEP%').startBlock"') do set START_BLOCK=%%a
for /f "delims=" %%a in ('node -p "require('%DEP%').migrator"') do set MIGRATOR_ADDRESS=%%a
for /f "delims=" %%a in ('node -p "require('%DEP%').rewardsVault"') do set REWARDS_VAULT_ADDRESS=%%a
for /f "delims=" %%a in ('node -p "require('%DEP%').zap || ''"') do set ZAP_ADDRESS=%%a
set REWARD_TOKENS=USDT:TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf:6,SUN:TWrZRHY9aKQZcyjpovdH6qeCEyYZrRQDZt:18
set PAIR_TOKENS=USDT:TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf:6,SUN:TWrZRHY9aKQZcyjpovdH6qeCEyYZrRQDZt:18

REM Optional: the bot (keeper). Put its private key in data\keeper-key.txt to switch it on.
if exist data\trongrid-key.txt set /p TRONGRID_API_KEY=<data\trongrid-key.txt
if exist data\keeper-key.txt (
  set /p KEEPER_KEY=<data\keeper-key.txt
  echo Keeper bot: ON
) else (
  echo Keeper bot: off ^(no data\keeper-key.txt^)
)

echo === Starting Pandex backend on http://127.0.0.1:8787 (keep this window open) ===
call npm start
pause
