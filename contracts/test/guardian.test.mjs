// Beta brake: the guardian can pause trading (never move funds), can renounce, and loses all power at expiry.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { compile, tronWeb, deploy, send } from '../scripts/lib.mjs';

const NODE = process.env.TRON_NODE || 'http://127.0.0.1:9090';
const SUN = 1_000_000n;
const E18 = 10n ** 18n;
const ZERO = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb';
const deadline = () => Math.floor(Date.now() / 1000) + 600;
const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
let A, owner, alice, bob, treasury;

async function stack() {
  const pad = (await deploy(owner, A.TestLaunchpad, [treasury, (1_000n * SUN).toString(), (1_073_000_000n * E18).toString(), 100, 50, (20n * SUN).toString(), (10n * SUN).toString(), ZERO, ZERO], { userFeePercentage: 1 })).address;
  const r = await send(alice, await alice.contract(A.TestLaunchpad.abi, pad), 'createToken',
    ['Brake Panda', 'BRAKE', '0x' + '66'.repeat(32), [], [], 0, 0, ZERO, 0, 0, deadline()], { callValue: Number(20n * SUN) });
  const topic = alice.sha3('TokenCreated(address,address,string,string,bytes32)').slice(2);
  const token = alice.address.fromHex('41' + r.log.find((l) => l.topics[0] === topic).topics[1].slice(24));
  return { pad, token };
}

before(async () => {
  A = compile();
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  [owner, alice, bob] = keys.slice(0, 3).map((k) => tronWeb(NODE, k));
  treasury = tronWeb(NODE, keys[8]).defaultAddress.base58;
});

test('guardian pauses and unpauses trading; nobody else can; renounce ends it for good', async () => {
  const { pad, token } = await stack();
  const po = await owner.contract(A.TestLaunchpad.abi, pad), pb = await bob.contract(A.TestLaunchpad.abi, pad);
  await send(bob, pb, 'buy', [token, 0, deadline()], { callValue: Number(50n * SUN) });
  await assert.rejects(send(bob, pb, 'setTradingPaused', [true]), /guardian|REVERT/);
  await send(owner, po, 'setTradingPaused', [true]);
  assert.equal(await po.isTradingPaused().call(), true);
  await assert.rejects(send(bob, pb, 'buy', [token, 0, deadline()], { callValue: Number(10n * SUN) }), /trading paused|REVERT/);
  await assert.rejects(send(bob, pb, 'sell', [token, (1000n * E18).toString(), 0, deadline()]), /trading paused|REVERT/);
  await assert.rejects(send(bob, pb, 'distributeCreatorFees', [token]), /trading paused|REVERT/);
  const fnNames = A.TestLaunchpad.abi.filter((x) => x.type === 'function').map((x) => x.name);
  assert.ok(!fnNames.some((n) => /rescue|sweep|emergencyWithdraw|withdrawAll/i.test(n)), 'no way to pull funds');
  await send(owner, po, 'setTradingPaused', [false]);
  await send(bob, pb, 'sell', [token, (1000n * E18).toString(), 0, deadline()]);

  await send(owner, po, 'setTradingPaused', [true]);
  await send(owner, po, 'renounceGuardian', []);
  assert.equal(await po.isTradingPaused().call(), false, 'renounce lifts the pause');
  assert.equal(owner.address.fromHex(await po.guardian().call()), ZERO);
  await assert.rejects(send(owner, po, 'setTradingPaused', [true]), /guardian|REVERT/);
  await assert.rejects(send(owner, po, 'setGuardian', [bob.defaultAddress.base58]), /guardian gone|REVERT/);
  await send(bob, pb, 'buy', [token, 0, deadline()], { callValue: Number(10n * SUN) });
});

test('guardian power expires on its own and an active pause is lifted', async () => {
  const { pad, token } = await stack();
  const po = await owner.contract(A.TestLaunchpad.abi, pad), pb = await bob.contract(A.TestLaunchpad.abi, pad);
  await send(owner, po, 'setTradingPaused', [true]);
  await assert.rejects(send(bob, pb, 'buy', [token, 0, deadline()], { callValue: Number(10n * SUN) }), /trading paused|REVERT/);
  const expiry = Number(await po.guardianExpiry().call());
  while (Date.now() / 1000 < expiry + 4) await sleep(3);
  await send(bob, pb, 'buy', [token, 0, deadline()], { callValue: Number(10n * SUN) }); // new block: past expiry
  assert.equal(await po.isTradingPaused().call(), false);
  await assert.rejects(send(owner, po, 'setTradingPaused', [true]), /guardian expired|REVERT/);
});
