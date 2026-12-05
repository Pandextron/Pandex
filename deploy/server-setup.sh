#!/usr/bin/env bash
# Pandex backend on a fresh Ubuntu 24.04 server (DigitalOcean / Hetzner), as root:
#   curl -fsSL https://raw.githubusercontent.com/Pandextron/Pandex/main/deploy/server-setup.sh -o setup.sh && bash setup.sh
#
# Installs Node 22 + Caddy (automatic HTTPS), clones the repo to /opt/pandex, writes /etc/pandex/backend.env
# (asks for the TronGrid key and, optionally, the keeper bot key; secrets never leave the server), and runs the
# backend as the systemd service "pandex" behind https://api.pandex.meme. Safe to run again (keeps existing secrets).
set -euo pipefail

DOMAIN="${DOMAIN:-api.pandex.meme}"
REPO="${REPO:-https://github.com/Pandextron/Pandex.git}"
APP=/opt/pandex
ENV=/etc/pandex/backend.env

[ "$(id -u)" = 0 ] || { echo "Run as root (sudo -i)."; exit 1; }
echo "== Pandex backend setup for $DOMAIN"

read -rp "Network [nile/mainnet] (default nile): " NETWORK; NETWORK="${NETWORK:-nile}"
[ "$NETWORK" = nile ] || [ "$NETWORK" = mainnet ] || { echo "nile or mainnet"; exit 1; }

echo "== Packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y curl git ufw ca-certificates gnupg debian-keyring debian-archive-keyring apt-transport-https openssl
if ! command -v node >/dev/null || ! node -v | grep -q '^v22'; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
if ! command -v caddy >/dev/null; then
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -y && apt-get install -y caddy
fi

echo "== Firewall (SSH, HTTP, HTTPS only)"
ufw allow OpenSSH >/dev/null; ufw allow 80/tcp >/dev/null; ufw allow 443/tcp >/dev/null; ufw --force enable >/dev/null

echo "== Code"
id pandex >/dev/null 2>&1 || useradd --system --create-home --shell /usr/sbin/nologin pandex
if [ -d "$APP/.git" ]; then git -C "$APP" pull --ff-only; else git clone "$REPO" "$APP"; fi
chown -R pandex:pandex "$APP"
sudo -u pandex bash -c "cd $APP/contracts && npm ci --no-audit --no-fund --loglevel=error && npm run compile"
sudo -u pandex bash -c "cd $APP/backend && npm ci --no-audit --no-fund --loglevel=error"

echo "== Settings ($ENV)"
mkdir -p /etc/pandex && chmod 700 /etc/pandex
DEP="$APP/contracts/deployments/$NETWORK.json"
[ -f "$DEP" ] || { echo "No $DEP yet. Deploy the contracts for $NETWORK first."; exit 1; }
j() { node -p "require('$DEP').$1 || ''"; }
old() { [ -f "$ENV" ] && grep -E "^$1=" "$ENV" | head -1 | cut -d= -f2- || true; }
SESSION_SECRET="$(old SESSION_SECRET)"; SESSION_SECRET="${SESSION_SECRET:-$(openssl rand -hex 32)}"
STATS_KEY="$(old STATS_KEY)"; STATS_KEY="${STATS_KEY:-$(openssl rand -hex 16)}"
TRONGRID="$(old TRONGRID_API_KEY)"
# Web consoles can add invisible characters when pasting: keep only the key's own characters and check its shape.
clean() { printf '%s' "$1" | tr -cd '0-9a-fA-F-'; }
while [ -z "$TRONGRID" ]; do
  read -rp "TronGrid API key (looks like 1a2b3c4d-...; Enter to skip): " TRONGRID
  TRONGRID="$(clean "$TRONGRID")"
  [ -z "$TRONGRID" ] && break
  if ! printf '%s' "$TRONGRID" | grep -qE '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'; then
    echo "  That is not a TronGrid key (should be 36 characters like 1a2b3c4d-1a2b-1a2b-1a2b-1a2b3c4d5e6f). Try again."; TRONGRID=""; continue
  fi
