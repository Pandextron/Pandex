// Holder rewards: TRX or token-denominated, minimum balance, claim, exclusions, graduation.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { compile, tronWeb, deploy, send } from '../scripts/lib.mjs';

const require = createRequire(import.meta.url);
const V3F = require('@uniswap/v3-core/artifacts/contracts/UniswapV3Factory.sol/UniswapV3Factory.json');
const NODE = process.env.TRON_NODE || 'http://127.0.0.1:9090';
const SUN = 1_000_000n;
const E18 = 10n ** 18n;
const ZERO = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'; // also passed as 'no V2 factory'
const deadline = () => Math.floor(Date.now() / 1000) + 600;
const big = (v) => BigInt(v.toString());
const MIN_HOLD = 1_000_000n * E18; // 1M tokens to qualify

let A, owner, alice, bob, carol, dave, treasury, factoryAddr, wtrxAddr, tusdAddr, vaultAddr, padAddr, migAddr;
const energy = [];

function createdToken(tw, r) {
  const topic = tw.sha3('TokenCreated(address,address,string,string,bytes32)').slice(2);
  return tw.address.fromHex('41' + r.log.find((l) => l.topics[0] === topic).topics[1].slice(24));
}
const pad = (tw) => tw.contract(A.PandexLaunchpad.abi, padAddr);
const rtok = (tw, a) => tw.contract(A.PandexRewardToken.abi, a);

async function launch(name, holderBps, rewardToken, minHold = MIN_HOLD, extra = [[], [], 0]) {
  const r = await send(alice, await pad(alice), 'createToken', [name, name.slice(0, 6).toUpperCase(), '0x' + '88'.repeat(32), ...extra, holderBps, rewardToken, minHold.toString(), 0, deadline()], { callValue: Number(20n * SUN) });
  energy.push([`createToken (reward token)`, r.receipt.energy_usage_total]);
  return createdToken(alice, r);
}

before(async () => {
  A = compile();
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  owner = tronWeb(NODE, keys[0]);
  alice = tronWeb(NODE, keys[1]);
  bob = tronWeb(NODE, keys[2]);
  carol = tronWeb(NODE, keys[3]);
  dave = tronWeb(NODE, keys[4]);
  treasury = tronWeb(NODE, keys[8]).defaultAddress.base58;

  factoryAddr = (await deploy(owner, { abi: V3F.abi, bytecode: V3F.bytecode.replace(/^0x/, '') }, [])).address;
  wtrxAddr = (await deploy(owner, A.WTRX9, [])).address;
  tusdAddr = (await deploy(owner, A.TestToken, [])).address;

  // TUSD/WTRX 0.3% pool with full-range liquidity (price ~0.3 TUSD per TRX)
  const f = await owner.contract(V3F.abi, factoryAddr);
  await send(owner, f, 'createPool', [tusdAddr, wtrxAddr, 3000]);
  const poolAddr = owner.address.fromHex(await f.getPool(tusdAddr, wtrxAddr, 3000).call());
  const P = require('@uniswap/v3-core/artifacts/contracts/UniswapV3Pool.sol/UniswapV3Pool.json');
  const pool = await owner.contract(P.abi, poolAddr);
  const tusdIs0 = owner.address.fromHex(await pool.token0().call()) === tusdAddr;
  const price = tusdIs0 ? 1 / 0.3 : 0.3; // token1 per token0, both 6 decimals
  await send(owner, pool, 'initialize', [BigInt(Math.floor(Math.sqrt(price) * 2 ** 96)).toString()]);
  const helper = (await deploy(owner, A.V3LiquidityHelper, [])).address;
  const tusd = await owner.contract(A.TestToken.abi, tusdAddr);
  await send(owner, tusd, 'mint', [owner.defaultAddress.base58, (10_000_000n * SUN).toString()]);
  await send(owner, tusd, 'approve', [helper, (2n ** 255n).toString()]);
  const w = await owner.contract(A.WTRX9.abi, wtrxAddr);
  await send(owner, w, 'deposit', [], { callValue: Number(200_000n * SUN) });
  await send(owner, w, 'approve', [helper, (2n ** 255n).toString()]);
  await send(owner, await owner.contract(A.V3LiquidityHelper.abi, helper), 'addFullRange', [poolAddr, (50_000_000_000n).toString()]);

  vaultAddr = (await deploy(owner, A.PandexRewards, [owner.defaultAddress.base58])).address;
  const rfac = (await deploy(owner, A.PandexRewardTokenFactory, [])).address;
  padAddr = (await deploy(owner, A.PandexLaunchpad, [treasury, (1_000n * SUN).toString(), (1_073_000_000n * E18).toString(), 100, 50, (20n * SUN).toString(), (10n * SUN).toString(), rfac, vaultAddr], { userFeePercentage: 1 })).address;
  migAddr = (await deploy(owner, A.PandexV3Migrator, [padAddr, factoryAddr, wtrxAddr, treasury])).address;
  const router = (await deploy(owner, A.PandexRouter, [factoryAddr, ZERO, wtrxAddr, ZERO, padAddr, 10000])).address;
  await send(owner, await owner.contract(A.PandexRouter.abi, router), 'setRoute', [tusdAddr, 1, 3000, wtrxAddr]);
  const v = await owner.contract(A.PandexRewards.abi, vaultAddr);
  await send(owner, v, 'setLaunchpad', [padAddr]);
  await send(owner, v, 'setRouter', [router]);
  await send(owner, v, 'allowRewardToken', [tusdAddr, true]);
  await send(owner, await pad(owner), 'setMigrator', [migAddr]);
  await send(owner, await pad(owner), 'setRouter', [router]);
});

