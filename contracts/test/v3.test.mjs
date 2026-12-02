// v3: fee admin (timelocked changes, handover, renounce), inactivity redirect, burn vault (manual/auto/expiry,
// DEX buyback after graduation), automatic holder payouts, buyFor and the pay-with-token zap.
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
const BURN = 'T9yD14Nj9j7xAB4dbGeiX9h8upfCg3PBbY'; // 0x...dEaD
const deadline = () => Math.floor(Date.now() / 1000) + 600;
const big = (v) => BigInt(v.toString());
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));

let A, owner, alice, bob, carol, dave, treasury, factoryAddr, wtrxAddr, tusdAddr, vaultAddr, padAddr, migAddr, zapAddr;
const energy = [];
const addr = (tw) => tw.defaultAddress.base58;
const pad = (tw) => tw.contract(A.TestLaunchpad.abi, padAddr);
const tok = (tw, a) => tw.contract(A.PandexRewardToken.abi, a); // superset ABI of PandexToken for balanceOf

function createdToken(tw, r) {
  const topic = tw.sha3('TokenCreated(address,address,string,string,bytes32)').slice(2);
  return tw.address.fromHex('41' + r.log.find((l) => l.topics[0] === topic).topics[1].slice(24));
}
function hasEvent(tw, r, sig) {
  const topic = tw.sha3(sig).slice(2);
  return (r.log ?? []).some((l) => l.topics[0] === topic);
}

async function launch(creator, name, { recipients = [], bps = [], burnBps = 0, holderBps = 0, reward = ZERO, minHold = 0n } = {}) {
  const r = await send(creator, await pad(creator), 'createToken',
    [name, name.slice(0, 6).toUpperCase(), '0x' + '77'.repeat(32), recipients, bps, burnBps, holderBps, reward, minHold.toString(), 0, deadline()],
    { callValue: Number(20n * SUN) });
  return createdToken(creator, r);
}
const buy = async (tw, token, trx) => send(tw, await pad(tw), 'buy', [token, 0, deadline()], { callValue: Number(trx * SUN) });
const balanceOf = async (token, who) => big(await (await tok(owner, token)).balanceOf(who).call());

before(async () => {
  A = compile();
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  [owner, alice, bob, carol, dave] = keys.slice(0, 5).map((k) => tronWeb(NODE, k));
  treasury = addr(tronWeb(NODE, keys[8]));

  factoryAddr = (await deploy(owner, { abi: V3F.abi, bytecode: V3F.bytecode.replace(/^0x/, '') }, [])).address;
  wtrxAddr = (await deploy(owner, A.WTRX9, [])).address;
  tusdAddr = (await deploy(owner, A.TestToken, [])).address;
  // TUSD/WTRX 0.3% pool, ~0.3 TUSD per TRX, full range
  const f = await owner.contract(V3F.abi, factoryAddr);
  await send(owner, f, 'createPool', [tusdAddr, wtrxAddr, 3000]);
  const poolAddr = owner.address.fromHex(await f.getPool(tusdAddr, wtrxAddr, 3000).call());
  const pool = await owner.contract(V3P.abi, poolAddr);
  const tusdIs0 = owner.address.fromHex(await pool.token0().call()) === tusdAddr;
  await send(owner, pool, 'initialize', [BigInt(Math.floor(Math.sqrt(tusdIs0 ? 1 / 0.3 : 0.3) * 2 ** 96)).toString()]);
  const helper = (await deploy(owner, A.V3LiquidityHelper, [])).address;
  const tusd = await owner.contract(A.TestToken.abi, tusdAddr);
  await send(owner, tusd, 'mint', [addr(owner), (10_000_000n * SUN).toString()]);
  await send(owner, tusd, 'approve', [helper, (2n ** 255n).toString()]);
  const w = await owner.contract(A.WTRX9.abi, wtrxAddr);
  await send(owner, w, 'deposit', [], { callValue: Number(200_000n * SUN) });
  await send(owner, w, 'approve', [helper, (2n ** 255n).toString()]);
  await send(owner, await owner.contract(A.V3LiquidityHelper.abi, helper), 'addFullRange', [poolAddr, (50_000_000_000n).toString()]);

  vaultAddr = (await deploy(owner, A.PandexRewards, [addr(owner)])).address;
  const rfac = (await deploy(owner, A.PandexRewardTokenFactory, [])).address;
  // Small curve (1,000 TRX virtual) so a test can fill it.
  padAddr = (await deploy(owner, A.TestLaunchpad, [treasury, (1_000n * SUN).toString(), (1_073_000_000n * E18).toString(), 100, 50, (20n * SUN).toString(), (10n * SUN).toString(), rfac, vaultAddr], { userFeePercentage: 1 })).address;
  migAddr = (await deploy(owner, A.PandexV3Migrator, [padAddr, factoryAddr, wtrxAddr, treasury])).address;
  zapAddr = (await deploy(owner, A.PandexRouter, [factoryAddr, ZERO, wtrxAddr, ZERO, padAddr, 10000])).address;
  const v = await owner.contract(A.PandexRewards.abi, vaultAddr);
  await send(owner, v, 'setLaunchpad', [padAddr]);
  await send(owner, v, 'setRouter', [zapAddr]);
  await send(owner, await pad(owner), 'setMigrator', [migAddr]);
  await send(owner, await pad(owner), 'setRouter', [zapAddr]);
});

