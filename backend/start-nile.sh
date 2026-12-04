#!/usr/bin/env bash
# Pandex backend for the Nile testnet (Mac/Linux): ./start-nile.sh
set -e
cd "$(dirname "$0")"
git pull
(cd ../contracts && npm install --no-audit --no-fund --loglevel=error && npm run compile)
npm install --no-audit --no-fund --loglevel=error
mkdir -p data
[ -f data/session-secret.txt ] || openssl rand -hex 32 > data/session-secret.txt
export SESSION_SECRET="$(cat data/session-secret.txt)"
[ -f data/stats-key.txt ] || openssl rand -hex 16 > data/stats-key.txt
export STATS_KEY="$(cat data/stats-key.txt)"
echo "Team stats key (Stats page): $STATS_KEY"
export TRON_NODE=https://nile.trongrid.io
DEP=../contracts/deployments/nile.json
j() { node -p "require('$DEP').$1 || ''"; }
export LAUNCHPAD_ADDRESS="$(j launchpad)" START_BLOCK="$(j startBlock)" MIGRATOR_ADDRESS="$(j migrator)"
export REWARDS_VAULT_ADDRESS="$(j rewardsVault)" ZAP_ADDRESS="$(j zap)"
[ -f data/keeper-key.txt ] && export KEEPER_KEY="$(cat data/keeper-key.txt)"
[ -f data/trongrid-key.txt ] && export TRONGRID_API_KEY="$(cat data/trongrid-key.txt)"
export REWARD_TOKENS=USDT:TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf:6,SUN:TWrZRHY9aKQZcyjpovdH6qeCEyYZrRQDZt:18
export PAIR_TOKENS=USDT:TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf:6,SUN:TWrZRHY9aKQZcyjpovdH6qeCEyYZrRQDZt:18
npm start
