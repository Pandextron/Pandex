// Local full stack on tronbox/tre: V3 factory (Uniswap v3-core = SunSwap V3 codebase), WTRX, launchpad, migrator.
//   node scripts/dev-stack.mjs   -> deployments/local.json
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { compile, tronWeb, deploy, send } from './lib.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.env.TRON_NODE || 'http://127.0.0.1:9090';
const SUN = 1_000_000n;
const E18 = 10n ** 18n;

const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
const owner = tronWeb(NODE, keys[0]);
const treasury = tronWeb(NODE, keys[3]).defaultAddress.base58;
const A = compile();
const V3F = require('@uniswap/v3-core/artifacts/contracts/UniswapV3Factory.sol/UniswapV3Factory.json');

const factory = await deploy(owner, { abi: V3F.abi, bytecode: V3F.bytecode.replace(/^0x/, '') }, []);
const wtrx = await deploy(owner, A.WTRX9, []);
const vault = await deploy(owner, A.PandexRewards, [owner.defaultAddress.base58]);
const rfac = await deploy(owner, A.PandexRewardTokenFactory, []);
const pad = await deploy(owner, A.PandexLaunchpad, [treasury, (35_000n * SUN).toString(), (1_073_000_000n * E18).toString(), 100, 50, (20n * SUN).toString(), (300n * SUN).toString(), rfac.address, vault.address], { userFeePercentage: 1 });
await send(owner, await owner.contract(A.PandexRewards.abi, vault.address), 'setLaunchpad', [pad.address]);
const mig = await deploy(owner, A.PandexV3Migrator, [pad.address, factory.address, wtrx.address, treasury], { userFeePercentage: 1 });
await send(owner, await owner.contract(A.PandexLaunchpad.abi, pad.address), 'setMigrator', [mig.address]);

// Test reward token (TUSD) with a TUSD/WTRX 0.3% V3 pool, allowlisted for holder rewards.
const P = require('@uniswap/v3-core/artifacts/contracts/UniswapV3Pool.sol/UniswapV3Pool.json');
const tusd = await deploy(owner, A.TestToken, []);
const f = await owner.contract(V3F.abi, factory.address);
await send(owner, f, 'createPool', [tusd.address, wtrx.address, 3000]);
const poolAddr = owner.address.fromHex(await f.getPool(tusd.address, wtrx.address, 3000).call());
const pool = await owner.contract(P.abi, poolAddr);
const tusdIs0 = owner.address.fromHex(await pool.token0().call()) === tusd.address;
await send(owner, pool, 'initialize', [BigInt(Math.floor(Math.sqrt(tusdIs0 ? 1 / 0.3 : 0.3) * 2 ** 96)).toString()]);
const helper = await deploy(owner, A.V3LiquidityHelper, []);
const tc = await owner.contract(A.TestToken.abi, tusd.address);
await send(owner, tc, 'mint', [owner.defaultAddress.base58, (10_000_000n * SUN).toString()]);
await send(owner, tc, 'approve', [helper.address, (2n ** 255n).toString()]);
const wc = await owner.contract(A.WTRX9.abi, wtrx.address);
await send(owner, wc, 'deposit', [], { callValue: Number(200_000n * SUN) });
await send(owner, wc, 'approve', [helper.address, (2n ** 255n).toString()]);
await send(owner, await owner.contract(A.V3LiquidityHelper.abi, helper.address), 'addFullRange', [poolAddr, '50000000000']);
const vc = await owner.contract(A.PandexRewards.abi, vault.address);
await send(owner, vc, 'setPayoutTerms', ['T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', (2n * SUN).toString(), (100_000n).toString()]); // TRX: auto at 2 TRX, 0.1 fee
await send(owner, vc, 'setPayoutTerms', [tusd.address, (2n * SUN).toString(), (100_000n).toString()]);
// Router: TUSD plays USDT (the second hub); TBTC has liquidity only against TUSD, like BTC on TRON.
const zap = await deploy(owner, A.PandexRouter, [factory.address, 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', wtrx.address, tusd.address, pad.address, 10000]);
const rc = await owner.contract(A.PandexRouter.abi, zap.address);
await send(owner, await owner.contract(A.PandexLaunchpad.abi, pad.address), 'setRouter', [zap.address]);
await send(owner, vc, 'setRouter', [zap.address]);
await send(owner, rc, 'setRoute', [tusd.address, 1, 3000, wtrx.address]);
await send(owner, rc, 'setSwapFee', [50, treasury]); // 0.5% on Swap-page swaps
await send(owner, rc, 'setFeeExempt', [vault.address, true]);
const tbtc = await deploy(owner, A.TestToken, []);
const bc = await owner.contract(A.TestToken.abi, tbtc.address);
await send(owner, bc, 'mint', [owner.defaultAddress.base58, (1_000_000n * SUN).toString()]);
await send(owner, bc, 'approve', [helper.address, (2n ** 255n).toString()]);
await send(owner, f, 'createPool', [tbtc.address, tusd.address, 3000]);
const bPoolAddr = owner.address.fromHex(await f.getPool(tbtc.address, tusd.address, 3000).call());
const bPool = await owner.contract(P.abi, bPoolAddr);
const btcIs0 = owner.address.fromHex(await bPool.token0().call()) === tbtc.address;
await send(owner, bPool, 'initialize', [BigInt(Math.floor(Math.sqrt(btcIs0 ? 100 : 1 / 100) * 2 ** 96)).toString()]); // 100 TUSD per TBTC
await send(owner, await owner.contract(A.V3LiquidityHelper.abi, helper.address), 'addFullRange', [bPoolAddr, '5000000000']);
await send(owner, rc, 'setRoute', [tbtc.address, 1, 3000, tusd.address]);
for (const t of [tusd.address, tbtc.address]) await send(owner, vc, 'allowRewardToken', [t, true]);
await send(owner, vc, 'setPayoutTerms', [tbtc.address, (20_000n).toString(), (1_000n).toString()]);
await send(owner, await owner.contract(A.PandexLaunchpad.abi, pad.address), 'setQuote', [tbtc.address, (105n * SUN).toString()]); // 35k TRX ~ 105 TBTC
// TUSD doubles as a pair token locally: 0.3 TUSD per TRX, so 35k TRX virtual = 10,500 TUSD virtual.
await send(owner, await owner.contract(A.PandexLaunchpad.abi, pad.address), 'setQuote', [tusd.address, (10_500n * SUN).toString()]);

const out = {
  network: 'local', node: NODE, launchpad: pad.address, startBlock: pad.receipt.blockNumber,
  migrator: mig.address, rewardsVault: vault.address, rewardTokenFactory: rfac.address, keeper: owner.defaultAddress.base58,
  v3Factory: factory.address, wtrx: wtrx.address, treasury, testRewardToken: tusd.address, testBtc: tbtc.address, keeperKey: keys[0], zap: zap.address, router: zap.address,
};
fs.mkdirSync(path.join(ROOT, 'deployments'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'deployments', 'local.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