done
KEEPER="$(old KEEPER_KEY)"
while [ -z "$KEEPER" ]; do
  read -rsp "Keeper bot private key, 64 hex (input hidden, Enter to skip = bot off): " KEEPER; echo
  KEEPER="$(printf '%s' "$KEEPER" | tr -cd '0-9a-fA-F')"
  [ -z "$KEEPER" ] && break
  if [ "${#KEEPER}" -ne 64 ]; then echo "  Got ${#KEEPER} characters, expected 64. Try again (paste once)."; KEEPER=""; continue; fi
  echo "  Keeper key accepted (64 characters)."
done
WEBHOOK="$(old ALERT_WEBHOOK_URL)"
if [ -z "$WEBHOOK" ]; then read -rp "Discord/Slack webhook for alerts (Enter to skip): " WEBHOOK; fi

if [ "$NETWORK" = mainnet ]; then
  NODE_URL=https://api.trongrid.io
  TOKENS="REWARD_TOKENS_FILE=$APP/backend/reward-tokens.mainnet.json"
  # Payouts only when worth their network fee; alert before the bot cannot afford a graduation (~800 TRX).
  KEEPER_TUNING=$'KEEPER_DISTRIBUTE_MIN_TRX=300\nKEEPER_CONVERT_MIN_TRX=300\nKEEPER_BURN_MIN_TRX=50\nMONITOR_KEEPER_MIN_TRX=1000'
else
  NODE_URL=https://nile.trongrid.io
  TOKENS=$'REWARD_TOKENS=USDT:TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf:6,SUN:TWrZRHY9aKQZcyjpovdH6qeCEyYZrRQDZt:18\nPAIR_TOKENS=USDT:TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf:6,SUN:TWrZRHY9aKQZcyjpovdH6qeCEyYZrRQDZt:18'
  KEEPER_TUNING=$'KEEPER_DISTRIBUTE_MIN_TRX=20\nMONITOR_KEEPER_MIN_TRX=1000'
fi

umask 077
cat > "$ENV" <<EOF
NODE_ENV=production
HOST=127.0.0.1
PORT=8787
TRUST_PROXY=true
TRON_NODE=$NODE_URL
TRONGRID_API_KEY=$TRONGRID
LAUNCHPAD_ADDRESS=$(j launchpad)
START_BLOCK=$(j startBlock)
MIGRATOR_ADDRESS=$(j migrator)
REWARDS_VAULT_ADDRESS=$(j rewardsVault)
ZAP_ADDRESS=$(j router)
SESSION_SECRET=$SESSION_SECRET
STATS_KEY=$STATS_KEY
PUBLIC_API_URL=https://$DOMAIN
SITE_URL=https://pandex.meme/
DB_PATH=$APP/backend/data/pandex-$NETWORK.db
UPLOAD_DIR=$APP/backend/data/uploads
$TOKENS
$KEEPER_TUNING
EOF
[ -n "$KEEPER" ] && echo "KEEPER_KEY=$KEEPER" >> "$ENV"
[ -n "$WEBHOOK" ] && echo "ALERT_WEBHOOK_URL=$WEBHOOK" >> "$ENV"
chown root:pandex "$ENV"; chmod 640 "$ENV"
mkdir -p "$APP/backend/data" && chown -R pandex:pandex "$APP/backend/data"

echo "== Service"
cat > /etc/systemd/system/pandex.service <<EOF
[Unit]
Description=Pandex backend (indexer, API, keeper)
After=network-online.target
Wants=network-online.target

[Service]
User=pandex
WorkingDirectory=$APP/backend
EnvironmentFile=$ENV
ExecStart=/usr/bin/node --no-warnings=ExperimentalWarning --import tsx src/main.ts
Restart=always
RestartSec=5
NoNewPrivileges=true
ProtectSystem=full
ProtectHome=true
ReadWritePaths=$APP/backend/data

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now pandex
systemctl restart pandex

echo "== HTTPS ($DOMAIN)"
cat > /etc/caddy/Caddyfile <<EOF
$DOMAIN {
  encode gzip
  reverse_proxy 127.0.0.1:8787
}
EOF
systemctl reload caddy || systemctl restart caddy

sleep 8
echo
echo "== Done"
echo "Health:      https://$DOMAIN/health   (local: $(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8787/health))"
echo "Team stats key (Stats page): $STATS_KEY"
echo "Logs:        journalctl -u pandex -f"
echo "Update:      bash $APP/deploy/update.sh"
