# Deploying Pandex to the Nile testnet + GitHub Pages

> **Live on Nile (v5 router, 2026-12-03):** launchpad `TUquLwQpna3ks22nGDqkwny6j1id21oq2i`, migrator `TGzX4FMiKH7CiX8aMrwLeVY2hoN9udNXUc`,
> rewards vault `TZ1VHziRpany13X4CUnc2FFQY1wtZnGG3Q`, router `TTDaFxJEsLcBEFbLKNp3o5dy2U3PrW7WvS` (pay/receive TRX, USDT, SUN; trading after
> graduation), keeper `TRh8LyK7fd2F9oqcdu7rn7UUzZwaSPvZzr`, start block `73255363` (all in `contracts/deployments/nile.json`;
> earlier deployments in `nile-v1.json` … `nile-v4.json`). `start-nile.cmd` / `.sh` read the addresses from `nile.json`;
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
Graduation costs whoever triggers it (normally the keeper) ~8M energy, about **800 TRX** at 100 sun/energy, almost all of it
deploying the SunSwap pool (measured on Nile 2026-12-03). Set `MIGRATION_FEE_TRX` to cover it (e.g. 1,000–1,500 TRX, ~3–5% of
the ~30,500 TRX raised at a $45k graduation) and keep the keeper funded with at least 1,000 TRX.
Decided 2026-12-02: graduate at about **$45k** market cap, so `VIRTUAL_TRX=10400` at TRX ≈ $0.30 (graduation market cap
≈ 14.4 × VIRTUAL_TRX in TRX; about 30,500 TRX goes into the pool). Recompute with the TRX price on deploy day.


## Custom domain: pandex.meme

The site build uses relative paths, so it works on `pandex.meme` and on `pandextron.github.io/Pandex/` alike.

1. DNS at the registrar (apex + www):
   - `A` records for `pandex.meme`: `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`
   - `AAAA` records for `pandex.meme`: `2606:50c0:8000::153`, `2606:50c0:8001::153`, `2606:50c0:8002::153`, `2606:50c0:8003::153`
   - `CNAME` for `www` -> `pandextron.github.io`
   - remove any default parking/forwarding records the registrar added for `@` and `www`
2. GitHub: account Settings -> Pages -> "Add a domain" to verify `pandex.meme` (TXT record), so nobody else can claim it.
3. Repo Settings -> Pages -> Custom domain: `pandex.meme` -> Save; once the DNS check passes, tick "Enforce HTTPS".
4. Later, for the production backend: `A` record `api.pandex.meme` -> server IP, and set the repo variable
   `PANDEX_API_URL=https://api.pandex.meme`. The backend already allows `https://pandex.meme` (CORS) and uses it for share links.