test('fee admin: routing changes wait for the delay, then anyone applies them', async () => {
  const token = await launch(alice, 'Admin Panda');
  const pa = await pad(alice);
  assert.equal(alice.address.fromHex(await pa.feeAdmin(token).call()), addr(alice));
  await buy(bob, token, 100n);

  await assert.rejects(send(bob, await pad(bob), 'proposeFeeConfig', [token, [addr(bob)], [10000], 0, 0]), /fee admin|REVERT/);
  let r = await send(alice, pa, 'proposeFeeConfig', [token, [addr(carol)], [10000], 0, 0]);
  energy.push(['proposeFeeConfig', r.receipt.energy_usage_total]);
  const p = await pa.pendingFeeConfig(token).call();
  assert.equal(alice.address.fromHex(p.recipients[0]), addr(carol));
  assert.ok(Number(p.effectiveAt) > 0);
  await assert.rejects(send(bob, await pad(bob), 'applyFeeConfig', [token]), /not due|REVERT/);

  // Before the delay, distribution still pays the OLD wallet (alice).
  const a0 = big(await alice.trx.getBalance(addr(alice)));
  await send(bob, await pad(bob), 'distributeCreatorFees', [token]);
  assert.ok(big(await alice.trx.getBalance(addr(alice))) > a0, 'old routing still active');

  await sleep(8);
  await buy(bob, token, 100n);
  const c0 = big(await carol.trx.getBalance(addr(carol)));
  r = await send(bob, await pad(bob), 'distributeCreatorFees', [token]); // applies the due config first
  assert.ok(hasEvent(bob, r, 'FeeConfigSet(address,address[3],uint16[3],uint16,uint16)'));
  assert.ok(big(await carol.trx.getBalance(addr(carol))) > c0, 'new wallet paid after the delay');
  const fc = await pa.feeConfig(token).call();
  assert.equal(alice.address.fromHex(fc.recipients[0]), addr(carol));
});

test('fee admin: holder share can only go up; standard tokens cannot add rewards', async () => {
  const std = await launch(alice, 'Plain Panda');
  await assert.rejects(send(alice, await pad(alice), 'proposeFeeConfig', [std, [], [], 0, 2000]), /no rewards|REVERT/);
  const rt = await launch(alice, 'Share Panda', { holderBps: 3000, minHold: 1n * E18 });
  await assert.rejects(send(alice, await pad(alice), 'proposeFeeConfig', [rt, [], [], 0, 2000]), /only go up|REVERT/);
  await send(alice, await pad(alice), 'proposeFeeConfig', [rt, [], [], 1000, 5000]);
  await send(alice, await pad(alice), 'cancelFeeConfig', [rt]);
  assert.equal(Number((await (await pad(alice)).pendingFeeConfig(rt).call()).effectiveAt), 0);
});

