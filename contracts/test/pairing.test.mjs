// Pairing: curves priced in a TRC-20 quote token (stands in for JST/SUN/HTX). Trades, fees, holder rewards, burns,
// graduation liquidity and post-graduation fees all in the quote token. The router: pay with TRX/USDT/any coin,
// sell into any coin, multi-hop through the USDT hub (TRX -> USDT -> BTC), rewards in another coin, trading after
// graduation through the locked pool.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { compile, tronWeb, deploy, send } from '../scripts/lib.mjs';

const require = createRequire(import.meta.url);
const V3F = require('@uniswap/v3-core/artifacts/contracts/UniswapV3Factory.sol/UniswapV3Factory.json');
const V3P = require('@uniswap/v3-core/artifacts/contracts/UniswapV3Pool.sol/UniswapV3Pool.json');
const NODE = process.env.TRON_NODE || 'http://127.0.0.1:9090';
const SUN = 1_000_000n;
const E18 = 10n ** 18n;
const ZERO = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb';
const BURN = 'T9yD14Nj9j7xAB4dbGeiX9h8upfCg3PBbY';
const deadline = () => Math.floor(Date.now() / 1000) + 600;
const big = (v) => BigInt(v.toString());
const MAX = (2n ** 255n).toString();

let A, owner, alice, bob, carol, treasury, factoryAddr, wtrxAddr, jstAddr, usdtAddr, btcAddr, padAddr, migAddr, routerAddr, vaultAddr, helperAddr, lhAddr;
const energy = [];
const addr = (tw) => tw.defaultAddress.base58;
const pad = (tw) => tw.contract(A.TestLaunchpad.abi, padAddr);
const jst = (tw) => tw.contract(A.TestToken.abi, jstAddr);
const tok = (tw, a) => tw.contract(A.PandexRewardToken.abi, a);
const jstBal = async (who) => big(await (await jst(owner)).balanceOf(who).call());
const tokBal = async (t, who) => big(await (await tok(owner, t)).balanceOf(who).call());
function createdToken(tw, r) {
  const topic = tw.sha3('TokenCreated(address,address,string,string,bytes32)').slice(2);
  return tw.address.fromHex('41' + r.log.find((l) => l.topics[0] === topic).topics[1].slice(24));
}
const hasEvent = (tw, r, sig) => (r.log ?? []).some((l) => l.topics[0] === tw.sha3(sig).slice(2));

const router = (tw) => tw.contract(A.PandexRouter.abi, routerAddr);
const erc = (tw, a) => tw.contract(A.TestToken.abi, a);
const bal = async (t, who) => big(await (await erc(owner, t)).balanceOf(who).call());

async function launchPaired(tw, name, { recipients = [], bps = [], burnBps = 0, holderBps = 0, minHold = 0n, quoteIn = 0n, lock = false, quote = null, rewardToken = null } = {}) {
  const q = quote ?? jstAddr;
  const r = await send(tw, await pad(tw), 'createTokenPaired',
    [name, name.slice(0, 6).toUpperCase(), '0x' + '44'.repeat(32), recipients, bps, burnBps, holderBps, rewardToken ?? q, minHold.toString(), q, quoteIn.toString(), 0, deadline(), lock],
    { callValue: Number(20n * SUN) });
  energy.push([`createTokenPaired (${holderBps ? 'rewards' : 'standard'})`, r.receipt.energy_usage_total]);
  return createdToken(tw, r);
}

