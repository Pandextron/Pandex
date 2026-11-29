// Integration tests against a local TRON node (tronbox/tre):
//   docker run -d --name tron -p 9090:9090 tronbox/tre && npm test
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { compile, tronWeb, deploy, send } from '../scripts/lib.mjs';

const NODE = process.env.TRON_NODE || 'http://127.0.0.1:9090';
const SUN = 1_000_000n;
const ZERO = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'; // zero address
const E18 = 10n ** 18n;
const CURVE_SUPPLY = 800_000_000n * E18;
const deadline = () => Math.floor(Date.now() / 1000) + 600;

let A, owner, alice, bob, treasuryAddr, pad, padAddr, energy = [];

async function token(tw, addr) { return tw.contract(A.PandexToken.abi, addr); }
async function balTrx(tw, addr) { return BigInt(await tw.trx.getBalance(addr)); }
const big = (v) => BigInt(v.toString());

const CREATED_TOPIC = () => owner.sha3('TokenCreated(address,address,string,string,bytes32)').slice(2);
function createdToken(tw, r) {
  const ev = r.log.find((l) => l.topics[0] === CREATED_TOPIC());
  return tw.address.fromHex('41' + ev.topics[1].slice(24));
}

async function createToken(tw, name, value, minOut = 0) {
  const c = await tw.contract(A.PandexLaunchpad.abi, padAddr);
  const r = await send(tw, c, 'createToken', [name, name.slice(0, 5).toUpperCase(), '0x' + '11'.repeat(32), [], [], 0, 0, ZERO, 0, minOut, deadline()], { callValue: Number(value) });
  return { addr: createdToken(tw, r), receipt: r };
}

before(async () => {
  A = compile();
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  owner = tronWeb(NODE, keys[0]);
  alice = tronWeb(NODE, keys[1]);
  bob = tronWeb(NODE, keys[2]);
  treasuryAddr = tronWeb(NODE, keys[3]).defaultAddress.base58;
  // vTrx 35,000 TRX, vToken 1.073B (graduates at ~102.5k TRX raised); 1% fee, 0.5% creator; 20 TRX create; 300 TRX migration
  const d = await deploy(owner, A.PandexLaunchpad, [treasuryAddr, (35_000n * SUN).toString(), (1_073_000_000n * E18).toString(), 100, 50, (20n * SUN).toString(), (300n * SUN).toString(), ZERO, ZERO], { userFeePercentage: 1 });
  padAddr = d.address;
  energy.push(['deploy launchpad', d.receipt.receipt.energy_usage_total]);
  pad = await owner.contract(A.PandexLaunchpad.abi, padAddr);
});

test('createToken charges the create fee and mints supply to the launchpad', async () => {
  const { addr, receipt } = await createToken(alice, 'Panda One', 20n * SUN);
  energy.push(['createToken (no buy)', receipt.receipt.energy_usage_total]);
  const t = await token(alice, addr);
  assert.equal(big(await t.totalSupply().call()), 1_000_000_000n * E18);
  assert.equal(big(await t.balanceOf(padAddr).call()), 1_000_000_000n * E18);
  assert.equal(big(await pad.protocolFees().call()), 20n * SUN);
  const c = await pad.curves(addr).call();
  assert.equal(owner.address.fromHex(c.creator), alice.defaultAddress.base58);
});

test('create below fee reverts', async () => {
  await assert.rejects(createToken(alice, 'Cheap', 1n * SUN), /create fee|REVERT/);
});

test('buy and sell move the curve, accrue 1% fee split 50/50, no approve needed to sell', async () => {
  const { addr } = await createToken(alice, 'Panda Two', 20n * SUN);
  const p = await bob.contract(A.PandexLaunchpad.abi, padAddr);
  const feesBefore = big(await pad.protocolFees().call());

  const q = await p.quoteBuy(addr, (1000n * SUN).toString()).call();
  let r = await send(bob, p, 'buy', [addr, big(q.tokensOut).toString(), deadline()], { callValue: Number(1000n * SUN) });
  energy.push(['buy (first-time holder)', r.receipt.energy_usage_total]);
  r = await send(bob, p, 'buy', [addr, 0, deadline()], { callValue: Number(100n * SUN) });
  energy.push(['buy (existing holder)', r.receipt.energy_usage_total]);

  const t = await token(bob, addr);
  const bal = big(await t.balanceOf(bob.defaultAddress.base58).call());
  assert.ok(bal > 0n);
  assert.equal(big(await pad.creatorPot(addr).call()), 5_500_000n, 'creator half of the 1% fee sits in the token pot');
  // fee on 1100 TRX = 11 TRX, half to protocol
  assert.equal(big(await pad.protocolFees().call()) - feesBefore, 5_500_000n);

  const sq = await p.quoteSell(addr, (bal / 2n).toString()).call();
  r = await send(bob, p, 'sell', [addr, (bal / 2n).toString(), big(sq.trxOut).toString(), deadline()]);
  energy.push(['sell (half)', r.receipt.energy_usage_total]);
  r = await send(bob, p, 'sell', [addr, (bal - bal / 2n).toString(), 0, deadline()]);
  energy.push(['sell (rest, balance -> 0)', r.receipt.energy_usage_total]);
  assert.equal(big(await t.balanceOf(bob.defaultAddress.base58).call()), 0n);
  const c = await pad.curves(addr).call();
  assert.equal(big(c.sold), 0n);
  assert.equal(big(c.vTrx) >= 35_000n * SUN, true, 'virtual reserve never drops below start');
});