test('fee admin: community share (burn + holders) can move between burn and holders but never shrink', async () => {
  const rt = await launch(alice, 'Switch Panda', { recipients: [addr(alice)], bps: [3000], burnBps: 4000, holderBps: 3000, minHold: 1n * E18 });
  const pa = await pad(alice);
  await send(alice, pa, 'proposeFeeConfig', [rt, [addr(alice)], [3000], 1000, 6000]); // burn -> holders, same total
  await send(alice, pa, 'proposeFeeConfig', [rt, [addr(alice)], [1000], 3000, 6000]); // creator gives more to community
  await assert.rejects(send(alice, pa, 'proposeFeeConfig', [rt, [addr(alice)], [4000], 3000, 3000]), /community share can only go up|REVERT/);
});

test('createTokenLocked: fee split frozen from the first block', async () => {
  const r = await send(alice, await pad(alice), 'createTokenLocked',
    ['Locked Panda', 'LOCKP', '0x' + '55'.repeat(32), [addr(alice)], [5000], 5000, 0, ZERO, 0, 0, deadline()], { callValue: Number(30n * SUN) });
  const token = createdToken(alice, r);
  const pa = await pad(alice);
  assert.equal(alice.address.fromHex(await pa.feeAdmin(token).call()), ZERO);
  assert.ok((await balanceOf(token, addr(alice))) > 0n, 'first buy still works');
  await assert.rejects(send(alice, pa, 'proposeFeeConfig', [token, [addr(alice)], [10000], 0, 0]), /fee admin|REVERT/);
  assert.equal(await pa.isInactive(token).call(), false);
});

test('fee admin: two-step handover to a new team, then renounce freezes routing', async () => {
  const token = await launch(alice, 'Handover Panda');
  const pa = await pad(alice), pd = await pad(dave);
  await send(alice, pa, 'transferFeeAdmin', [token, addr(dave)]);
  await assert.rejects(send(bob, await pad(bob), 'acceptFeeAdmin', [token]), /not pending|REVERT/);
  await send(dave, pd, 'acceptFeeAdmin', [token]);
  assert.equal(dave.address.fromHex(await pd.feeAdmin(token).call()), addr(dave));
  await assert.rejects(send(alice, pa, 'ping', [token]), /fee admin|REVERT/);
  await send(dave, pd, 'proposeFeeConfig', [token, [addr(dave)], [10000], 0, 0]);
  await send(dave, pd, 'renounceFeeAdmin', [token]);
  assert.equal(dave.address.fromHex(await pd.feeAdmin(token).call()), ZERO);
  assert.equal(Number((await pd.pendingFeeConfig(token).call()).effectiveAt), 0, 'pending change dropped');
  await assert.rejects(send(dave, pd, 'proposeFeeConfig', [token, [addr(dave)], [10000], 0, 0]), /fee admin|REVERT/);
  assert.equal(await pd.isInactive(token).call(), false, 'renounced tokens are never "inactive"');
});