before(async () => {
  A = compile();
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  [owner, alice, bob, carol] = keys.slice(0, 4).map((k) => tronWeb(NODE, k));
  treasury = addr(tronWeb(NODE, keys[8]));

  factoryAddr = (await deploy(owner, { abi: V3F.abi, bytecode: V3F.bytecode.replace(/^0x/, '') }, [])).address;
  wtrxAddr = (await deploy(owner, A.WTRX9, [])).address;
  jstAddr = (await deploy(owner, A.TestToken, [])).address;  // 6 decimals, "JST"  (routes to WTRX)
  usdtAddr = (await deploy(owner, A.TestToken, [])).address; // 6 decimals, "USDT" (the second hub)
  btcAddr = (await deploy(owner, A.TestToken, [])).address;  // 6 decimals, "BTC"  (liquidity only vs USDT, like TRON's BTC)
  helperAddr = (await deploy(owner, A.V3SwapHelper, [])).address;
  lhAddr = (await deploy(owner, A.V3LiquidityHelper, [])).address;
  const w = await owner.contract(A.WTRX9.abi, wtrxAddr);
  await send(owner, w, 'deposit', [], { callValue: Number(100_000n * SUN) });
  await send(owner, w, 'approve', [lhAddr, MAX]);
  for (const t of [jstAddr, usdtAddr, btcAddr]) {
    await send(owner, await erc(owner, t), 'mint', [addr(owner), (100_000_000n * SUN).toString()]);
    await send(owner, await erc(owner, t), 'approve', [lhAddr, MAX]);
  }
  // prices: 0.3 JST per TRX, 0.3 USDT per TRX, 0.01 BTC per USDT
  await mkPool(jstAddr, wtrxAddr, 3000, 0.3, 20_000_000_000n);
  await mkPool(usdtAddr, wtrxAddr, 500, 0.3, 20_000_000_000n);
  await mkPool(btcAddr, usdtAddr, 3000, 0.01, 2_000_000_000n);

  vaultAddr = (await deploy(owner, A.PandexRewards, [addr(owner)])).address;
  const rfac = (await deploy(owner, A.PandexRewardTokenFactory, [])).address;
  padAddr = (await deploy(owner, A.TestLaunchpad, [treasury, (1_000n * SUN).toString(), (1_073_000_000n * E18).toString(), 100, 50, (20n * SUN).toString(), (10n * SUN).toString(), rfac, vaultAddr], { userFeePercentage: 1 })).address;
  migAddr = (await deploy(owner, A.PandexV3Migrator, [padAddr, factoryAddr, wtrxAddr, treasury])).address;
  routerAddr = (await deploy(owner, A.PandexRouter, [factoryAddr, ZERO, wtrxAddr, usdtAddr, padAddr, 10000])).address;
  const ro = await router(owner);
  await send(owner, ro, 'setRoute', [jstAddr, 1, 3000, wtrxAddr]);
  await send(owner, ro, 'setRoute', [usdtAddr, 1, 500, wtrxAddr]);
  await send(owner, ro, 'setRoute', [btcAddr, 1, 3000, usdtAddr]);
  await send(owner, ro, 'setSwapFee', [50, treasury]); // 0.5% on Swap-page swaps
  const v = await owner.contract(A.PandexRewards.abi, vaultAddr);
  await send(owner, v, 'setLaunchpad', [padAddr]);
  await send(owner, v, 'setRouter', [routerAddr]);
  await send(owner, ro, 'setFeeExempt', [vaultAddr, true]); // holders' conversions are not charged
  for (const t of [jstAddr, usdtAddr, btcAddr]) await send(owner, v, 'allowRewardToken', [t, true]);
  const po = await pad(owner);
  await send(owner, po, 'setMigrator', [migAddr]);
  await send(owner, po, 'setRouter', [routerAddr]);
  // virtual reserves worth the 1,000 TRX of a TRX curve: 300 JST, 3 BTC
  await send(owner, po, 'setQuote', [jstAddr, (300n * SUN).toString()]);
  await send(owner, po, 'setQuote', [btcAddr, (3n * SUN).toString()]);
  for (const tw of [alice, bob, carol]) {
    for (const t of [jstAddr, usdtAddr]) {
      await send(owner, await erc(owner, t), 'mint', [addr(tw), (5_000n * SUN).toString()]);
      await send(tw, await erc(tw, t), 'approve', [padAddr, MAX]);
      await send(tw, await erc(tw, t), 'approve', [routerAddr, MAX]);
    }
  }
});

/** V3 pool a/b where 1 b buys `price` a (e.g. 0.3 JST per TRX), full-range liquidity from the owner. */
async function mkPool(a, b, fee, price, liquidity) {
  const f = await owner.contract(V3F.abi, factoryAddr);
  await send(owner, f, 'createPool', [a, b, fee]);
  const poolAddr = owner.address.fromHex(await f.getPool(a, b, fee).call());
  const pool = await owner.contract(V3P.abi, poolAddr);
  const aIs0 = owner.address.fromHex(await pool.token0().call()) === a;
  await send(owner, pool, 'initialize', [BigInt(Math.floor(Math.sqrt(aIs0 ? 1 / price : price) * 2 ** 96)).toString()]);
  await send(owner, await owner.contract(A.V3LiquidityHelper.abi, lhAddr), 'addFullRange', [poolAddr, liquidity.toString()]);
  return poolAddr;
}