test('slippage and deadline are enforced', async () => {
  const { addr } = await createToken(alice, 'Panda Three', 20n * SUN);
  const p = await bob.contract(A.PandexLaunchpad.abi, padAddr);
  await assert.rejects(send(bob, p, 'buy', [addr, (10n ** 30n).toString(), deadline()], { callValue: Number(10n * SUN) }), /slippage|REVERT/);
  await assert.rejects(send(bob, p, 'buy', [addr, 0, 1], { callValue: Number(10n * SUN) }), /expired|REVERT/);
});

test('cannot sell more than you hold, cannot sell unknown token', async () => {
  const { addr } = await createToken(alice, 'Panda Four', 20n * SUN);
  const p = await bob.contract(A.PandexLaunchpad.abi, padAddr);
  await send(bob, p, 'buy', [addr, 0, deadline()], { callValue: Number(50n * SUN) });
  const pa = await alice.contract(A.PandexLaunchpad.abi, padAddr);
  await assert.rejects(send(alice, pa, 'sell', [addr, (1n * E18).toString(), 0, deadline()]), /balance|REVERT/);
  await assert.rejects(send(bob, p, 'sell', [bob.defaultAddress.base58, 1, 0, deadline()]), /unknown|REVERT/);
});

test('owner cannot set migrator twice; non-owner cannot pause', async () => {
  const mig = await deploy(owner, A.MockMigrator, []);
  await send(owner, pad, 'setMigrator', [mig.address]);
  await assert.rejects(send(owner, pad, 'setMigrator', [mig.address]), /locked|REVERT/);
  const pb = await bob.contract(A.PandexLaunchpad.abi, padAddr);
  await assert.rejects(send(bob, pb, 'setCreationPaused', [true]), /owner|REVERT/);
});

test('curve fills with partial-fill refund, trading closes, anyone graduates', async () => {
  // Local accounts hold 10,000 TRX each, so use a small-reserve launchpad to fill the curve.
  const d = await deploy(owner, A.PandexLaunchpad, [treasuryAddr, (1_000n * SUN).toString(), (1_073_000_000n * E18).toString(), 100, 50, (20n * SUN).toString(), (10n * SUN).toString(), ZERO, ZERO], { userFeePercentage: 1 });
  const small = d.address;
  const mig = await deploy(owner, A.MockMigrator, []);
  const so = await owner.contract(A.PandexLaunchpad.abi, small);
  await send(owner, so, 'setMigrator', [mig.address]);

  const sa = await alice.contract(A.PandexLaunchpad.abi, small);
  const r0 = await send(alice, sa, 'createToken', ['Fill Me', 'FILL', '0x' + '22'.repeat(32), [], [], 0, 0, ZERO, 0, 0, deadline()], { callValue: Number(20n * SUN) });
  const addr = createdToken(alice, r0);

  const sb = await bob.contract(A.PandexLaunchpad.abi, small);
  const before = await balTrx(bob, bob.defaultAddress.base58);
  const r = await send(bob, sb, 'buy', [addr, 0, deadline()], { callValue: Number(9_000n * SUN) });
  energy.push(['buy that fills the curve', r.receipt.energy_usage_total]);
  const after = await balTrx(bob, bob.defaultAddress.base58);
  const c = await so.curves(addr).call();
  assert.equal(c.complete, true);
  assert.equal(big(c.sold), CURVE_SUPPLY);
  const spent = before - after; // includes energy burned
  assert.ok(spent < 9_000n * SUN, 'excess TRX was refunded');

  await assert.rejects(send(bob, sb, 'buy', [addr, 0, deadline()], { callValue: Number(1n * SUN) }), /complete|REVERT/);
  const t = await token(bob, addr);
  await assert.rejects(send(bob, sb, 'sell', [addr, (1n * E18).toString(), 0, deadline()]), /complete|REVERT/);

  const g = await send(bob, sb, 'graduate', [addr]); // permissionless
  energy.push(['graduate (mock migrator)', g.receipt.energy_usage_total]);
  assert.equal(big(await t.balanceOf(mig.address).call()), 200_000_000n * E18);
  assert.ok(BigInt(await bob.trx.getBalance(mig.address)) > 0n);
  await assert.rejects(send(bob, sb, 'graduate', [addr]), /not ready|REVERT/);
});