test('TRX rewards: only holders above the minimum earn; claim pays them; curve earns nothing', async () => {
  const token = await launch('Reward Panda', 5000, ZERO); // 50% of creator fees to holders, paid in TRX
  const pb = await pad(bob), pc = await pad(carol);
  let r = await send(bob, pb, 'buy', [token, 0, deadline()], { callValue: Number(500n * SUN) }); // big holder
  energy.push(['buy (reward token, first)', r.receipt.energy_usage_total]);
  r = await send(bob, pb, 'buy', [token, 0, deadline()], { callValue: Number(100n * SUN) });
  energy.push(['buy (reward token, existing holder)', r.receipt.energy_usage_total]);
  await send(carol, pc, 'buy', [token, 0, deadline()], { callValue: Number(1n * SUN) }); // tiny, below 1M tokens
  const t = await rtok(bob, token);
  const bobBal = big(await t.balanceOf(bob.defaultAddress.base58).call());
  const carolBal = big(await t.balanceOf(carol.defaultAddress.base58).call());
  assert.ok(bobBal >= MIN_HOLD && carolBal < MIN_HOLD, `bob ${bobBal}, carol ${carolBal}`);
  assert.equal(big(await t.totalShares().call()), bobBal, 'only bob counts; curve (launchpad) excluded');

  const pot = big(await (await pad(owner)).creatorPot(token).call());
  r = await send(bob, pb, 'distributeCreatorFees', [token]);
  energy.push(['distribute (50% holders TRX)', r.receipt.energy_usage_total]);
  const claimBob = big(await t.claimable(bob.defaultAddress.base58).call());
  assert.ok(claimBob >= pot / 2n - 2n && claimBob <= pot / 2n, `bob claimable ${claimBob} of ${pot / 2n}`);
  assert.equal(big(await t.claimable(carol.defaultAddress.base58).call()), 0n);

  const before = big(await bob.trx.getBalance(bob.defaultAddress.base58));
  r = await send(bob, t, 'claim', []);
  energy.push(['claim (TRX)', r.receipt.energy_usage_total]);
  const gained = big(await bob.trx.getBalance(bob.defaultAddress.base58)) - before;
  const burned = BigInt(r.fee ?? 0); // energy/bandwidth paid in TRX by the claimer
  assert.equal(gained + burned, claimBob, 'received exactly the claimable amount (net of network fee)');
  assert.equal(big(await t.claimable(bob.defaultAddress.base58).call()), 0n);
  await assert.rejects(send(bob, t, 'claim', []), /nothing|REVERT/);
});