test('only allowlisted quotes; launch fee in TRX, first buy in the quote token', async () => {
  const po = await pad(alice);
  await assert.rejects(send(alice, po, 'createTokenPaired', ['Bad', 'BAD', '0x' + '44'.repeat(32), [], [], 0, 0, ZERO, 0, wtrxAddr, 0, 0, deadline(), false], { callValue: Number(20n * SUN) }), /quote not allowed|REVERT/);
  const j0 = await jstBal(addr(alice));
  const token = await launchPaired(alice, 'Jst Panda', { quoteIn: 50n * SUN });
  assert.equal(alice.address.fromHex(await po.quoteOf(token).call()), jstAddr);
  assert.equal(j0 - (await jstBal(addr(alice))), 50n * SUN, 'first buy paid in JST');
  assert.ok((await tokBal(token, addr(alice))) > 0n);
  const c = await po.curves(token).call();
  assert.equal(big(c.realTrx), 50n * SUN - (50n * SUN) / 100n, 'curve holds JST net of the 1% fee');
});

test('trading in the quote token: buyWithQuote, sell pays JST, TRX buy is refused, protocol fees in JST', async () => {
  const token = await launchPaired(alice, 'Trade Panda');
  const pb = await pad(bob);
  await assert.rejects(send(bob, pb, 'buy', [token, 0, deadline()], { callValue: Number(10n * SUN) }), /paired|REVERT/);
  let r = await send(bob, pb, 'buyWithQuote', [token, (100n * SUN).toString(), 0, deadline()]);
  energy.push(['buyWithQuote (first)', r.receipt.energy_usage_total]);
  const held = await tokBal(token, addr(bob));
  const j0 = await jstBal(addr(bob));
  r = await send(bob, pb, 'sell', [token, (held / 2n).toString(), 0, deadline()]);
  energy.push(['sell (paired)', r.receipt.energy_usage_total]);
  assert.ok((await jstBal(addr(bob))) > j0, 'sale paid in JST');
  const fees = big(await pb.protocolFeesToken(jstAddr).call());
  assert.ok(fees > 0n);
  const t0 = await jstBal(treasury);
  await send(bob, pb, 'claimProtocolFeesToken', [jstAddr]);
  assert.equal((await jstBal(treasury)) - t0, fees, 'treasury receives JST');
});

test('distribution in JST: wallets paid, holders claim JST, burn buys back on the curve', async () => {
  const token = await launchPaired(alice, 'Split Panda', { recipients: [addr(carol)], bps: [5000], burnBps: 2000, holderBps: 3000, minHold: 1_000n * E18 });
  const pb = await pad(bob);
  await send(bob, pb, 'buyWithQuote', [token, (300n * SUN).toString(), 0, deadline()]);
  const c0 = await jstBal(addr(carol));
  const burned0 = await tokBal(token, BURN);
  const r = await send(bob, pb, 'distributeCreatorFees', [token]);
  energy.push(['distribute (paired, wallet+burn+holders)', r.receipt.energy_usage_total]);
  assert.ok((await jstBal(addr(carol))) > c0, 'fee wallet paid in JST');
  assert.ok((await tokBal(token, BURN)) > burned0, 'burn bought tokens with JST');
  assert.ok(hasEvent(bob, r, 'HolderRewardsFunded(address,uint256)'));
  const t = await tok(bob, token);
  const claim = big(await t.claimable(addr(bob)).call());
  assert.ok(claim > 0n);
  const b0 = await jstBal(addr(bob));
  await send(bob, t, 'claim', []);
  assert.equal((await jstBal(addr(bob))) - b0, claim, 'holder rewards paid in JST');
});