test('inactivity: an abandoned admin\'s wallet share goes to holders and burn; any action revives it', async () => {
  const token = await launch(alice, 'Ghost Panda', { recipients: [addr(alice)], bps: [5000], burnBps: 5000 });
  await buy(bob, token, 200n);
  await sleep(11);
  const pa = await pad(alice);
  await owner.trx.sendTrx(addr(dave), 1); // the local node only makes blocks on demand: move its clock
  await sleep(4);
  assert.equal(await pa.isInactive(token).call(), true);
  const a0 = big(await alice.trx.getBalance(addr(alice)));
  const burned0 = await balanceOf(token, BURN);
  const r = await send(bob, await pad(bob), 'distributeCreatorFees', [token]);
  assert.ok(hasEvent(bob, r, 'InactiveRedirect(address,uint256)'));
  assert.equal(big(await alice.trx.getBalance(addr(alice))), a0, 'abandoned wallet gets nothing');
  assert.ok((await balanceOf(token, BURN)) > burned0, 'its share was burned instead');

  await send(alice, pa, 'ping', [token]);
  assert.equal(await pa.isInactive(token).call(), false);
  await buy(bob, token, 100n);
  const r2 = await send(bob, await pad(bob), 'distributeCreatorFees', [token]);
  assert.ok(hasEvent(bob, r2, 'CreatorFeePaid(address,address,uint256)'), 'paid again once active');
  assert.ok(!hasEvent(bob, r2, 'InactiveRedirect(address,uint256)'));
});

test('burn vault: admin holds burns and fires them; held burns expire to anyone', async () => {
  const token = await launch(alice, 'Momentum Panda', { recipients: [addr(alice)], bps: [5000], burnBps: 5000 });
  const pa = await pad(alice), pb = await pad(bob);
  await send(alice, pa, 'setBurnMode', [token, true]);
  await buy(bob, token, 300n);
  await send(bob, pb, 'distributeCreatorFees', [token]);
  const vault = big(await pa.burnReserve(token).call());
  assert.ok(vault > 0n, 'burn share held in the vault');
  await assert.rejects(send(bob, pb, 'burnPending', [token]), /held by fee admin|REVERT/);
  await assert.rejects(send(bob, pb, 'burnNow', [token, 0]), /fee admin|REVERT/);

  const burned0 = await balanceOf(token, BURN);
  const r = await send(alice, pa, 'burnNow', [token, 0]);
  energy.push(['burnNow (curve buyback)', r.receipt.energy_usage_total]);
  assert.equal(big(await pa.burnReserve(token).call()), 0n);
  assert.ok((await balanceOf(token, BURN)) > burned0);

  await buy(bob, token, 300n);
  await send(bob, pb, 'distributeCreatorFees', [token]);
  assert.ok(big(await pa.burnReserve(token).call()) > 0n);
  await send(alice, pa, 'ping', [token]); // still active: only expiry should unlock it
  await sleep(11);
  await send(alice, pa, 'ping', [token]);
  await send(bob, pb, 'burnPending', [token]);
  assert.equal(big(await pa.burnReserve(token).call()), 0n, 'expired hold burned by anyone');
});

test('after graduation the burn vault buys back on the DEX (max ~3% price move per buyback) and burns', async () => {
  const token = await launch(alice, 'Grad Panda', { burnBps: 10000 });
  await buy(bob, token, 3500n); // fills the small curve (refund for the rest)
  const pb = await pad(bob);
  await send(bob, pb, 'graduate', [token]);
  // Post-graduation creator fees arrive through the migrator; anyone may top up the pot.
  await send(carol, await pad(carol), 'addCreatorFees', [token], { callValue: Number(20n * SUN) });
  const burned0 = await balanceOf(token, BURN);
  let r = await send(bob, pb, 'distributeCreatorFees', [token]);
  energy.push(['distribute -> DEX buyback & burn', r.receipt.energy_usage_total]);
  assert.ok(hasEvent(bob, r, 'BuybackBurn(address,uint256,uint256)'));
  const burned1 = await balanceOf(token, BURN);
  assert.ok(burned1 > burned0, 'bought on the pool and burned');
  assert.equal(big(await pb.burnReserve(token).call()), 0n, 'small buyback fully spent');

  // A large buyback hits the 3% price limit: the rest stays in the vault for later.
  await send(carol, await pad(carol), 'addCreatorFees', [token], { callValue: Number(2000n * SUN) });
  await send(bob, pb, 'distributeCreatorFees', [token]);
  const left = big(await pb.burnReserve(token).call());
  assert.ok(left > 0n && left < 2000n * SUN, `price-limited: ${left} sun left in the vault`);
  await send(bob, pb, 'burnPending', [token]); // automatic mode: anyone continues it
  assert.ok(big(await pb.burnReserve(token).call()) < left);
});

