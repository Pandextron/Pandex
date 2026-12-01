# Pandex: Tron Launchpad Plan (project memory)

> Separate project, **not $BUILDER**. It lives in this repo only until it gets its own repo.
> Evidence for everything below is in `RESEARCH.md` (each claim tagged as on-chain, docs, third-party or unverified).
> Last updated: 2026-11-29.

---

## 1. Thesis

**"The LaunchLab of Tron":** a website-based meme launchpad on Tron with our own contracts. Curves are priced in
TRX (shown in USD), you can pay with USDT, graduation is automatic and permissionless, and creator and platform keep
earning after graduation. It is built to pair against anything (USDT, xStocks) once those markets exist on Tron.

Why there is a gap:
- **SunPump is the only Tron competitor, and it is effectively dead** [chain]: about 6–7 launches/day, about 185 buys/day,
  1 graduation every 2–4 weeks. TRX-only, team-triggered graduation, one pausable and upgradeable contract holds every curve.
- **Tron has no shared launch engine** (no Raydium LaunchLab equivalent). On Tron, a website alone can't take a fee, so
  anything differentiated needs our own contracts.
- **USDT on Tron: $94.2B supply, 77.4M holders** [chain]. Justin Sun's Q4 2026 narrative is tokenized stocks.
- **But xStocks on Tron have no float** [chain]: 94 contracts deployed by Backed, 1–3 holders each, 0 transfers, no pools.

## 2. Decisions log

| Date | Decision | Status |
|---|---|---|
| 11-29 | **Motto: "Red means up."** (Tron red, red = up in Chinese markets). Banner v1 in `brand/` | ✅ decided |
| 11-29 | **Creator fee routing (option A):** up to 3 wallets + optional buyback-and-burn, immutable per token. Built and tested | ✅ done |
| 11-29 | **Pandex platform token:** yes, later (fair launch on Pandex, buybacks from fees; no revenue share) | ✅ decided |
| 11-29 | **Name: Pandex.** Mascot: neon-red geometric panda (Tron red on black). Availability/trademark not yet checked | ✅ decided |
| 11-28 | **Website + wallet connect only. No Telegram bot.** | ✅ decided |
| 11-28 | **No company at launch** (TEBFun model); revisit once revenue is meaningful | ✅ decided |
| 11-28 | xStocks **not** in v1 (no float on Tron); the design supports any quote asset | ✅ by evidence |
| 11-28 | "Gasless" is not an edge: SunPump/SunSwap already pay 99% of users' energy with about 207M TRX staked | ✅ by evidence |
| 11-28 | **Our own contracts**, not a SunPump front end (SunPump interface pays only 0.1–0.2% referral, off-chain, TRX-only) | ⏳ needs your OK |
| 11-28 | **v1 curve priced in TRX, prices shown in USD.** "Pay with USDT" = swap on Sun's Universal Router (Sun pays energy) + buy | ⏳ needs your OK |
| 11-28 | **Graduate into a SunSwap V3 1% full-range position; NFT locked in our locker; fees collected forever**, split creator/platform | ⏳ needs your OK |
| 11-28 | Energy: subsidize from rented energy with a daily budget + minimum trade size; above budget the user pays | ⏳ needs your OK |

## 3. Product v1

**Contracts (Solidity on TVM):**
1. **Token factory**: creates the token and its curve (cheapest option to be chosen: minimal clone vs. one shared contract).
2. **Bonding curve**: constant product with virtual reserves (pump.fun/SunPump formula). 1B supply, 800M sold on the curve,
   200M + raised TRX go to the pool. 1% fee (0.5% creator / 0.5% platform). Slippage (minOut) on every trade, partial fill
   at the top of the curve, optional per-wallet cap during the curve (Flap-style 2%).
3. **Graduation**: anyone can call it once the curve is full. It creates or initializes the SunSwap V3 1% pool, adds full-range liquidity, and sends the NFT to the locker. No team key.
4. **Locker**: holds position NFTs forever; `collect()` fees → creator / platform split. Liquidity can never be withdrawn.
5. **No admin key over user funds.** Fee parameters fixed per token at launch.

