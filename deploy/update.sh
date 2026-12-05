#!/usr/bin/env bash
# Update the Pandex backend on the server to the latest code and restart it (as root):  bash /opt/pandex/deploy/update.sh
set -euo pipefail
APP=/opt/pandex
git -C "$APP" pull --ff-only
chown -R pandex:pandex "$APP"
sudo -u pandex bash -c "cd $APP/contracts && npm ci --no-audit --no-fund --loglevel=error && npm run compile"
sudo -u pandex bash -c "cd $APP/backend && npm ci --no-audit --no-fund --loglevel=error"
systemctl restart pandex
sleep 6
systemctl --no-pager --lines=5 status pandex || true
echo "Health: $(curl -s http://127.0.0.1:8787/health | head -c 200)"