test('automatic payouts: holders above the minimum are paid minus a capped fee; others keep claiming', async () => {
  const v = await owner.contract(A.PandexRewards.abi, vaultAddr);
  await assert.rejects(send(owner, v, 'setPayoutTerms', [ZERO, (1n * SUN).toString(), (2n * SUN).toString()]), /10%|REVERT/);
  await send(owner, v, 'setPayoutTerms', [ZERO, (1n * SUN).toString(), (100_000n).toString()]); // min 1 TRX, fee 0.1 TRX

  const token = await launch(alice, 'Payout Panda', { holderBps: 10000, minHold: 1_000n * E18 });
  await buy(bob, token, 1500n);  // big holder
  await buy(carol, token, 1n);   // small holder, above the min holding
  await send(bob, await pad(bob), 'distributeCreatorFees', [token]);
  const t = await tok(dave, token);
  const bobC = big(await t.claimable(addr(bob)).call());
  const carolC = big(await t.claimable(addr(carol)).call());
  assert.ok(bobC >= 1n * SUN && carolC > 0n && carolC < 1n * SUN, `bob ${bobC} carol ${carolC}`);

  const b0 = big(await bob.trx.getBalance(addr(bob)));
  const r = await send(dave, t, 'payout', [[addr(bob), addr(carol), addr(dave)]]);
  energy.push(['payout (1 paid, 2 skipped)', r.receipt.energy_usage_total]);
  assert.equal(big(await bob.trx.getBalance(addr(bob))) - b0, bobC - 100_000n, 'bob got his rewards minus the fee');
  assert.equal(big(await t.claimable(addr(bob)).call()), 0n);
  assert.equal(big(await t.claimable(addr(carol)).call()), carolC, 'carol below the payout minimum keeps it claimable');
});

test('buyFor and pay-with-token router: TUSD in, Pandex token out, in one transaction', async () => {
  const token = await launch(alice, 'Zap Panda');
  const pa = await pad(alice);
  await send(alice, pa, 'buyFor', [token, addr(dave), 0, deadline()], { callValue: Number(10n * SUN) });
  assert.ok((await balanceOf(token, addr(dave))) > 0n, 'buyFor delivers to the recipient');

  const zo = await owner.contract(A.PandexRouter.abi, zapAddr);
  await assert.rejects(send(bob, await bob.contract(A.PandexRouter.abi, zapAddr), 'setRoute', [tusdAddr, 1, 3000, wtrxAddr]), /owner|REVERT/);
  await send(owner, zo, 'setRoute', [tusdAddr, 1, 3000, wtrxAddr]);
  const tusd = await owner.contract(A.TestToken.abi, tusdAddr);
  await send(owner, tusd, 'mint', [addr(bob), (100n * SUN).toString()]);
  await send(bob, await bob.contract(A.TestToken.abi, tusdAddr), 'approve', [zapAddr, (100n * SUN).toString()]);
  const r = await send(bob, await bob.contract(A.PandexRouter.abi, zapAddr), 'buy', [token, tusdAddr, (30n * SUN).toString(), 1, deadline()]);
  energy.push(['router: 30 TUSD -> TRX -> buy', r.receipt.energy_usage_total]);
  assert.ok((await balanceOf(token, addr(bob))) > 0n);
  assert.equal(big(await tusd.balanceOf(addr(bob)).call()), 70n * SUN);
  assert.equal(big(await tusd.balanceOf(zapAddr).call()), 0n, 'zap keeps nothing');
  assert.equal(big(await owner.trx.getBalance(zapAddr)), 0n);
});

test('energy report', () => {
  console.log('  Energy per action (local TVM):');
  for (const [k, v] of energy) console.log('    ' + k.padEnd(40) + String(v).padStart(10));
});
