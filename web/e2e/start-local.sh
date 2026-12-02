#!/usr/bin/env bash
# Start the backend (indexer + keeper + API) and the site against the local tronbox/tre stack from
# contracts/deployments/local.json (run `node scripts/dev-stack.mjs` in contracts/ first).
#   web/e2e/start-local.sh [logDir]
set -e
cd "$(dirname "$0")/../.."
LOG=${1:-/tmp}
DEP=contracts/deployments/local.json
j() { node -p "require('./$DEP').$1 || ''"; }
pkill -f "tsx src/main.ts" 2>/dev/null || true
pkill -f "vite --port 5173" 2>/dev/null || true
(
  cd backend
  export TRON_NODE=http://127.0.0.1:9090 INDEX_SOLIDIFIED_ONLY=false
  export LAUNCHPAD_ADDRESS="$(cd .. && j launchpad)" START_BLOCK="$(cd .. && j startBlock)"
  export MIGRATOR_ADDRESS="$(cd .. && j migrator)" REWARDS_VAULT_ADDRESS="$(cd .. && j rewardsVault)" ZAP_ADDRESS="$(cd .. && j router)"
  export KEEPER_KEY="$(cd .. && j keeperKey)" KEEPER_INTERVAL_MS=10000 KEEPER_DISTRIBUTE_MIN_TRX=1 KEEPER_CONVERT_MIN_TRX=1
  export REWARD_TOKENS="USDT:$(cd .. && j testRewardToken):6,BTC:$(cd .. && j testBtc):6"
  export PAIR_TOKENS="USDT:$(cd .. && j testRewardToken):6,BTC:$(cd .. && j testBtc):6"
  export SESSION_SECRET=local-session-secret-0123456789abcdef0123456789 STATS_KEY=local-team-key-123456
  export DB_PATH="$LOG/pandex-local.db"
  rm -f "$DB_PATH"*
  nohup npm start > "$LOG/backend-local.log" 2>&1 &
)
(
  cd web
  VITE_NETWORK=Unknown VITE_TRON_NODE=http://127.0.0.1:9090 VITE_LAUNCHPAD="$(cd .. && j launchpad)" VITE_API_URL=http://127.0.0.1:8787 \
    nohup npx vite --port 5173 --strictPort > "$LOG/vite-local.log" 2>&1 &
)
for i in $(seq 1 60); do curl -s -o /dev/null http://127.0.0.1:8787/health && curl -s -o /dev/null http://localhost:5173/ && break; sleep 1; done
echo "backend :8787 and site :5173 up (logs in $LOG)"