test('fees: default config pays 100% of creator fees to the creator; protocol fees go only to treasury', async () => {
  const { addr } = await createToken(alice, 'Default Fees', 20n * SUN);
  const pb = await bob.contract(A.PandexLaunchpad.abi, padAddr);
  await send(bob, pb, 'buy', [addr, 0, deadline()], { callValue: Number(1000n * SUN) });
  const pot = big(await pad.creatorPot(addr).call());
  assert.equal(pot, 5_000_000n);
  const aBefore = await balTrx(alice, alice.defaultAddress.base58);
  const r = await send(bob, pb, 'distributeCreatorFees', [addr]); // anyone can trigger
  energy.push(['distributeCreatorFees (1 wallet)', r.receipt.energy_usage_total]);
  assert.equal(await balTrx(alice, alice.defaultAddress.base58) - aBefore, pot);
  assert.equal(big(await pad.creatorPot(addr).call()), 0n);
  await assert.rejects(send(bob, pb, 'distributeCreatorFees', [addr]), /nothing|REVERT/);

  const tBefore = await balTrx(owner, treasuryAddr);
  const owedP = big(await pad.protocolFees().call());
  await send(bob, pb, 'claimProtocolFees', []);
  assert.equal(await balTrx(owner, treasuryAddr) - tBefore, owedP);
});

test('fees: creator splits fees between wallets and buyback-and-burn', async () => {
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  const w1 = tronWeb(NODE, keys[3]).defaultAddress.base58;
  const w2 = tronWeb(NODE, keys[4]).defaultAddress.base58;
  const pa = await alice.contract(A.PandexLaunchpad.abi, padAddr);
  // 50% w1, 30% w2, 20% buyback & burn
  const r0 = await send(alice, pa, 'createToken', ['Split Panda', 'SPLIT', '0x' + '44'.repeat(32), [w1, w2], [5000, 3000], 2000, 0, ZERO, 0, 0, deadline()], { callValue: Number(20n * SUN) });
  const addr = createdToken(alice, r0);
  const cfg = await pad.feeConfig(addr).call();
  assert.equal(Number(cfg.burnBps), 2000);

  const pb = await bob.contract(A.PandexLaunchpad.abi, padAddr);
  await send(bob, pb, 'buy', [addr, 0, deadline()], { callValue: Number(2000n * SUN) });
  const pot = big(await pad.creatorPot(addr).call()); // 10 TRX
  const b1 = await balTrx(bob, w1), b2 = await balTrx(bob, w2);
  const t = await token(bob, addr);
  const deadBefore = big(await t.balanceOf('T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb').call()).valueOf();
  const r = await send(bob, pb, 'distributeCreatorFees', [addr]);
  energy.push(['distribute (2 wallets + burn)', r.receipt.energy_usage_total]);
  const toBurn = pot * 2000n / 10000n;
  const toWallets = pot - toBurn;
  assert.equal(await balTrx(bob, w1) - b1, toWallets * 5000n / 8000n);
  assert.equal(await balTrx(bob, w2) - b2, toWallets - toWallets * 5000n / 8000n);
  const burnAddr = bob.address.fromHex('41000000000000000000000000000000000000dead');
  assert.ok(big(await t.balanceOf(burnAddr).call()) > 0n, 'tokens bought back and sent to the burn address');
  assert.equal(deadBefore, 0n);
});

test('fees: invalid fee configs are rejected', async () => {
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  const w1 = tronWeb(NODE, keys[3]).defaultAddress.base58;
  const w2 = tronWeb(NODE, keys[4]).defaultAddress.base58;
  const pa = await alice.contract(A.PandexLaunchpad.abi, padAddr);
  const tryCfg = (r, b, burn) => send(alice, pa, 'createToken', ['Bad', 'BAD', '0x' + '55'.repeat(32), r, b, burn, 0, ZERO, 0, 0, deadline()], { callValue: Number(20n * SUN) });
  await assert.rejects(tryCfg([w1], [9000], 0), /sum|REVERT/);            // does not add to 100%
  await assert.rejects(tryCfg([w1, w1], [5000, 5000], 0), /duplicate|REVERT/);
  await assert.rejects(tryCfg([w1, w2, alice.defaultAddress.base58, bob.defaultAddress.base58], [2500, 2500, 2500, 2500], 0), /fee config|REVERT/); // > 3
  await assert.rejects(tryCfg([padAddr], [10000], 0), /recipient|REVERT/); // launchpad itself
  await assert.rejects(tryCfg([w1], [0], 10000), /bps|REVERT/);
});

test('energy report', () => {
  console.log('\n  Energy per action (local TVM):');
  for (const [l, e] of energy) console.log('   ', l.padEnd(32), String(e).padStart(9));
});
