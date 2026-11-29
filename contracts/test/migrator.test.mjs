// Graduation into a Uniswap V3 (= SunSwap V3 codebase) 1% pool with locked liquidity.
// Uses the canonical Uniswap v3-core factory bytecode on the local TRON node.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { compile, tronWeb, deploy, send } from '../scripts/lib.mjs';

const require = createRequire(import.meta.url);
const V3F = require('@uniswap/v3-core/artifacts/contracts/UniswapV3Factory.sol/UniswapV3Factory.json');
const V3P = require('@uniswap/v3-core/artifacts/contracts/UniswapV3Pool.sol/UniswapV3Pool.json');

const NODE = process.env.TRON_NODE || 'http://127.0.0.1:9090';
const SUN = 1_000_000n;
const ZERO = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'; // zero address
const E18 = 10n ** 18n;
const deadline = () => Math.floor(Date.now() / 1000) + 600;
const big = (v) => BigInt(v.toString());

let A, owner, alice, bob, carol, treasury, factoryAddr, wtrxAddr, padAddr, migAddr, helperAddr;
const energy = [];

function createdToken(tw, r) {
  const topic = tw.sha3('TokenCreated(address,address,string,string,bytes32)').slice(2);
  return tw.address.fromHex('41' + r.log.find((l) => l.topics[0] === topic).topics[1].slice(24));
}

async function launchAndFill(name, feeCfg = [[], [], 0]) {
  const pa = await alice.contract(A.PandexLaunchpad.abi, padAddr);
  const r = await send(alice, pa, 'createToken', [name, name.slice(0, 6).toUpperCase(), '0x' + '66'.repeat(32), ...feeCfg, 0, ZERO, 0, 0, deadline()], { callValue: Number(20n * SUN) });
  const token = createdToken(alice, r);
  const pb = await bob.contract(A.PandexLaunchpad.abi, padAddr);
  await send(bob, pb, 'buy', [token, 0, deadline()], { callValue: Number(5_000n * SUN) }); // fills (small-reserve curve)
  return token;
}

before(async () => {
  A = compile();
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  owner = tronWeb(NODE, keys[0]);
  alice = tronWeb(NODE, keys[5]);
  bob = tronWeb(NODE, keys[6]);
  carol = tronWeb(NODE, keys[7]);
  treasury = tronWeb(NODE, keys[8]).defaultAddress.base58;

  const f = await deploy(owner, { abi: V3F.abi, bytecode: V3F.bytecode.replace(/^0x/, '') }, []);
  factoryAddr = f.address;
  energy.push(['deploy V3 factory', f.receipt.receipt.energy_usage_total]);
  wtrxAddr = (await deploy(owner, A.WTRX9, [])).address;
  helperAddr = (await deploy(owner, A.V3SwapHelper, [])).address;
  // Small curve (1,000 TRX virtual) so tests can fill it.
  padAddr = (await deploy(owner, A.PandexLaunchpad, [treasury, (1_000n * SUN).toString(), (1_073_000_000n * E18).toString(), 100, 50, (20n * SUN).toString(), (10n * SUN).toString(), ZERO, ZERO], { userFeePercentage: 1 })).address;
  migAddr = (await deploy(owner, A.PandexV3Migrator, [padAddr, factoryAddr, wtrxAddr, treasury])).address;
  const pad = await owner.contract(A.PandexLaunchpad.abi, padAddr);
  await send(owner, pad, 'setMigrator', [migAddr]);
});