**Website:**
- Wallets: `@tronweb3/tronwallet-adapters` (TronLink, OKX, TokenPocket, Bitget, Ledger, imToken, WalletConnect).
- Launch flow (copy SunPump's order): upload logo → sign create tx → save metadata + reCAPTCHA before broadcast.
  Extra: store a hash of the metadata on-chain so it can't be quietly changed or lost.
- Board, token page, live trades, chart, holders, King of the Hill, quick-buy presets, slippage presets (2/10/20%), referral.
- Backend: indexer (TronGrid events), metadata/image storage, websocket feed.
- ToS (TEBFun/StonkFun style): non-custodial interface, "pairing is pricing, not ownership", no advice, geoblock US/UK
  (+ sanctioned regions), wallet sanctions screening.

**Later:** USDT- and xStock-priced curves (user pays energy), our own AMM (PumpSwap-style), opt-in reward/tax tokens (securities risk), platform token (biggest securities risk, maybe never).

## 4. Unit economics (measured / estimated)

TRX $0.2995 [chain]. Energy: burn 100 sun, rent about 40 sun (30-day).
| | Energy | Rented cost |
|---|---|---|
| Our POC buy (existing holder) | 41.7k | $0.50 |
| Our POC sell | 48.3k | $0.58 |
| Our POC first buy | 101.7k | $1.22 (fixable) |
| Our POC deploy (full contract) | 792k | $9.50 (→ clone about 10× cheaper) |
| SunPump trade (reference) | 48–55k | — |
| USDT transfer (USDT is at the 3.4× congestion penalty) | 64.3k | $0.77 |
A 1% fee covers a rented-energy subsidy on trades above roughly $50–66.

## 5. Risks (ranked)
1. **Demand**: SunPump shows Tron meme demand is weak. Mitigation: a cheap launch, marketing, a TRON DAO grant/co-marketing pitch.
2. **Energy cost**: Tron trades cost about $0.5–1.5 vs cents on Solana. Mitigation: optimized contracts, a budgeted subsidy, a minimum trade size.
3. **Sun copies us** into SunPump (or blesses us).
4. **Contract bugs**: needs tests + an independent audit before mainnet.
5. **Personal legal exposure** (no company): pump.fun founders were personally named in the RICO suit; Tornado Cash dev convicted.
   Mitigation: strictly non-custodial, no admin keys over funds, multisig fees, geoblock + sanctions screening, no return promises.
6. **Issuer freezes** (USDT/xStocks can be frozen) once non-TRX quotes are added. Isolate funds per curve.

## 5b. Build status (2026-11-29)

- ✅ `contracts/`: PandexLaunchpad + PandexToken, 9 integration tests on a local TRON node
- ✅ `backend/`: indexer (solidified blocks), REST + WebSocket API, sign-in with TRON, metadata/images, geoblock, sanctions list, 5 e2e tests
- ✅ `web/`: wallet connect (TronLink, OKX, Bitget, TokenPocket, Trust, Binance, imToken, Ledger, WalletConnect), sign-in, buy/sell/create calls; browser e2e passes
- ⏭ Next: SunSwap V3 migrator + liquidity locker; energy optimization; product UI (black/red); Nile deployment; audit

## 6. Research plan

**Done** (details in RESEARCH.md):
- [x] Competitor teardown: pump.fun, PumpSwap, Raydium LaunchLab, TEBFun, StonkFun, Four.meme, Flap, SunPump
- [x] SunPump on-chain: addresses, live parameters, activity, graduation rate, energy subsidy, website flow from its JS bundle
- [x] SunSwap V2/V3/V4: addresses, fees (V2 0.3% incl. 0.05% to SUN; V3 tiers 0.01/0.05/0.3/1%), who pays energy, routing to V3
- [x] xStocks on Tron: 94 contracts, no float, pausable/upgradeable/multiplier balances
- [x] Tron fees: energy price, dynamic energy, staking math, rental prices, GasFree model
- [x] Legal landscape: SEC meme-coin statement, pump.fun RICO suit, MiCA/UK, ToS patterns
- [x] POC curve deployed on a local Tron node, energy measured

**Next, in order:**
1. [ ] Token creation cost: minimal clone vs. one shared curve contract (measure both on the local node)
2. [ ] Deploy SunSwap V3 locally (public code) → build and measure graduation + locker + `collect()`
3. [ ] Remove the first-buy penalty (pre-filled storage slots); partial fill at the top of the curve; per-wallet cap
4. [ ] Front-running scan on SunSwap (same-block buy-victim-sell patterns) → decide anti-snipe design
5. [ ] Measure Sun's Universal Router USDT→TRX swap cost for the "pay with USDT" flow
6. [ ] Live energy rental prices (TronSave, JustLend) + how to automate renting
7. [ ] Check whether the SunSwap V3 1% pool + locked NFT shows up correctly on sun.io, DexScreener, GeckoTerminal
8. [ ] Nile testnet end-to-end run (needs a faucet-funded test wallet from you)
9. [ ] Audit firms with TVM experience + quotes
10. [ ] Name / brand; own repo

**Open questions for you:** OK on the four ⏳ decisions above? Name? When to create the separate repo?

## 7. Backlog: saved for later (2026-12-01)
- **Docs pages** (Brew.family style): "Create your token", "Explore & trade", "Fees & rewards".
- **Contracts page**: every Pandex contract address + Tronscan link + plain-language role.
- **Disclaimer wording** to borrow: "self-declaration, not identity verification", "listings and rankings are
  not endorsements", "prices and charts may be delayed"; publish limits such as "protocol share cannot exceed 50%".
- **Add-liquidity page** for graduated tokens (users LP into the SunSwap pool and earn fees).
- **Multi-pair / any-token pairing** (incl. stock tokens) as a future contract version.
- **Wallet labels** for fee recipients ("Marketing", "Dev").
- **Stats / investor page** + CSV export; points program; Pandex token (points first, token 2-4 months after mainnet).
- Note from Brew analysis: direct-to-V3-pool launches (no curve) cost ~5.2M energy (~520 TRX) per launch on TRON,
  so the bonding curve stays the right model here.
