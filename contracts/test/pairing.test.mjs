// Pairing: curves priced in a TRC-20 quote token (stands in for JST/SUN/HTX). Trades, fees, holder rewards, burns,
// graduation liquidity and post-graduation fees all in the quote token; buying with TRX through the zap.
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

let A, owner, alice, bob, carol, treasury, factoryAddr, wtrxAddr, jstAddr, padAddr, migAddr, zapAddr, helperAddr;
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

async function launchPaired(tw, name, { recipients = [], bps = [], burnBps = 0, holderBps = 0, minHold = 0n, quoteIn = 0n, lock = false } = {}) {
  const r = await send(tw, await pad(tw), 'createTokenPaired',
    [name, name.slice(0, 6).toUpperCase(), '0x' + '44'.repeat(32), recipients, bps, burnBps, holderBps, minHold.toString(), jstAddr, quoteIn.toString(), 0, deadline(), lock],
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
  jstAddr = (await deploy(owner, A.TestToken, [])).address; // 6 decimals, "JST"
  helperAddr = (await deploy(owner, A.V3SwapHelper, [])).address;
  // JST/WTRX 0.3% pool at 0.3 JST per TRX, deep liquidity (for the TRX zap)
  const f = await owner.contract(V3F.abi, factoryAddr);
  await send(owner, f, 'createPool', [jstAddr, wtrxAddr, 3000]);
  const poolAddr = owner.address.fromHex(await f.getPool(jstAddr, wtrxAddr, 3000).call());
  const pool = await owner.contract(V3P.abi, poolAddr);
  const jstIs0 = owner.address.fromHex(await pool.token0().call()) === jstAddr;
  await send(owner, pool, 'initialize', [BigInt(Math.floor(Math.sqrt(jstIs0 ? 1 / 0.3 : 0.3) * 2 ** 96)).toString()]);
  const lh = (await deploy(owner, A.V3LiquidityHelper, [])).address;
  const j = await jst(owner);
  await send(owner, j, 'mint', [addr(owner), (10_000_000n * SUN).toString()]);
  await send(owner, j, 'approve', [lh, MAX]);
  const w = await owner.contract(A.WTRX9.abi, wtrxAddr);
  await send(owner, w, 'deposit', [], { callValue: Number(100_000n * SUN) });
  await send(owner, w, 'approve', [lh, MAX]);
  await send(owner, await owner.contract(A.V3LiquidityHelper.abi, lh), 'addFullRange', [poolAddr, (20_000_000_000n).toString()]);

  const vault = (await deploy(owner, A.PandexRewards, [factoryAddr, ZERO, wtrxAddr, addr(owner)])).address;
  const rfac = (await deploy(owner, A.PandexRewardTokenFactory, [])).address;
  padAddr = (await deploy(owner, A.TestLaunchpad, [treasury, (1_000n * SUN).toString(), (1_073_000_000n * E18).toString(), 100, 50, (20n * SUN).toString(), (10n * SUN).toString(), rfac, vault], { userFeePercentage: 1 })).address;
  migAddr = (await deploy(owner, A.PandexV3Migrator, [padAddr, factoryAddr, wtrxAddr, treasury])).address;
  zapAddr = (await deploy(owner, A.PandexZap, [factoryAddr, ZERO, wtrxAddr, padAddr])).address;
  await send(owner, await owner.contract(A.PandexRewards.abi, vault), 'setLaunchpad', [padAddr]);
  const po = await pad(owner);
  await send(owner, po, 'setMigrator', [migAddr]);
  // 0.3 JST per TRX: a 300 JST virtual reserve graduates at the same market cap as the 1,000 TRX curve
  await send(owner, po, 'setQuote', [jstAddr, (300n * SUN).toString()]);
  await send(owner, await owner.contract(A.PandexZap.abi, zapAddr), 'setRoute', [jstAddr, 3000]);
  for (const tw of [alice, bob, carol]) {
    await send(owner, j, 'mint', [addr(tw), (5_000n * SUN).toString()]);
    await send(tw, await jst(tw), 'approve', [padAddr, MAX]);
  }
});

test('only allowlisted quotes; launch fee in TRX, first buy in the quote token', async () => {
  const po = await pad(alice);
  await assert.rejects(send(alice, po, 'createTokenPaired', ['Bad', 'BAD', '0x' + '44'.repeat(32), [], [], 0, 0, 0, wtrxAddr, 0, 0, deadline(), false], { callValue: Number(20n * SUN) }), /quote not allowed|REVERT/);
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

test('pay with TRX: the zap swaps TRX to JST and buys for the caller in one transaction', async () => {
  const token = await launchPaired(alice, 'Zap Jst');
  const z = await carol.contract(A.PandexZap.abi, zapAddr);
  const qOut = big(await z.quoteTrxToToken(jstAddr, (100n * SUN).toString()).call());
  assert.ok(qOut > 29n * SUN && qOut < 30n * SUN, `~0.3 JST per TRX minus pool fee: ${qOut}`);
  const r = await send(carol, z, 'buyPairedWithTRX', [token, ((qOut * 97n) / 100n).toString(), 1, deadline()], { callValue: Number(100n * SUN) });
  energy.push(['zap: 100 TRX -> JST -> buy', r.receipt.energy_usage_total]);
  assert.ok((await tokBal(token, addr(carol))) > 0n);
  assert.equal(await jstBal(zapAddr), 0n, 'zap keeps no JST');
  assert.equal(big(await carol.trx.getBalance(zapAddr)), 0n, 'zap keeps no TRX');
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

  const burned0 = await tokBal(token, BURN);
  const d = await send(bob, pb, 'distributeCreatorFees', [token]); // 100% burn: buys on the TOKEN/JST pool
  assert.ok(hasEvent(bob, d, 'BuybackBurn(address,uint256,uint256)'));
  assert.ok((await tokBal(token, BURN)) > burned0, 'post-graduation buyback burned tokens');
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