test('graduation creates a 1% V3 pool at the curve price and locks full-range liquidity', async () => {
  const token = await launchAndFill('Grad Panda');
  const pad = await owner.contract(A.PandexLaunchpad.abi, padAddr);
  const curve = await pad.curves(token).call();
  const raised = big(curve.realTrx);

  const pb = await bob.contract(A.PandexLaunchpad.abi, padAddr);
  const g = await send(bob, pb, 'graduate', [token]);
  energy.push(['graduate (create pool + init + mint)', g.receipt.energy_usage_total]);

  const mig = await owner.contract(A.PandexV3Migrator.abi, migAddr);
  const pos = await mig.positions(token).call();
  const pool = owner.address.fromHex(pos.pool);
  assert.ok(big(pos.liquidity) > 0n);
  const p = await owner.contract(V3P.abi, pool);
  assert.equal(Number(await p.fee().call()), 10000);

  // Pool holds ~all reserved tokens and ~all raised TRX (minus 10 TRX migration fee); only dust left over.
  const t = await owner.contract(A.PandexToken.abi, token);
  const w = await owner.contract(A.WTRX9.abi, wtrxAddr);
  const poolTokens = big(await t.balanceOf(pool).call());
  const poolW = big(await w.balanceOf(pool).call());
  assert.ok(poolTokens > 199_990_000n * E18 && poolTokens <= 200_000_000n * E18, 'tokens in pool: ' + poolTokens);
  assert.ok(poolW > raised - 10n * SUN - 1_000_000n && poolW <= raised - 10n * SUN, 'wtrx in pool: ' + poolW);

  // Pool price ≈ final curve price (TRX per token)
  const s0 = await p.slot0().call();
  const sqrtP = big(s0.sqrtPriceX96);
  const token0 = owner.address.fromHex(await p.token0().call());
  const ratio = Number(sqrtP) ** 2 / 2 ** 192; // token1 per token0 in raw units
  const poolPriceTrxPerToken = token0 === token ? ratio * 1e18 / 1e6 : (1 / ratio) * 1e18 / 1e6;
  const c2 = await pad.curves(token).call();
  const curvePrice = Number(big(c2.vTrx)) / 1e6 / (Number(big(c2.vToken)) / 1e18);
  const rel = Math.abs(poolPriceTrxPerToken - curvePrice) / curvePrice;
  assert.ok(rel < 0.05, `pool price ${poolPriceTrxPerToken} vs curve ${curvePrice}`);
  console.log(`    pool price ${poolPriceTrxPerToken.toExponential(4)} TRX/token vs last curve price ${curvePrice.toExponential(4)} (${(rel * 100).toFixed(2)}% diff)`);
});

test('after graduation tokens trade on the pool; fees: TRX side 50% treasury / 50% creator wallets, token side burned', async () => {
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  const w1 = tronWeb(NODE, keys[9]).defaultAddress.base58;
  const token = await launchAndFill('Fee Panda', [[w1], [10000], 0]);
  const pb = await bob.contract(A.PandexLaunchpad.abi, padAddr);
  await send(bob, pb, 'graduate', [token]);
  const mig = await owner.contract(A.PandexV3Migrator.abi, migAddr);
  const pool = owner.address.fromHex((await mig.positions(token).call()).pool);
  const p = await owner.contract(V3P.abi, pool);
  const tokenIs0 = owner.address.fromHex(await p.token0().call()) === token;

  // carol buys tokens with 500 TRX through the pool
  const w = await carol.contract(A.WTRX9.abi, wtrxAddr);
  await send(carol, w, 'deposit', [], { callValue: Number(500n * SUN) });
  await send(carol, w, 'approve', [helperAddr, (2n ** 255n).toString()]);
  const h = await carol.contract(A.V3SwapHelper.abi, helperAddr);
  const s = await send(carol, h, 'swapExactIn', [pool, !tokenIs0, (500n * SUN).toString()]);
  energy.push(['V3 swap after graduation', s.receipt.energy_usage_total]);
  const t = await carol.contract(A.PandexToken.abi, token);
  const got = big(await t.balanceOf(carol.defaultAddress.base58).call());
  assert.ok(got > 0n, 'bought tokens on the DEX');

  // carol sells half back (token-side fee)
  await send(carol, t, 'approve', [helperAddr, (2n ** 255n).toString()]);
  await send(carol, h, 'swapExactIn', [pool, tokenIs0, (got / 2n).toString()]);

  const tBefore = big(await carol.trx.getBalance(treasury));
  const padC = await carol.contract(A.PandexLaunchpad.abi, padAddr);
  const potBefore = big(await padC.creatorPot(token).call());
  const burn = carol.address.fromHex('41000000000000000000000000000000000000dead');
  const burnBefore = big(await t.balanceOf(burn).call());
  const c = await send(carol, await carol.contract(A.PandexV3Migrator.abi, migAddr), 'collectFees', [token]); // anyone
  energy.push(['collectFees', c.receipt.energy_usage_total]);
  const toTreasury = big(await carol.trx.getBalance(treasury)) - tBefore;
  const toCreatorPot = big(await padC.creatorPot(token).call()) - potBefore;
  assert.ok(toTreasury >= 2_400_000n && toTreasury <= 2_600_000n, 'treasury got half of the 1% fee on 500 TRX: ' + toTreasury);
  assert.ok(toCreatorPot >= toTreasury && toCreatorPot - toTreasury <= 1n, 'other half went to the creator pot');
  // ...and the creator's fee routing pays it out
  const wBefore = big(await carol.trx.getBalance(w1));
  await send(carol, padC, 'distributeCreatorFees', [token]);
  assert.ok(big(await carol.trx.getBalance(w1)) - wBefore >= toCreatorPot, 'creator wallet paid via its routing');
  assert.ok(big(await t.balanceOf(burn).call()) > burnBefore, 'token-side fees burned');

  // The position can never be withdrawn: the migrator has no such function and pool positions are keyed by owner.
  const fnNames = A.PandexV3Migrator.abi.filter((x) => x.type === 'function').map((x) => x.name);
  assert.ok(!fnNames.some((n) => /remove|decrease|withdrawLiquidity|burnLiquidity/i.test(n)));
});

