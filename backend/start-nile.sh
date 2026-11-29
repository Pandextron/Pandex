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
export TRON_NODE=https://nile.trongrid.io
export LAUNCHPAD_ADDRESS=TGEWJV6n3s7WS425iWFiYV5bdxqjwWjJxf
export START_BLOCK=73145783
export REWARD_TOKENS=USDT:TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf:6,SUN:TWrZRHY9aKQZcyjpovdH6qeCEyYZrRQDZt:18
npm start
