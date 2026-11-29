# Pandex

Meme launchpad on TRON: bonding curves priced in TRX, automatic graduation, wallet-connect website.
Plan and research: [`docs/PLAN.md`](docs/PLAN.md), [`docs/RESEARCH.md`](docs/RESEARCH.md).

| Package | What it is | Status |
|---|---|---|
| `contracts/` | `PandexLaunchpad` (all curves in one contract) + `PandexToken` (fixed-supply TRC-20) | ✅ 9 integration tests on a local TRON node |
| `backend/` | Block indexer + REST/WebSocket API + sign-in with TRON + metadata/image storage | ✅ 5 end-to-end tests |
| `web/` | Wallet connect (TronWallet Adapter) + sign-in + trading calls. **Dev panel only; product UI is next** | ✅ browser e2e with a simulated TronLink |

## Run everything locally

```bash
docker run -d --name tron -p 9090:9090 tronbox/tre      # local TRON node with funded test accounts
cd contracts && npm i && npm run compile && npm test && node scripts/deploy.mjs
cd ../backend && npm i && npm test
LAUNCHPAD_ADDRESS=<from deploy> START_BLOCK=<from deploy> SESSION_SECRET=$(openssl rand -hex 32) npm start
cd ../web && npm i && VITE_LAUNCHPAD=<from deploy> VITE_NETWORK=Unknown VITE_TRON_NODE=http://127.0.0.1:9090 npx vite
node e2e/browser.cjs <launchpad>                          # optional browser e2e
```

## Contracts

- **Curve:** constant product with virtual reserves (35k TRX / 1.073B tokens by default), 800M tokens sold, 200M to the DEX.
- **Fees:** 1% per trade (0.5% creator, 0.5% protocol), 20 TRX to launch, 300 TRX at graduation. All fixed at deploy.
- **Trading:** `buy` with slippage (`minTokensOut`) + `deadline`; partial fill and refund when the curve completes;
  `sell` needs **no approve** (the launchpad can pull only from the seller in `sell`).
- **Graduation:** permissionless `graduate(token)` → `IPandexMigrator` (SunSwap V3 + liquidity locker; next milestone).
- **Owner can only:** pause *new launches*, set the migrator *once*, transfer ownership. **No access to funds, no pause on trading, no upgrades.**
- **Energy:** deployed with `userFeePercentage = 1`, so the deployer sponsors 99% of users' energy within its staked or rented energy.
- `metadataHash` is stored on-chain at launch, so a token's image, links and description can't be swapped later.

## Backend security

- Indexes **solidified (irreversible) blocks only**; each block is applied atomically with the cursor.
- Holds **no keys that can move funds**. A compromised backend cannot touch user money.
- Sign-in with TRON (TIP-191 `signMessageV2`): single-use 5-minute nonces, HMAC session tokens, timing-safe compare.
- Uploads: images sniffed by magic bytes (PNG/JPEG/WEBP/GIF; **SVG rejected**), 1 MB cap, content-addressed by
  SHA-256, served with `nosniff` + sandbox CSP. Social links: https only, X/Telegram domains enforced.
- Metadata attaches to a token only if the on-chain hash matches **and** the creator matches (no hash squatting).
- Helmet headers, CORS allowlist, per-route rate limits, zod validation on every input, escaped search.
- Geoblock via a trusted CDN country header (default US, GB, CU, IR, KP, SY → 451); optional sanctions list.

## Measured energy (local TVM)

| Action | Energy |
|---|---|
| createToken | ~571k |
| buy (first-time holder / existing) | ~106k / ~61k |
| sell | ~67k |
| graduate (mock migrator) | ~66k |

To optimize before audit: pack the `Curve` struct (fewer storage slots), cheaper token deployment (clone).