test('router: pay with TRX (TRX -> JST -> curve) and with USDT (USDT -> TRX -> JST -> curve)', async () => {
  const token = await launchPaired(alice, 'Route Jst');
  const r = await router(carol);
  const qOut = big(await r.quote(ZERO, jstAddr, (100n * SUN).toString()).call());
  assert.ok(qOut > 29n * SUN && qOut < 30n * SUN, `~0.3 JST per TRX minus pool fee: ${qOut}`);
  let tx = await send(carol, r, 'buy', [token, ZERO, 0, 1, deadline()], { callValue: Number(100n * SUN) });
  energy.push(['router buy: TRX -> JST -> curve', tx.receipt.energy_usage_total]);
  const afterTrx = await tokBal(token, addr(carol));
  assert.ok(afterTrx > 0n);
  const u0 = await bal(usdtAddr, addr(carol));
  tx = await send(carol, r, 'buy', [token, usdtAddr, (30n * SUN).toString(), 1, deadline()]);
  energy.push(['router buy: USDT -> TRX -> JST -> curve', tx.receipt.energy_usage_total]);
  assert.equal(u0 - (await bal(usdtAddr, addr(carol))), 30n * SUN, 'paid 30 USDT');
  assert.ok((await tokBal(token, addr(carol))) > afterTrx, 'more tokens');
  for (const t of [jstAddr, usdtAddr, wtrxAddr]) assert.equal(await bal(t, routerAddr), 0n, 'router keeps nothing');
  assert.equal(big(await carol.trx.getBalance(routerAddr)), 0n);
});

test('router: BTC-paired curve (liquidity only vs USDT): pay with TRX goes TRX -> USDT -> BTC -> curve', async () => {
  const token = await launchPaired(alice, 'Btc Panda', { quote: btcAddr });
  const r = await router(bob);
  const p = (await r.path(ZERO, btcAddr).call()).map((x) => bob.address.fromHex(x));
  assert.deepEqual(p, [wtrxAddr, usdtAddr, btcAddr], 'two hops through the USDT hub');
  const est = big(await r.quote(ZERO, btcAddr, (1_000n * SUN).toString()).call());
  assert.ok(est > 29n * SUN / 10n && est < 31n * SUN / 10n, `1,000 TRX ~ 300 USDT ~ 3 BTC: ${est}`);
  const tx = await send(bob, r, 'buy', [token, ZERO, 0, 1, deadline()], { callValue: Number(1_000n * SUN) });
  energy.push(['router buy: TRX -> USDT -> BTC -> curve', tx.receipt.energy_usage_total]);
  const c = await (await pad(bob)).curves(token).call();
  assert.ok(big(c.realTrx) > 28n * SUN / 10n, 'curve holds ~3 BTC');
  assert.ok((await tokBal(token, addr(bob))) > 0n);
});

test('router: sell for TRX or USDT before graduation, no approve; only the router may sell for others', async () => {
  const token = await launchPaired(alice, 'Sell Jst');
  const r = await router(bob);
  await send(bob, r, 'buy', [token, ZERO, 0, 1, deadline()], { callValue: Number(300n * SUN) });
  const held = await tokBal(token, addr(bob));
  const trx0 = big(await bob.trx.getBalance(addr(bob)));
  let tx = await send(bob, r, 'sell', [token, (held / 3n).toString(), ZERO, 1, deadline()]);
  energy.push(['router sell: curve -> JST -> TRX', tx.receipt.energy_usage_total]);
  const gotTrx = big(await bob.trx.getBalance(addr(bob))) + BigInt(tx.fee ?? 0) - trx0;
  assert.ok(gotTrx > 80n * SUN, `~100 TRX back minus fees: ${gotTrx}`);
  const u0 = await bal(usdtAddr, addr(bob));
  tx = await send(bob, r, 'sell', [token, (held / 3n).toString(), usdtAddr, 1, deadline()]);
  energy.push(['router sell: curve -> JST -> TRX -> USDT', tx.receipt.energy_usage_total]);
  assert.ok((await bal(usdtAddr, addr(bob))) - u0 > 24n * SUN, 'about 30 USDT back');
  await assert.rejects(send(carol, await pad(carol), 'sellFor', [token, addr(bob), '1', 0, deadline()]), /router|REVERT/, 'nobody else can sell for bob');
  await assert.rejects(send(owner, await pad(owner), 'setRouter', [addr(carol)]), /router locked|REVERT/, 'router is set once');
  await assert.rejects(send(bob, r, 'sell', [token, (held / 3n).toString(), ZERO, (10_000n * SUN).toString(), deadline()]), /slippage|REVERT/);
});

