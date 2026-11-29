# Competitor & Tron Research

> Research log for the Tron launchpad. **[chain]** = checked by me directly against Tron chain data
> (Tronscan API). **[docs]** = official docs. **[3rd]** = third-party blogs/aggregators (may be wrong).
> **[unverified]** = claim from Grok or memory, still to confirm. Last updated: 2026-11-28.

---

## 0. Headline findings

1. **xStocks exist on Tron but nobody holds them. [chain]** Backed deployed **94 xStock contracts**
   on Tron (deployer `TCq5ut4WNk9EWya4bAyeoCe7yEd7RRkExc`, Dec 2025 onward). Almost every one has
   **1–3 holders and 0 public transfers**. Supply is about 10,000 tokens each, sitting with the deployer
   or treasury. There is **no SunSwap pool and no public float.** Grok's "xStocks already live" is true
   only on paper. **Nobody on Tron can buy TSLAx today**, so a TSLAx-paired curve has nothing to pair
   against yet.
2. **USDT on Tron is huge. [chain]** USDT TRC-20 supply is **94.21B** across **77.4M holders**. Grok's
   "$93B+" holds up. This is the real liquidity on Tron.
3. **xStock contracts are not plain tokens. [chain]** Methods on TSLAx (upgradeable proxy → impl
   `TUijwLshCSDx1VBigQZDDrvFLefd6Abb3e`) include: `setPause`, `setSanctionsList`, `setDelegateWhitelist`,
   `mint`/`burn` by role, `upgradeTo`, `updateMultiplierValue`, `updateFeePerPeriod`, `transferShares`.
   - **Balances are multiplier-based:** shares × multiplier. The multiplier changes for stock splits,
     dividends and a management fee that accrues over time. **A token's balance can change without
     any transfer.** A naive bonding curve or a Uniswap-V2 pair that caches reserves will desync.
     Any contract holding xStocks must count in *shares*, or re-read `balanceOf` every time.
   - The issuer can **pause all transfers**, apply a **sanctions list**, and **upgrade the code**.
4. **SunPump only prices tokens in TRX, and its revenue has collapsed. [3rd]** USDT-priced curves would
   already be new on Tron.
5. **On Solana, the "pair with anything" launchpads are built on Raydium LaunchLab. [docs]** TEBFun and
   StonkFun (since Sep 2026) are front ends plus config on Raydium's launchpad program. **Tron has no
   equivalent**, so we must write and audit our own curve, factory and migration contracts.

---

## 1. Competitor teardown

### Pump.fun (Solana): the benchmark
- Create: free. Curve fee **1.25%** (0.95% protocol / 0.30% creator) since May 2025. [3rd, consistent]
- Graduates at about 85 SOL / about $69k market cap → **PumpSwap** (its own DEX; migration fee removed). [3rd]
- After graduation: tiered fee by market cap, 1.25% falling toward 0.30%. [3rd]
- Quote assets: SOL, USDC. Q1 2026 revenue $124.7M. RICO/gambling class action pending (SDNY 1:25-cv-00880).
- Lesson: owning the DEX you graduate to (PumpSwap) captures fees after graduation as well as before.

### PumpSwap (pump.fun's own DEX, Mar 2025): how they keep fees after graduation
- **Why it exists:** coins used to migrate to Raydium (about 6 SOL migration fee), so Raydium earned all the fees after graduation.
  Pump built its own constant-product AMM, so **graduation is a free, instant migration and pump keeps the fees after it**.
- **Migration:** once the curve completes, **anyone can call `migrate`**. It creates the "canonical pool" (index 0,
  created by a PDA derived from the mint) holding all the remaining liquidity. **LP tokens are burned automatically.** [docs/3rd]
- **Fees, official page pump.fun/docs/fees:** tiered by market cap measured in SOL, 25 tiers. **1.25% total right after
  graduation, falling to a 0.30% floor.** The split changes by tier, e.g.:
  - 0–420 SOL market cap: 0.30% creator / 0.93% protocol / 0.02% LP
  - 420–1,470 SOL: 0.95% creator / 0.05% protocol / 0.20% LP (1.20% total)
  - Non-canonical pools (anyone can create one): about 0.30%, with no creator share.
  - Because the LP is burned, the "LP fee" just builds up in the pool's depth. Nobody can withdraw it.
- **Creator fees** apply to coins created on or after May 13, 2025. Unverified: since Sep 2026, half the protocol fee
  is sent straight to buybacks.
- **Buybacks:** Apr 2026: burned $370M of PUMP (36% of circulating supply). **50% of net revenue** (curve + PumpSwap +
  Terminal) goes to automatic PUMP buyback-and-burn for one year, through a locked contract. Before that it was 100%.