test('before graduation nobody can seed a pool; an early-initialized pool is re-priced at graduation', async () => {
  const pa = await alice.contract(A.PandexLaunchpad.abi, padAddr);
  const r = await send(alice, pa, 'createToken', ['Grief Panda', 'GRIEF', '0x' + '77'.repeat(32), [], [], 0, 0, ZERO, 0, 0, deadline()], { callValue: Number(20n * SUN) });
  const token = createdToken(alice, r);
  const pb = await bob.contract(A.PandexLaunchpad.abi, padAddr);
  await send(bob, pb, 'buy', [token, 0, deadline()], { callValue: Number(100n * SUN) });

  // Attacker pre-creates the pool and initializes it at an absurd price.
  const mc = await carol.contract(A.PandexV3Migrator.abi, migAddr);
  await send(carol, mc, 'createPool', [token]);
  const f = await carol.contract(V3F.abi, factoryAddr);
  const pool = carol.address.fromHex(await f.getPool(token, wtrxAddr, 10000).call());
  const p = await carol.contract(V3P.abi, pool);
  await send(carol, p, 'initialize', [(2n ** 96n * 1000n).toString()]);

  // Token transfers to contracts (the pool) are locked until graduation.
  const t = await bob.contract(A.PandexToken.abi, token);
  await assert.rejects(send(bob, t, 'transfer', [pool, (1n * E18).toString()]), /locked|REVERT/);
  // ...but wallet-to-wallet transfers work.
  await send(bob, t, 'transfer', [carol.defaultAddress.base58, (1n * E18).toString()]);

  await send(bob, pb, 'buy', [token, 0, deadline()], { callValue: Number(5_000n * SUN) });
  const g = await send(bob, pb, 'graduate', [token]);
  energy.push(['graduate (pre-created griefed pool)', g.receipt.energy_usage_total]);
  const aligned = g.log.some((l) => l.topics[0] === bob.sha3('PriceAligned(address,address,uint160,uint160)').slice(2));
  assert.ok(aligned, 'price was re-aligned');
  const mig = await owner.contract(A.PandexV3Migrator.abi, migAddr);
  assert.ok(big((await mig.positions(token).call()).liquidity) > 0n);
  assert.equal(await t.transfersOpen().call(), true);
});

test('only the launchpad can call migrate', async () => {
  const mc = await carol.contract(A.PandexV3Migrator.abi, migAddr);
  await assert.rejects(send(carol, mc, 'migrate', [carol.defaultAddress.base58, carol.defaultAddress.base58, 1], { callValue: 1 }), /only launchpad|REVERT/);
});

test('energy report', () => {
  console.log('\n  Energy per action (local TVM):');
  for (const [l, e] of energy) console.log('   ', l.padEnd(40), String(e).padStart(10));
});