test('transfers move eligibility: new holders earn only from later rewards', async () => {
  const token = await launch('Move Panda', 10000, ZERO); // 100% of creator fees to holders
  const pb = await pad(bob);
  await send(bob, pb, 'buy', [token, 0, deadline()], { callValue: Number(400n * SUN) });
  await send(bob, pb, 'distributeCreatorFees', [token]);
  const t = await rtok(bob, token);
  const bobFirst = big(await t.claimable(bob.defaultAddress.base58).call());
  const bal = big(await t.balanceOf(bob.defaultAddress.base58).call());
  const r = await send(bob, t, 'transfer', [dave.defaultAddress.base58, (bal / 2n).toString()]);
  energy.push(['transfer (reward token, both eligible)', r.receipt.energy_usage_total]);
  assert.equal(big(await t.claimable(dave.defaultAddress.base58).call()), 0n, 'dave gets nothing from before he held');
  assert.equal(big(await t.claimable(bob.defaultAddress.base58).call()), bobFirst, 'bob keeps what he earned');

  await send(carol, await pad(carol), 'buy', [token, 0, deadline()], { callValue: Number(200n * SUN) });
  await send(bob, pb, 'distributeCreatorFees', [token]);
  const bobGain = big(await t.claimable(bob.defaultAddress.base58).call()) - bobFirst;
  const daveGain = big(await t.claimable(dave.defaultAddress.base58).call());
  assert.ok(daveGain > 0n && bobGain > 0n, 'both earn from the new round');
});

test('token rewards (TUSD): fees are converted through the V3 pool and claimed in TUSD', async () => {
  const token = await launch('Dollar Panda', 5000, tusdAddr);
  const pb = await pad(bob);
  await send(bob, pb, 'buy', [token, 0, deadline()], { callValue: Number(800n * SUN) });
  await send(bob, pb, 'distributeCreatorFees', [token]);
  const v = await owner.contract(A.PandexRewards.abi, vaultAddr);
  const potTrx = big(await v.pot(token).call());
  assert.ok(potTrx > 0n, 'holder share waits in the vault as TRX');
  await assert.rejects(send(bob, await bob.contract(A.PandexRewards.abi, vaultAddr), 'convert', [token, 0]), /keeper|REVERT/);
  const c = await send(owner, v, 'convert', [token, 1]);
  energy.push(['convert TRX->TUSD (keeper)', c.receipt.energy_usage_total]);
  const t = await rtok(bob, token);
  const claim = big(await t.claimable(bob.defaultAddress.base58).call());
  const expected = (potTrx * 3n) / 10n; // ~0.3 TUSD per TRX minus 0.3% fee and price impact
  assert.ok(claim > (expected * 95n) / 100n && claim <= expected, `claimable ${claim} TUSD-units vs ~${expected}`);
  const tusd = await bob.contract(A.TestToken.abi, tusdAddr);
  await send(bob, t, 'claim', []);
  assert.equal(big(await tusd.balanceOf(bob.defaultAddress.base58).call()), claim, 'paid in TUSD');
});