test('rewards in another coin: JST-paired token pays holders in BTC (JST -> TRX -> USDT -> BTC) and another in TRX', async () => {
  const token = await launchPaired(alice, 'Btc Rewards', { holderBps: 10000, rewardToken: btcAddr });
  await send(bob, await pad(bob), 'buyWithQuote', [token, (500n * SUN).toString(), 0, deadline()]);
  await send(bob, await pad(bob), 'distributeCreatorFees', [token]);
  const v = await owner.contract(A.PandexRewards.abi, vaultAddr);
  const pot = big(await v.pot(token).call());
  assert.ok(pot > 0n, 'JST waits in the vault');
  assert.equal(owner.address.fromHex(await v.potCoin(token).call()), jstAddr);
  const qc = await v.quoteConvert(token).call();
  const est = big(qc.rewardOut ?? qc[1]);
  let tx = await send(owner, v, 'convert', [token, ((est * 95n) / 100n).toString()]);
  energy.push(['vault convert JST -> TRX -> USDT -> BTC', tx.receipt.energy_usage_total]);
  const t = await tok(bob, token);
  const claim = big(await t.claimable(addr(bob)).call());
  assert.ok(claim > (est * 95n) / 100n && claim <= est, `claimable ${claim} BTC units ~ ${est}`);
  const b0 = await bal(btcAddr, addr(bob));
  await send(bob, t, 'claim', []);
  assert.equal((await bal(btcAddr, addr(bob))) - b0, claim, 'paid in BTC');

  const t2 = await launchPaired(alice, 'Trx Rewards', { holderBps: 10000, rewardToken: ZERO });
  await send(bob, await pad(bob), 'buyWithQuote', [t2, (500n * SUN).toString(), 0, deadline()]);
  await send(bob, await pad(bob), 'distributeCreatorFees', [t2]);
  tx = await send(owner, v, 'convert', [t2, 1]);
  energy.push(['vault convert JST -> TRX (TRX rewards)', tx.receipt.energy_usage_total]);
  assert.ok(big(await (await tok(bob, t2)).claimable(addr(bob)).call()) > 0n, 'TRX rewards claimable');
  await assert.rejects(launchPaired(alice, 'Bad Rewards', { holderBps: 5000, rewardToken: addr(carol) }), /reward token|REVERT/);
});

test('graduation into a TOKEN/JST pool; DEX fees in JST to treasury + creator pot; burns buy on the pool', async () => {
  const token = await launchPaired(alice, 'Grad Jst', { burnBps: 10000 });
  const pb = await pad(bob);
  await send(owner, await jst(owner), 'mint', [addr(bob), (3_000n * SUN).toString()]);
  await send(bob, pb, 'buyWithQuote', [token, (2_000n * SUN).toString(), 0, deadline()]); // fills the curve
  const c = await pb.curves(token).call();
  assert.equal(c.complete, true);
  const r = await send(bob, pb, 'graduate', [token]);
  energy.push(['graduate (paired, create pool + mint)', r.receipt.energy_usage_total]);
  const m = await bob.contract(A.PandexV3Migrator.abi, migAddr);
  const pos = await m.positions(token).call();
  assert.equal(bob.address.fromHex(pos.quote), jstAddr, 'pool is TOKEN/JST');
  const poolAddr = bob.address.fromHex(pos.pool);
  assert.ok((await jstBal(poolAddr)) > 800n * SUN, 'curve JST (~879) became pool liquidity');

  // someone trades on the pool: buy with JST via the helper (fees accrue in JST on that side)
  const pool = await bob.contract(V3P.abi, poolAddr);
  const jstIs0 = bob.address.fromHex(await pool.token0().call()) === jstAddr;
  await send(bob, await jst(bob), 'approve', [helperAddr, MAX]);
  await send(bob, await bob.contract(A.V3SwapHelper.abi, helperAddr), 'swapExactIn', [poolAddr, jstIs0, (500n * SUN).toString()]);
  const t0 = await jstBal(treasury);
  const pot0 = big(await pb.creatorPot(token).call());
  await send(bob, m, 'collectFees', [token]);
  assert.ok((await jstBal(treasury)) > t0, 'treasury got JST fees');
  assert.ok(big(await pb.creatorPot(token).call()) > pot0, 'creator pot got JST fees');

  // trading after graduation through the router: TRX -> JST -> token on the locked pool, then token -> JST -> USDT
  const rt = await router(carol);
  const p = (await rt.path(ZERO, token).call()).map((x) => carol.address.fromHex(x));
  assert.deepEqual(p, [wtrxAddr, jstAddr, token], 'graduated token routes through its pool');
  const t0c = await tokBal(token, addr(carol));
  let tx = await send(carol, rt, 'buy', [token, ZERO, 0, 1, deadline()], { callValue: Number(200n * SUN) });
  energy.push(['router buy after graduation: TRX -> JST -> pool', tx.receipt.energy_usage_total]);
  const boughtPost = (await tokBal(token, addr(carol))) - t0c;
  assert.ok(boughtPost > 0n, 'bought on the pool');
  await send(carol, await tok(carol, token), 'approve', [routerAddr, MAX]);
  const u0 = await bal(usdtAddr, addr(carol));
  tx = await send(carol, rt, 'sell', [token, boughtPost.toString(), usdtAddr, 1, deadline()]);
  energy.push(['router sell after graduation: pool -> JST -> TRX -> USDT', tx.receipt.energy_usage_total]);
  assert.ok((await bal(usdtAddr, addr(carol))) > u0, 'sold for USDT');

  const burned0 = await tokBal(token, BURN);
  const d = await send(bob, pb, 'distributeCreatorFees', [token]); // 100% burn: buys on the TOKEN/JST pool
  assert.ok(hasEvent(bob, d, 'BuybackBurn(address,uint256,uint256)'));
  assert.ok((await tokBal(token, BURN)) > burned0, 'post-graduation buyback burned tokens');
});