- Revenue: $971M gross in 2025, about $320–416M/yr annualized in 2026.
- Network fees: users pay their own SOL fees (cents). No subsidy.

**What this means for Tron:** the same move is open to us. Fork SunSwap V2 (`sun-protocol/sunswap-v2-contracts`, GPL-3.0)
into **our own AMM**. Graduation becomes atomic and permissionless (unlike SunPump's team-triggered `launchToDEX`), with no
3,000 TRX graduation fee, and we keep the creator and protocol fees after graduation. Cost: SunSwap's Smart Router and
aggregators won't route through our pools at first, so volume after graduation depends on our site, bots, and
DexScreener/GeckoTerminal adding our DEX. Option: graduate to SunSwap at first and add our own AMM later.

### SunSwap (Tron's main DEX, where SunPump tokens graduate) [chain + official READMEs, 2026-11-28]

| Version | Key contracts (mainnet) | Fees | Who pays energy |
|---|---|---|---|
| **V2** (Uniswap V2 fork) | Factory `TKWJdrQkqHisa1X8HUdHEfREvTzw4pMAaY` (**5,428 pairs**), Router `TNJVzGqKBWkJxJB5XYSqGAwUTV15U24pPq`, WTRX `TNUC9Qb1rRpS5CbWLmNMxXBjyFoydXjWFR` | **0.30%** per swap (measured via `getAmountOut`). `feeTo` **is set** (`4195ea…`), so the Uniswap protocol fee is on: **1/6 of 0.30% = 0.05% to SUN.io**, 0.25% to LPs | Router 1% user / **99% Sun** |
| **V3** (Uniswap V3 fork) | Factory `TThJt8zaJzJMhCEScH7zWKnp5buVZqys9x`, SwapRouter `TQAvWQpT9H916GckwWDJNhYZvQMkuRL7PN`, PositionManager `TLSWrv7eC1AZCXkRjpqMZUmvgd99cj7pPF`, Quoter `TLhZ48yfHygMLM2uZr87zJJusHjGen97gh` | Tiers **0.01% / 0.05% / 0.30% / 1%** (read on-chain) | **User pays 100%** |
| **V4** (Uniswap V4 fork, Mar 2026, hooks) | PoolManager `TVjuTE3V5bMVdpfNhid8kD2v35T2k1u1Br`, protocolFeeController `TEays9UfJn2EqKjkN7hWUWewBGpGxTzWEv` | Per pool / hooks | **User pays 100%** |
Nile testnet: V3 factory `TUTGcsGDRScK1gsDPMELV2QZxeESWb1Gac`, NPM `TPQzqHbCzQfoVdAV6bLwGDos8Lk2UjXz2R`; V4 PoolManager `TVivLPeq7FMmTG8Z7HaiBgHTsMwCEcipKT`.
- V3: about $90M TVL, about $1.87B in 30-day volume (DefiLlama, Nov 20 2026). [3rd]
- **SUN buyback & burn:** funded by SunSwap V2 protocol fees + **100% of SunPump income** (since Sep 2024) + SunX
  (since Jan 2026). 52nd round (Jul–Oct 2026) burned 7.23M SUN; 685.8M burned all-time. [3rd]
- Sun only subsidizes energy on the **V2 router**. On V3 and V4, users pay their own energy.

**SunPump graduation rate [chain, `TokenLaunched` events]:** the last 20 graduations happened 34, 64, 69, 73, 75, 89 … 290 days ago.
→ **About 1 graduation every 2–4 weeks.** (`deadAddress()` exists in the contract; I didn't verify on-chain where the LP goes.)

**What this means for our graduation design:**
- If we graduate into a SunSwap V2 pool and burn the LP: **we earn 0 after graduation.** 0.25% stays in the pool forever and 0.05% goes to SUN.
- **Better: graduate into a SunSwap V3 full-range position and lock the position NFT in our own locker contract.**
  The liquidity can never be withdrawn (no rug), but the locker can call `collect()` to harvest swap fees forever
  and split them creator/platform. This is the same idea as Raydium LaunchLab's "Fee Key NFT" and PumpSwap's
  creator fee, and it works **without building our own DEX**. Use the 1% tier for memes. Downsides: V3 users pay their
  own energy (no Sun subsidy), and routing/aggregator support for V3 pools needs checking.
- Option 3 for later: our own AMM (PumpSwap-style), or a V4 hook pool with a custom fee split.

### Raydium LaunchLab (Solana): the shared engine behind TEBFun and StonkFun
- Platforms register a **platform config**: they set their own fee in bps×100 (10000 = 1%), the creator
  fee, and which quote mints they allow. [docs]
- Fee stack per curve trade: Raydium protocol 0.25% + platform fee + creator fee + optional referral ("share") fee up to 0.5%. [docs]
- Curve types: 0 constant product, 1 fixed price, 2 linear. [docs]
- Graduates to Raydium CPMM. LP locked. Creator and platform claim fees from vaults. [docs]

### TEBFun (Solana): ToS provided by user
- Non-custodial front end on LaunchLab. About **55 quote pairs** (SOL, USDC, xStocks, majors, memes, own $TEB).
- Curve: 1% pool fee = 0.5% creator / 0.5% TEBFun. After graduation the creator gets 0.05%.
- "Reward" tokens: Token-2022 **1% or 3% transfer tax** on *every* transfer. A keeper harvests it and pays
  the **top 50 holders (≥0.01%)** in the quote asset. Payout only once the pot passes a threshold scaled to
  market cap. 0.75% platform curve fee; creator gets 0%.
- Launch costs about 0.011 SOL rent. An optional first buy of up to 75% of supply is a separate signature.
- 0.5% service fee on swaps made from token pages. 1% of daily fees goes to a "callout" referral pot paid in $TEB.
- Platform fees may fund $TEB buybacks ("not guaranteed").
- **No legal entity disclosed.** Contact is X/Telegram only; global access; the user decides if it's legal for them.
- Has a keeper hot key stored on the server (scoped to harvest and pay).

### StonkFun (Solana): ToS provided by user
- "Launch coins paired with anything": memes, stocks, currencies, commodities. $STONK paired with SPYx, about $23M market cap (screenshot).
- Moved from Meteora DBC to **Raydium LaunchLab** in Sep 2026 after problems with sniping, a centralized
  operator wallet, one-sided pools and poor routing. [3rd: Blocmates]
- About 1% platform fee (sources disagree on whether 0.5% goes to the creator). Transfer tax on most launches
  (about 73% of launches checked carried 1% or 3%). Fees fund **Burn & Earn** buybacks and burns of STONK. [3rd]
- **Has an entity** ("a corporation", name given on request), unlike TEBFun. ToS features:
  - Blocks **US, Canada, UK** + sanctioned regions; "business or professional capacity" users.
  - States it is not CFTC-registered and that nothing on the site is an offer of a security or derivative.
  - Rewards and buybacks are described as discretionary, using its own funds, owed to no one, and
    creating no claim for holders. This wording is deliberate, to avoid looking like a dividend.
  - Mandatory ICDR arbitration + class-action waiver; liability cap of $100 or fees paid; indemnity.
  - API and public docs. No accounts; wallet connection only.

### Four.meme (BNB)
- 1% curve fee (minimum 0.001 BNB). Graduates at about 18–24 BNB → PancakeSwap; about 0.5 BNB migration fee. [3rd]
- Q1 2026 revenue $16M, down from $54M in Q4 2025. Reportedly paused token creation at one point in 2026. [3rd]

### Flap (BNB)
- Curve → PancakeSwap. About 1% fee. **2% wallet cap during the curve** for zero-tax tokens. Sep 2026:
  anyone can create a launchpad, plus **custom quote tokens**. [3rd: RootData]
- Note: this repo already has `flap-app/` and `builder-finder/flap-app-source`. We have worked with Flap before.

### SunPump (Tron): the only direct competitor. **Read directly from chain, 2026-11-28**
Addresses (pulled from the sunpump.meme JS bundle, confirmed on Tronscan):
| Role | Mainnet | Nile testnet |
|---|---|---|
| LaunchPad (proxy, "LaunchPadProxy") | `TTfvyrAz86hbZk5iDpKD78pqLGgi8C7AAw` (impl `TKYQmYdssV2UVjr7UmNNt4jti1mmm7ZWnX`) | `TLtTyEwqacNKc5CHLunKvxmqLB336R4Lrm` |
| pumpPoly | `TNDrrbN3BSuQSygY1bQJBAGy9H36cW388K` | `TJ2cMsRDeboVQnnngaJQJ3iKTS9xDzyGXv` |
| Multicall | `TBoFgjwfvu5SvT3KMCQYXHQ97bnHAjrDq3` | `TPX1jdAu3qdGCZCWX1m75RtB2wgtKotuDC` |
| SunSwap V2 Factory | `TKWJdrQkqHisa1X8HUdHEfREvTzw4pMAaY` ("SunswapV2Factory", 2021) | `THomLGMLhAjMecQf9FQjbZ8a1RtwsZLrGE` |
| SunSwap V2 Router | `TNJVzGqKBWkJxJB5XYSqGAwUTV15U24pPq` ("UniswapV2Router02", redeployed Jan 2026) | `TEBh68n7RP5Vx9dYvebqAdhdp3geCzvXuT` |
| Referral ("RebateRelationship") | `TFqwpvHwonR3XMyCTcLUPK77f6giMQATgG` | `TFFwfXbpVpq5g9vdZH1cz85HTEZPMWa74g` |
Backend API: `api.sunpump.meme/pump-api/` (+ websocket `pump-ws`), plus a separate comment API.

Website flow [read from the sunpump.meme JS bundle, 2026-11-28]:
- **Create token** (3 steps):
  1. Upload the logo to their backend (`file/upload`) → get a `logoFileKey`.
  2. Build the transaction `createAndInitPurchase(name, symbol)`, `callValue` = 20 TRX mint fee + optional initial buy,
     `feeLimit` = 1,000 TRX. **Only name and symbol go on-chain.**
  3. POST `saveToken` with description, website, telegram, twitter, logoFileKey, **reCAPTCHA token** and the tx hash
     **before broadcasting**. If the backend save fails, the launch is aborted. Then broadcast.
  → All metadata (image, socials, description) lives **off-chain on their backend**.
- **Buy:** `purchaseToken(token, minOut)`, paid in TRX (`callValue`). **Sell:** one-time unlimited `approve` to the launchpad,
  then `saleToken(token, amount, minOut)`. After graduation, the same page trades through the SunSwap V2 router (approve router).
- Slippage default **2%** (presets 2/10/20%). Quick-buy presets 100/500/1,000/5,000 TRX; sell presets 25/50/75%.
- Wallets in the bundle: TronLink, WalletConnect, Ledger, OKX, Bitget, TokenPocket, Binance Wallet, Backpack, MetaMask, imToken.
- Backend features (`api.sunpump.meme/pump-api/`): search, ranking, **King of the Hill**, favorites, holders, trade
  history, websocket live feed, comments (separate API), report token, **referral invite codes + rewards paid**,
  campaigns/banners, home stats, **AI token launch** (`ai/tokenLaunch`), "sunAgent" red packets.

Architecture [chain]:
- **One contract holds every token's curve** (`virtualPools(token)`); there is no contract per token. This
  single address is the honeypot, and it can be paused (`pausePad`) and upgraded (`_setPendingImplementation`).
- **Graduation is permissioned:** `launchToDEX(token)` is called by a `launcher` role. It is not automatic in the
  user's transaction. Events `LaunchPending` → `TokenLaunched`.
- The owner can change fees at any time (`setPurchaseFee`, `setSaleFee`, `setMintFee`, `setMinTxFee`).
- **Quote is TRX only** (`purchaseToken(address,uint256)` payable; there is no quote-token parameter anywhere).
- Has a referral/rebate contract.

Live parameters [chain, raw values]:
- `TOKEN_SUPPLY` 1,000,000,000 (18 decimals); `TOTAL_SALE` 800M sold on the curve; `LAUNCH_THRESHOLD` 200M (kept for the LP).
- `VIRTUAL_TRX_RESERVE_AMOUNT` 35,000 TRX; `VIRTUAL_TOKEN_RESERVE_AMOUNT` 70M tokens; `LAUNCH_TRX_RESERVE` 138,000 TRX.
- `purchaseFee` = `saleFee` = 100 (**1%**, assuming a denominator of 10,000); `minTxFee` 0.01 TRX; `mintFee` **20 TRX**
  (cost to create a token); `LAUNCH_FEE` **3,000 TRX** (graduation fee).
- `maxPurachaseAmount` 0 (**no buy cap**); not paused; `tokenCount` **105,629** tokens created all-time.
- **Energy subsidy is already on:** `consume_user_resource_percent = 1`, `origin_energy_limit = 10M`, so **SunPump pays
  99% of users' energy**. The same goes for the SunSwap V2 router (1%). → **"Gasless trading" is NOT a
  differentiator against SunPump.** (Correction to the earlier plan.)

Activity [chain, TronGrid events]:
- The last 200 `TokenCreate` events span **about 31 days**, so **about 6–7 new tokens per day**.
- The last 200 buys span about 26h and the last 200 sells about 26h, so **about 185 buys and 180 sells per day**. Effectively dead.
- Contract source is **not** in github.com/sun-protocol, but Tronscan shows the proxy as verified (status 2).

---

## 2. Comparison of Grok's MVP plan with the on-chain facts

| Grok step | Reality | Verdict |
|---|---|---|
| Launch against hardcoded TSLAx/NVDAx/AAPLx | No float and no pool on Tron. Users can't get these tokens. Multiplier balances break naive curves. Issuer can pause. | **Not possible today.** Build quote-asset support generically and turn xStocks on once a SunSwap pool exists. |
| Simple bonding curve | Fine. | OK |
| 2–3% tax into a reward pool | Doable (TRC-20 with transfer tax). But CEXs and routers break on fee-on-transfer tokens, and **paying holders from a tax is the most security-like feature** (StonkFun's ToS works hard to deny it). | Defer, or make it opt-in per token with the creator disclosing it. |
| Manual "Claim xStock" button | We would have to acquire xStocks, but there's no Tron market. xStocks are **not available to US persons**, and minting/redeeming requires Backed's whitelist. Paying out tokenized stock is close to distributing securities. | **Drop for v1.** |
| Graduate → SunSwap pool + LP burn | Matches SunPump. Choose V2 (simple, the curve and pair formula match). | OK |
| Ugly but usable frontend | Fine. Website + wallet connect only (no Telegram, per decision). | OK |

---

## 2b. Tron fee facts [chain, `wallet/getchainparameters` + `getcontractinfo`, 2026-11-28]

- **Energy price: 100 sun** (0.0001 TRX) per energy unit. Cut from 210 by Proposal #104, Aug 2025.
- Free bandwidth: **600 per account per day**. Max `fee_limit`: 15,000 TRX.
- **Dynamic energy is ON:** threshold 5B, **max factor 3.4×**. Busy contracts pay up to 4.4× base energy.
  - **USDT is at the max factor (34000).** A USDT `transfer` costs **64,285 energy** (49,635 of that is the penalty),
    about **6.4 TRX** at 100 sun.
  - SunPump launchpad and SunSwap router currently have factor 0.
- TVM supports the Shanghai and Cancun upgrades (allowTvmShangHai = allowTvmCancun = 1).
- **What this means for a USDT-priced curve:** every buy or sell moves USDT, about 64k energy, on top of our own
  contract logic. A **USDT trade costs roughly 2× the energy of a TRX trade.** Whoever pays the energy (us or the
  user), a USDT trade costs about 6–10 TRX. With a 1% fee, a USDT trade has to be roughly **600–1,000 TRX or larger**
  for the fee to cover its energy if we pay for it. Options: stake TRX for energy (cost becomes the opportunity cost
  of the staked TRX), rent energy, a minimum trade size, or let users pay. **Must model this before promising a "gasless USDT" experience.**

## 2a. Can we be just an interface, like TEBFun ("the bull")?

TEBFun writes **no curve contracts**. It is a website on **Raydium LaunchLab**, a shared, permissionless launchpad
program where any site registers a **platform config** and earns its own platform fee (TEBFun 0.5%) on every curve trade,
enforced on-chain. That is why "interface only" makes money on Solana.

**Tron has no LaunchLab equivalent.** The only shared curve engine is SunPump, and [chain]:
- `purchaseToken(token, minOut)` / `saleToken(...)` have **no platform-fee or referrer parameter**. An interface can't
  take a cut on-chain.
- Referral = `RebateRelationship.setInviter(inviter)` (`TFqwpvHwonR3XMyCTcLUPK77f6giMQATgG`), a one-time on-chain bind of
  wallet → inviter. Rewards are **calculated and paid off-chain by SunPump**: **10–20% of the fee** (tiered, default 10%),
  only on curve trades (not after graduation), airdropped every two weeks once ≥100 TRX. [docs: sunio.zendesk]
  → An interface earns **0.1–0.2% of curve volume, at Sun's discretion**, on a platform doing about 185 buys/day.
- A wrapper contract that adds our own fee would make *our* contract the one the transaction calls first, so **SunPump's 99% energy
  subsidy is lost** (we pay energy), and it's still TRX-only.
- Sun controls fees, pause and upgrades, and could cut referrals at any time.

**Verdict:** "SunPump interface" = fast (weeks), no contract risk, the legally lightest option (pure front end like
TEBFun), but **TRX-only, tiny revenue, and nothing SunPump doesn't already do.** Good as a **phase-0 demand test** at most.
Anything that differentiates (USDT/xStocks pairs, permissionless graduation, V3 fee locker, our fee) **needs our own
contracts**: in effect, we build the "LaunchLab of Tron".

**Curve model for our contracts:** constant product with virtual reserves (the pump.fun / SunPump / LaunchLab "type 0"
curve): price = (vQuote + quoteIn) / (vToken − tokensOut). Proven, simple to audit, and the graduation price matches a
constant-product pool exactly. SunPump's live parameters (§1) are the reference point.

## 2b-2. How others pay for transaction fees [chain: real transaction receipts, 2026-11-28]

| Who | Model | Measured |
|---|---|---|
| **SunPump** | Contract set to user-pays 1%; deployer `TU3rMHyWHzeEJBReWLzHko728hbz6MtfNg` has **about 2.0B energy/day** staked or delegated (**about 207M TRX** worth) | Trade = 48–55k energy; SunPump covers about 99%; the user burns about 0.05 TRX of energy + about 0.35 TRX bandwidth if out of free bandwidth |
| **SunSwap V2 router** | Same 1% setting, same Sun-sized staking | USDT↔TRX swap = **about 167–191k energy (about 17–19 TRX if burned)**; Sun pays 99%, the user about 0.17 TRX |
| Bots / pro traders | Stake their own energy and call their own router contracts (seen: `TKzxdSv2…`, `TNjbTbdR…`) | Pay 100% from their own stake, 0 TRX burned |
| GasFree (Tron/Tether) + wallets (NOW, Guarda) | A sponsor pays TRX; the user is charged a **flat USDT fee (about $1 per transfer, about $2 activation)** | [3rd] |
| Solana / BNB launchpads | User pays network gas; no subsidy needed (fees are cents) | — |

Staking math (live): **1 staked TRX ≈ 9.67 energy/day.** Covering one TRX-curve trade per day ≈ 5.7k TRX staked;
one USDT trade per day ≈ 6.6k–17k TRX staked. Burning instead: about 5.5 TRX per TRX-curve trade, about 6.4+ TRX per USDT move.
→ **SunPump's "free trades" are paid for with Justin Sun's staked TRX. That is a moat we can't match by staking.**

Our options:
1. **User pays** (`consume_user_resource_percent = 100`): cheapest for us, but users need TRX and it's worse UX than SunPump.
2. **Rent energy** (rental markets delegate energy to our deployer for a set time) and keep a partial subsidy capped by
   `origin_energy_limit`. Pay for it from the 1% fee. [unverified: current rental prices]
3. **GasFree-style:** take a fixed fee in the quote asset (e.g. about 1 USDT) inside the trade to cover energy, and say so in the UI.
4. A mix: subsidize small trades up to an energy budget per day, then fall back to the user paying.
Plus: **make our contracts cheaper to run** (SunPump uses about 55k energy per trade; aim lower) and set a minimum trade size.

## 2b-3. Routing + cost model [chain + 3rd, 2026-11-28]

**Routing to V3 pools: yes.**
- Smart Exchange Router `TCFNp179Lg46D16zKoumd4Poa2WFFdtqYj` routes across V1/V2/**V3**/PSM/SunCurve (official README).
  It is set to **user pays 99%**.
- **Universal Router `TQqgNg13s2DjvXhW1ky4v6TsR8wZGvb7Y4` routes V2/V3/V4/Curve and is set to user pays 1%, so Sun pays
  99%** (Nile: `TLmHD2TJoGVEMkGiE1JzSwd6CEPa8jXumJ`). → Graduated tokens in a SunSwap V3 pool are tradable on sun.io
  **with Sun's energy subsidy** when swaps go through the Universal Router. The V3 + locked-NFT graduation plan holds up.
- The subsidy only applies to the contract the user's transaction calls first. **If our contract calls Sun's router
  internally, Sun's subsidy doesn't apply.**

**Energy rental prices** (third-party snapshots, Nov 10–13 2026): TronSave about 65 sun/energy for 15 min, about 67 for 1h, about 41/day
for 30 days (36 at ≥50M energy); JustLend about 62 sun per energy per day; TronRental 1h about 18–21 sun incl. fee (one forum
post). Burning costs 100 sun. **Working assumption: about 40 sun with 30-day rentals.**

**TRX price:** $0.2995 (from SunSwap V2 USDT/WTRX pool reserves on-chain, `TFGDbUyP8xez44C76fin3bn3Ss6jugoUwJ`).

**Cost per curve trade** (energy: TRX curve ≈ 55k, measured on SunPump; USDT curve ≈ 120k = 55k + 64k for the USDT transfer, *estimated*):
| | Burn (100 sun) | Rent (about 40 sun) | Trade size where a 1% fee covers it (rented) |
|---|---|---|---|
| TRX-priced curve | 5.5 TRX ≈ **$1.65** | 2.2 TRX ≈ **$0.66** | about **$66** |
| USDT-priced curve | 12 TRX ≈ **$3.60** | 4.8 TRX ≈ **$1.44** | about **$144** |
Solana comparison: a few cents at most. **Tron memecoin trading is structurally expensive.** SunPump only feels cheap
because Sun's staked TRX pays.

**Conclusions:**
1. **The v1 curve should be priced in TRX** (half the energy of USDT). Show prices in USD in the UI.
2. "Pay with USDT" = two steps: USDT→TRX on Sun's Universal Router (**Sun pays the energy**), then buy on our curve. Can be one button
   that sends two transactions.
3. Energy policy: subsidize from rented energy up to a daily budget (`origin_energy_limit` cap), with a minimum trade
   size of about $20–50 subsidized; above budget, the user pays. Revisit when volume justifies staking.
4. Gas-optimize the curve contract hard: every 10k energy saved ≈ $0.12 per trade at rental prices.
5. USDT-priced curves (and xStocks later) become an "advanced" option where the user pays their own energy.

## 2c. Tron wallets for the website
- `@tronweb3/tronwallet-adapters` + `@tronweb3/tronwallet-adapter-react-hooks` / `-react-ui`. Adapters exist
  for TronLink, WalletConnect, TokenPocket, Bitget, OKX, Ledger, imToken (Trust, Bybit, Fox reported; verify).
  [docs: developers.tron.network/docs/tronwallet-adapter]
- SunPump's own bundle also includes Backpack, Binance Wallet and MetaMask links (MetaMask presumably through a Tron snap or for BTTC; verify).

## 2d. Front-running on Tron
- No independent data found. Justin Sun claims Tron has "no MEV mechanism" and blocks about 98% of front-running
  bots (an interested party). SRs don't sell priority. **Measure it ourselves:** scan SunSwap V2 pairs for
  buy-victim-sell patterns in the same block.

## 3. Tron technical checklist (each item to confirm on the Nile testnet)

- **VM:** TVM is Solidity-compatible; compile with tron-solc (e.g. 0.8.20, the same compiler Backed used, seen on chain).
  Addresses are base58 `T...` (hex with 0x41 prefix). Tooling: TronBox, or Foundry plus a TronWeb deploy script.
- **Fees:** Energy (computation) + Bandwidth (tx bytes). Each account gets about 600 free bandwidth per day.
  Callers must set `fee_limit`. **Failed transactions still burn energy.** [unverified: current energy price in sun]
- **Gasless trading, native:** a contract's deployer can set `consume_user_resource_percent` (0 = deployer pays
  all energy) up to `origin_energy_limit`. If we stake TRX for energy on the deployer account, users only spend
  bandwidth, which the free daily allowance covers. **Most important item to test.**
- **USDT quirks:** Tether can blacklist any address (including our curve). USDT `transfer` doesn't return bool
  on some chains; on Tron it does, but use a SafeERC20-style wrapper anyway.
- **Wallets (website):** TronLink (extension + app), TokenPocket, OKX, Bitget, Trust, Ledger, via
  `@tronweb3/tronwallet-adapters` (includes WalletConnect). [unverified: current package names and versions]
- **Graduation target:** SunSwap V2 factory and router. Read addresses from the sun-protocol GitHub and confirm on chain.
- **Indexing:** TronGrid event API (API key, rate limits) or our own node/indexer for the token board and charts.
- **Front-running:** 3s blocks, 27 super representatives. Sandwich bots exist on SunSwap. [unverified: how bad]
  Mitigations: per-wallet cap, max-slippage parameter, first-block delay.
- **Token metadata:** wallets and Tronscan show logo/name from Tronscan's token record (manual submission). Check whether this can be automated.

---

## 4. Sources
- Tronscan API (apilist.tronscanapi.com): xStocks deployer `TCq5ut4WNk9EWya4bAyeoCe7yEd7RRkExc`, TSLAx `TTfj39Vm7ATpNJMsfDUWYVzxK8mPPA4yYE`, NVDAx `TNMR6r9Z4cL7eWNrNQ4e4sm2XPhhifexZU`, AAPLx `TZ7nsyCuQq1cusCtex6V4qbzWcb3NbibAM`, SPYx `TKN6A3wSWHdZGanW5wBFkeFq2Yw3rhGqNz`, USDT `TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t`
- Raydium LaunchLab docs: https://docs.raydium.io/products/launchlab/platform-config
- Pump.fun fees: https://blofin.com/academy/education/pumpfun/pump-fun-fees-explained , https://www.theblock.co/post/347360
- StonkFun: https://www.blocmates.com/articles/what-is-stonkfun-heres-how-it-works , https://www.datawallet.com/crypto/stonk-fun-explained , https://docs.bitquery.io/docs/blockchain/Solana/stonkfun-api/
- Four.meme: https://cryptoslate.com/products/four-meme/
- Flap: https://www.rootdata.com/projects/detail/flap?k=MTMxOTg%3D
- SunPump: https://tronguide.pages.dev/ecosystem/sunpump/ , https://blog.mexc.com/what-is-sunpump-and-how-does-it-work/
- xStocks on Tron: https://www.theblock.co/post/367638

## 5. Our own POC contract on a local Tron node (2026-11-28)

`poc/contracts/CurveToken.sol` is a TRC-20 that is its own bonding curve (TRX-priced, constant product with virtual reserves:
vTrx 35,000 TRX / vTok 1.073B, so about 102.5k real TRX raised at 800M sold, matching SunPump's 138k final virtual reserve), 1% fee
accrued and claimed separately. Deployed with `node poc/run.js` to `tronbox/tre` (a local java-tron node, runs in Docker here).

| Action | Energy | Burn @100 sun | Rent @40 sun |
|---|---|---|---|
| Deploy token + curve | 792,487 | 79.3 TRX ($23.7) | 31.7 TRX ($9.5) |
| Buy, first-time holder | 101,661 | 10.2 TRX ($3.0) | 4.1 TRX ($1.2) |
| Buy, existing holder | **41,661** | 4.2 TRX ($1.25) | 1.7 TRX ($0.50) |
| Sell | **48,296** | 4.8 TRX ($1.45) | 1.9 TRX ($0.58) |
| claimFees | 12,110 | 1.2 TRX | 0.5 TRX |

- Normal buys and sells are **already at or below SunPump (48–55k)**.
- The first buy is expensive because it writes storage slots for the first time (zero → non-zero). Fix: start counters at non-zero in the constructor, so every buy costs about the same.
- **Deploying a full contract per token costs about $9.5–24.** Fix: deploy a minimal clone (EIP-1167) per token, about 10× cheaper, or one
  shared curve contract like SunPump's. Decide after measuring both.
- Local node notes: max `feeLimit` is 1,000 TRX; blocks are produced on demand. Energy counts match mainnet TVM; prices are applied separately.

## 6. Official TRON developer docs (developers.tron.network, read 2026-11-29)

**Network version:** java-tron **GreatVoyage-v4.8.2.4** (Oct 22 2026, mandatory). v4.8.2 "Pyrrho" (Jul 2026) brought TVM
**Ethereum Pectra + Osaka** compatibility: `CLZ`, **`P256VERIFY` (secp256r1, which allows passkey signature checks in contracts)**, rebuilt ModExp. [docs/announcements]

**TVM vs EVM points that affect us** [docs/tvm-vs-evm]:
- **80 ms CPU-time cap per transaction** (`getMaxCpuTimeOfOneTx`), regardless of energy, else `OUT_OF_TIME`. → **Graduation
  (create V3 pool + mint full-range position + lock NFT in one tx) must be measured against this.** Split into steps if needed.
- `PREVRANDAO`/`DIFFICULTY` = 0, so **no on-chain randomness** (matters for any lottery/reward feature).
- **CREATE2 address prefix is `0x41`, not `0xff`.** Any off-chain or on-chain address prediction (clones, V3 pool
  addresses) must use the TRON formula and SunSwap's own init-code hash.
- **No account nonce**; replay protection via TAPOS; **transactions expire 60 s after construction** by default. → SunPump's
  "sign → save metadata → broadcast" launch flow must finish within 60 s.
- Flat `energyPrice` (100 sun), no priority-fee market, so **a bot cannot pay more to jump the queue.** That's relevant to front-running.
- `SELFDESTRUCT` restricted (EIP-6780 style); don't use it for upgrades.
- **Contracts can stake and delegate natively** (Stake 2.0 opcodes `FREEZEBALANCEV2`, `DELEGATERESOURCE`…; unstake delay
  14 days). → **Design idea: the platform fee contract stakes its own accrued TRX for energy to fund the trading subsidy, so the subsidy pays for itself.**

**Energy facts** [docs/smart-contract-errors, paying-for-resources]:
- `SSTORE` 0→non-zero = **20,000 energy**; non-zero→non-zero = 5,000. Explains our first-buy cost (§5).
- USDT transfer to an address with 0 USDT ≈ **130,000 energy** (vs about 64k to an existing holder).
- Energy sharing: the deployer pays min(its configured share, `origin_energy_limit`, its available staked/delegated energy);
  **the caller always pays bandwidth** and any remainder.

**Wallets (official):** TronWallet Adapter (walletadapter.org) — `@tronweb3/tronwallet-adapter-react-hooks`,
`@tronweb3/tronwallet-abstract-adapter`, `@tronweb3/tronwallet-adapters`, plus `-react-ui`; WalletConnect via
`@tronweb3/walletconnect-tron` (WC v2). Officially recommended for multi-wallet DApps.

**Testnet TRX without a captcha:** **TronFAQBot** in the TRON developer Discord (discord.com/invite/hqKvyAM) or Telegram:
`!nile <address>`. Web faucets: nileex.io (Nile), shasta.tronex.io (Shasta). One request per 24h per wallet/IP.

**Tooling:** TronBox (Truffle-like), TronIDE; OpenZeppelin Contracts for TRON; TronStation (live resource-price calculator).