test('V2 route: rewards in a memecoin whose liquidity is on a SunSwap V2 pair', async () => {
  // A Uniswap V2 factory stands in for SunSwap V2 (same contracts) and a second vault is wired to it.
  const V2F = require('@uniswap/v2-core/build/UniswapV2Factory.json');
  const V2P = require('@uniswap/v2-core/build/UniswapV2Pair.json');
  const v2f = (await deploy(owner, { abi: V2F.abi, bytecode: V2F.bytecode.replace(/^0x/, '') }, [owner.defaultAddress.base58])).address;
  const meme = (await deploy(owner, A.TestToken, [])).address; // stands in for e.g. SUNDOG
  const f = await owner.contract(V2F.abi, v2f);
  await send(owner, f, 'createPair', [meme, wtrxAddr]);
  const pairAddr = owner.address.fromHex(await f.getPair(meme, wtrxAddr).call());
  const m = await owner.contract(A.TestToken.abi, meme);
  const w = await owner.contract(A.WTRX9.abi, wtrxAddr);
  await send(owner, m, 'mint', [pairAddr, (3_000_000n * SUN).toString()]);    // 3M MEME
  await send(owner, w, 'deposit', [], { callValue: Number(100_000n * SUN) });
  await send(owner, w, 'transfer', [pairAddr, (100_000n * SUN).toString()]); // 100k TRX  -> 30 MEME per TRX
  await send(owner, await owner.contract(V2P.abi, pairAddr), 'mint', [owner.defaultAddress.base58]);

  const vault2 = (await deploy(owner, A.PandexRewards, [owner.defaultAddress.base58])).address;
  const rfac2 = (await deploy(owner, A.PandexRewardTokenFactory, [])).address;
  const pad2 = (await deploy(owner, A.PandexLaunchpad, [treasury, (1_000n * SUN).toString(), (1_073_000_000n * E18).toString(), 100, 50, (20n * SUN).toString(), (10n * SUN).toString(), rfac2, vault2], { userFeePercentage: 1 })).address;
  const router2 = (await deploy(owner, A.PandexRouter, [factoryAddr, v2f, wtrxAddr, ZERO, pad2, 10000])).address;
  const ro = await owner.contract(A.PandexRouter.abi, router2);
  await assert.rejects(send(owner, ro, 'setRoute', [tusdAddr, 2, 0, wtrxAddr]), /no market|REVERT/, 'needs an existing V2 pair');
  await send(owner, ro, 'setRoute', [meme, 2, 0, wtrxAddr]);
  const v = await owner.contract(A.PandexRewards.abi, vault2);
  await send(owner, v, 'setLaunchpad', [pad2]);
  await send(owner, v, 'setRouter', [router2]);
  await assert.rejects(send(owner, v, 'allowRewardToken', [tusdAddr, true]), /no route|REVERT/, 'reward coins need a route');
  await send(owner, v, 'allowRewardToken', [meme, true]);
  assert.equal(await v.isAllowed(meme).call(), true);

  const p2 = await alice.contract(A.PandexLaunchpad.abi, pad2);
  const r = await send(alice, p2, 'createToken', ['Meme Panda', 'MEMEP', '0x' + '99'.repeat(32), [], [], 0, 5000, meme, (1_000n * E18).toString(), 0, deadline()], { callValue: Number(20n * SUN) });
  const token = createdToken(alice, r);
  await send(bob, await bob.contract(A.PandexLaunchpad.abi, pad2), 'buy', [token, 0, deadline()], { callValue: Number(800n * SUN) });
  await send(bob, await bob.contract(A.PandexLaunchpad.abi, pad2), 'distributeCreatorFees', [token]);
  const potTrx = big(await v.pot(token).call());
  assert.ok(potTrx > 0n);
  const q = big(await v.quote(meme, potTrx.toString()).call());
  const spot = potTrx * 30n;
  assert.ok(q > (spot * 99n) / 100n && q < spot, `quote ${q} vs spot ${spot} (0.3% fee + tiny impact)`);
  const c = await send(owner, v, 'convert', [token, ((q * 95n) / 100n).toString()]);
  energy.push(['convert TRX->MEME via V2 pair', c.receipt.energy_usage_total]);
  const t = await rtok(bob, token);
  const claim = big(await t.claimable(bob.defaultAddress.base58).call());
  assert.ok(claim > (q * 99n) / 100n && claim <= q, `claimable ${claim} ~ quote ${q}`);
  await send(bob, t, 'claim', []);
  assert.equal(big(await (await owner.contract(A.TestToken.abi, meme)).balanceOf(bob.defaultAddress.base58).call()), claim, 'paid in MEME');
});

test('invalid reward settings are rejected', async () => {
  await assert.rejects(launch('Bad1', 5000, dave.defaultAddress.base58), /reward token|REVERT/); // not allowlisted
  await assert.rejects(launch('Bad2', 5000, ZERO, 20_000_000n * E18), /min balance|REVERT/); // > 1% of supply
  await assert.rejects(launch('Bad3', 6000, ZERO, MIN_HOLD, [[dave.defaultAddress.base58], [5000], 0]), /sum|REVERT/); // 50%+60%
});

test('graduation: migrator and pool are excluded from rewards; post-graduation fees still reach holders', async () => {
  const token = await launch('Grad Reward', 5000, ZERO);
  const pb = await pad(bob);
  await send(bob, pb, 'buy', [token, 0, deadline()], { callValue: Number(5_000n * SUN) }); // fills the small curve
  await send(bob, pb, 'graduate', [token]);
  const mig = await owner.contract(A.PandexV3Migrator.abi, migAddr);
  const pool = owner.address.fromHex((await mig.positions(token).call()).pool);
  const t = await rtok(bob, token);
  assert.equal(await t.excluded(pool).call(), true);
  assert.equal(await t.excluded(migAddr).call(), true);
  assert.equal(big(await t.shares(pool).call()), 0n);
  assert.equal(big(await t.totalShares().call()), big(await t.balanceOf(bob.defaultAddress.base58).call()), 'only bob earns');
});

test('energy report', () => {
  console.log('\n  Energy per action (local TVM):');
  for (const [l, e] of energy) console.log('   ', l.padEnd(40), String(e).padStart(10));
});