test('swap page: 0.5% platform fee on the input to the treasury, capped at 1%; buys/sells and the vault pay none', async () => {
  const r = await router(carol);
  const t0 = big(await carol.trx.getBalance(treasury));
  const q = await r.quoteSwap(ZERO, usdtAddr, (100n * SUN).toString(), addr(carol)).call();
  const est = big(q.out ?? q[0]), fee = big(q.fee ?? q[1]);
  assert.equal(fee, SUN / 2n, '0.5 TRX fee on 100 TRX');
  const u0 = await bal(usdtAddr, addr(carol));
  const tx = await send(carol, r, 'swap', [ZERO, usdtAddr, 0, ((est * 98n) / 100n).toString(), addr(carol), deadline()], { callValue: Number(100n * SUN) });
  energy.push(['router swap 100 TRX -> USDT (with fee)', tx.receipt.energy_usage_total]);
  assert.equal(big(await carol.trx.getBalance(treasury)) - t0, SUN / 2n, 'treasury got 0.5 TRX');
  const got = (await bal(usdtAddr, addr(carol))) - u0;
  assert.ok(got > (est * 99n) / 100n && got <= est, `received ${got} vs quote ${est}`);
  // token -> token: fee in the input token
  const tu0 = await bal(usdtAddr, treasury);
  await send(carol, r, 'swap', [usdtAddr, btcAddr, (20n * SUN).toString(), 1, addr(carol), deadline()]);
  assert.equal((await bal(usdtAddr, treasury)) - tu0, (20n * SUN) / 200n, '0.1 USDT fee on 20 USDT');
  await assert.rejects(send(owner, await router(owner), 'setSwapFee', [101, treasury]), /1%|REVERT/, 'cap 1%');
  await assert.rejects(send(carol, r, 'setSwapFee', [0, treasury]), /owner|REVERT/);
  assert.equal(await r.feeExempt(vaultAddr).call(), true);
});

test('TRX curves are untouched by pairing', async () => {
  const r = await send(alice, await pad(alice), 'createToken', ['Trx Panda', 'TRXP', '0x' + '33'.repeat(32), [], [], 0, 0, ZERO, 0, 0, deadline()], { callValue: Number(30n * SUN) });
  const token = createdToken(alice, r);
  const po = await pad(alice);
  assert.equal(alice.address.fromHex(await po.quoteOf(token).call()), ZERO);
  await assert.rejects(send(bob, await pad(bob), 'buyWithQuote', [token, (10n * SUN).toString(), 0, deadline()]), /not paired|REVERT/);
  await send(bob, await pad(bob), 'buy', [token, 0, deadline()], { callValue: Number(10n * SUN) });
});

test('energy report', () => {
  console.log('  Energy per action (local TVM):');
  for (const [k, v] of energy) console.log('    ' + k.padEnd(44) + String(v).padStart(10));
});
