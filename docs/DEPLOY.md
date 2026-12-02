# Deploying Pandex to the Nile testnet + GitHub Pages

> **Live on Nile (v4 pairing, 2026-12-02):** launchpad `TVfq7TPaUpRaqrn8Gv6cyqAy9kbVrokmEE`, migrator `TDSvNjhyQg37osReAWgd6tH7rVbiiYMU9o`,
> rewards vault `TRjuPMpVFMq31LUSyMsqim5PbQVB1gD6oX`, zap (USDT -> TRX, TRX -> pair coin) `TT5pW7XsKyadAQ47exju8XufDfyQYiSukk`,
> keeper `TRh8LyK7fd2F9oqcdu7rn7UUzZwaSPvZzr`, start block `73228980` (all in `contracts/deployments/nile.json`;
> earlier deployments in `nile-v1.json`, `nile-v2.json`, `nile-v3a.json`, `nile-v3.json`). Adds: curves paired with SUN,
> rewards via SunSwap V2 or V3 routes. `start-nile.cmd` / `.sh` read the addresses from `nile.json`;
> put the keeper's private key in `backend/data/keeper-key.txt` to run the bot. The Stats page is team-only: the start script
> creates `backend/data/stats-key.txt` and prints the key (`STATS_KEY` on a server; unset = stats off).
> Reward tokens allowed on Nile: USDT `TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf` (0.05% pool), SUN `TWrZRHY9aKQZcyjpovdH6qeCEyYZrRQDZt` (0.3% pool).
> In sandboxes behind an HTTPS proxy, run the backend with `NODE_USE_ENV_PROXY=1`.

## 1. Fund the testnet deployer
Deployer (Nile only, key kept outside the repo): **`TBmD6EKtjrkKZu21or3MQCFyFudowqRd1E`**
- Discord: join https://discord.com/invite/hqKvyAM and send `!nile TBmD6EKtjrkKZu21or3MQCFyFudowqRd1E`
- or the web faucet https://nileex.io/join/getJoinPage
Deploying needs ~600 TRX of energy; testing a full graduation needs ~2–3k more (faucet once per 24h).

## 2. Deploy the contracts
```bash
cd contracts
NETWORK=nile DEPLOYER_KEY=<key> TREASURY=<your Nile wallet> node scripts/deploy-network.mjs
```
Writes `contracts/deployments/nile.json` (launchpad, migrator, start block). Nile uses a small curve
(500 TRX virtual reserve) so a token can be filled and graduated with faucet TRX. It graduates into the
real SunSwap V3 on Nile (factory `TUTGcsGDRScK1gsDPMELV2QZxeESWb1Gac`, WTRX `TYsbWxNnyTgsZaTFaue9hqpxkU3Fkco94a`).

## 3. Run the backend

**Easiest (Nile):** double-click `backend/start-nile.cmd` on Windows, or run `backend/start-nile.sh` on Mac/Linux. It pulls the latest code, rebuilds, keeps a stable sign-in secret in `backend/data/`, and starts the backend.

Manual:
On your computer (or a small server):
```bash
cd backend && npm ci && (cd ../contracts && npm ci && npm run compile)
TRON_NODE=https://nile.trongrid.io LAUNCHPAD_ADDRESS=<launchpad> START_BLOCK=<startBlock> \
REWARD_TOKENS=USDT:TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf:6,SUN:TWrZRHY9aKQZcyjpovdH6qeCEyYZrRQDZt:18 \
SESSION_SECRET=$(openssl rand -hex 32) CORS_ORIGINS=https://pandextron.github.io,http://localhost:5173 \
BLOCKED_COUNTRIES= npm start
```
`BLOCKED_COUNTRIES=` disables the geoblock while testing without a CDN in front.

## 4. Publish the website
1. Repo **Settings → Pages → Source: GitHub Actions** (Pages on a free plan needs a public repo).
2. Repo **Settings → Secrets and variables → Actions → Variables**: `PANDEX_LAUNCHPAD=<launchpad>`,
   optionally `PANDEX_API_URL` (defaults to `http://127.0.0.1:8787`, i.e. the backend on your own machine).
3. Push to `main` or run the "Deploy web to GitHub Pages" workflow → https://pandextron.github.io/Pandex/
4. In TronLink switch to the **Nile** network.

## Mainnet (later, after the audit)
`NETWORK=mainnet` requires explicit `VIRTUAL_TRX`, `CREATE_FEE_TRX`, `MIGRATION_FEE_TRX` and a multisig `TREASURY`.
Decided 2026-12-02: graduate at about **$45k** market cap, so `VIRTUAL_TRX=10400` at TRX ≈ $0.30 (graduation market cap
≈ 14.4 × VIRTUAL_TRX in TRX; about 30,500 TRX goes into the pool). Recompute with the TRX price on deploy day.
