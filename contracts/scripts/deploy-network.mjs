// Deploy Pandex (launchpad, SunSwap V3 migrator, rewards vault, trading router) to a public network.
//
//   NETWORK=nile DEPLOYER_KEY=<hex> TREASURY=<T...> node scripts/deploy-network.mjs
//
// Nile uses small curve reserves so a curve can be filled with faucet TRX and graduation tested end to end.
// Mainnet values must be set explicitly (no defaults) and TREASURY must be a multisig.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, tronWeb, deploy, send } from './lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SUN = 1_000_000n;
const E18 = 10n ** 18n;

const NETWORKS = {
  nile: {
    node: 'https://nile.trongrid.io',
    v3Factory: 'TUTGcsGDRScK1gsDPMELV2QZxeESWb1Gac', // SunSwap V3 factory (Nile)
    v2Factory: process.env.V2_FACTORY || null, // SunSwap V2 factory on Nile (set V2_FACTORY to enable V2 reward routes)
    wtrx: 'TYsbWxNnyTgsZaTFaue9hqpxkU3Fkco94a', // WTRX used by SunSwap on Nile
    virtualTrx: 500n, // TRX; curve fills with ~1.5k TRX on testnet
    createFee: 20n,
    migrationFee: 10n,
    usdt: 'TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', // second routing hub (Nile test USDT)
    // Router routes [coin, kind (1 = V3, 2 = V2), V3 fee, hub ('WTRX' | 'USDT')], checked 2026-11-29
    routes: [['TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', 1, 500, 'WTRX'], ['TWrZRHY9aKQZcyjpovdH6qeCEyYZrRQDZt', 1, 3000, 'WTRX']], // USDT, SUN
    rewardTokens: ['TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', 'TWrZRHY9aKQZcyjpovdH6qeCEyYZrRQDZt'], // USDT, SUN
    pairTokens: ['TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', 'TWrZRHY9aKQZcyjpovdH6qeCEyYZrRQDZt'], // USDT, SUN
    // Automatic payout terms [reward token ('' = TRX), min payout, fee per payout] in raw units (fee <= 10% of min)
    payoutTerms: [['', 20_000_000n, 1_500_000n], ['TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', 30_000_000n, 3_000_000n], ['TWrZRHY9aKQZcyjpovdH6qeCEyYZrRQDZt', 1000n * E18, 60n * E18]],
  },
  mainnet: {
    node: 'https://api.trongrid.io',
    v3Factory: 'TThJt8zaJzJMhCEScH7zWKnp5buVZqys9x', // SunSwap V3 factory (mainnet)
    v2Factory: 'TKWJdrQkqHisa1X8HUdHEfREvTzw4pMAaY', // SunSwap V2 factory (mainnet): most memecoin liquidity
    wtrx: 'TNUC9Qb1rRpS5CbWLmNMxXBjyFoydXjWFR', // WTRX (mainnet)
    virtualTrx: null, createFee: null, migrationFee: null, // must be given explicitly
    usdt: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', // second routing hub: much TRON liquidity is against USDT
    // Router routes, each coin through its deepest market (checked 2026-12-02, USD on the TRX/USDT side):
    // USDT V3 0.05% vs TRX ~$45M; V2 vs TRX: HTX ~$31M, SUN ~$7.2M, JST ~$3.9M, SUNDOG ~$125k;
    // V2 vs USDT: BTC ~$1.04M, BTT ~$1.8M, NFT ~$1.9M, WIN ~$1.1M. Re-check before deploy.
    routes: [
      ['TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 1, 500, 'WTRX'], // USDT
      ['TUPM7K8REVzD2UdV4R5fe5M8XbnR2DdoJ6', 2, 0, 'WTRX'],   // HTX
      ['TSSMHYeV2uE9qYH95DqyoCuNCzEL1NvU3S', 2, 0, 'WTRX'],   // SUN
      ['TCFLL5dx5ZJdKnWuesXxi1VPwjLVmWZZy9', 2, 0, 'WTRX'],   // JST
      ['TXL6rJbvmjD46zeN1JssfgxvSo99qC8MRT', 2, 0, 'WTRX'],   // SUNDOG
      ['TN3W4H6rK2ce4vX9YnFQHwKENnHjoxb3m9', 2, 0, 'USDT'],   // BTC (wrapped, custodial)
      ['TAFjULxiVgT4qWk6UZwjqwZXTSaGaqnVp4', 2, 0, 'USDT'],   // BTT
      ['TFczxzPhnThNSqr5by8tvxsdCFRRz6cPNq', 2, 0, 'USDT'],   // NFT (APENFT)
      ['TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7', 2, 0, 'USDT'],   // WIN
    ],
    rewardTokens: [
      'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 'TSSMHYeV2uE9qYH95DqyoCuNCzEL1NvU3S', 'TCFLL5dx5ZJdKnWuesXxi1VPwjLVmWZZy9', 'TUPM7K8REVzD2UdV4R5fe5M8XbnR2DdoJ6',
      'TN3W4H6rK2ce4vX9YnFQHwKENnHjoxb3m9', 'TAFjULxiVgT4qWk6UZwjqwZXTSaGaqnVp4', 'TFczxzPhnThNSqr5by8tvxsdCFRRz6cPNq', 'TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7',
      'TXL6rJbvmjD46zeN1JssfgxvSo99qC8MRT',
    ], // USDT, SUN, JST, HTX, BTC, BTT, NFT, WIN, SUNDOG
    // Pair coins (a pair coin needs depth for TRX buys and graduation; see docs/research/pairs-liquidity.md)
    pairTokens: ['TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 'TSSMHYeV2uE9qYH95DqyoCuNCzEL1NvU3S', 'TCFLL5dx5ZJdKnWuesXxi1VPwjLVmWZZy9', 'TUPM7K8REVzD2UdV4R5fe5M8XbnR2DdoJ6', 'TN3W4H6rK2ce4vX9YnFQHwKENnHjoxb3m9'], // USDT, SUN, JST, HTX, BTC
    payoutTerms: [], // set explicitly before mainnet
  },
};

const name = process.env.NETWORK;
const net = NETWORKS[name];
if (!net) throw new Error('NETWORK must be one of ' + Object.keys(NETWORKS).join(', '));
const key = process.env.DEPLOYER_KEY;
const treasury = process.env.TREASURY;
if (!key || !treasury) throw new Error('DEPLOYER_KEY and TREASURY are required');
const pick = (envName, def) => {
  const v = process.env[envName] ?? (def === null ? undefined : String(def));
  if (v === undefined) throw new Error(`${envName} is required on ${name}`);
  return BigInt(v);
};
const virtualTrx = pick('VIRTUAL_TRX', net.virtualTrx) * SUN;
const createFee = pick('CREATE_FEE_TRX', net.createFee) * SUN;
const migrationFee = pick('MIGRATION_FEE_TRX', net.migrationFee) * SUN;
const virtualToken = 1_073_000_000n * E18;

const tw = tronWeb(process.env.TRON_NODE || net.node, key);
console.log('deployer', tw.defaultAddress.base58, 'balance', Number(await tw.trx.getBalance(tw.defaultAddress.base58)) / 1e6, 'TRX');
const A = compile();
const keeper = process.env.KEEPER || tw.defaultAddress.base58; // hot key that may only distribute/convert
// Resume after a failed run (e.g. the deployer ran out of TRX): RESUME_VAULT, RESUME_RFAC, RESUME_PAD, RESUME_MIG
// reuse those contracts and skip their setup steps, which already went through.
const resumed = process.env.RESUME_VAULT && process.env.RESUME_RFAC && process.env.RESUME_PAD && process.env.RESUME_MIG;
let vault, rfac, pad, mig;
if (resumed) {
  vault = { address: process.env.RESUME_VAULT }; rfac = { address: process.env.RESUME_RFAC }; mig = { address: process.env.RESUME_MIG };
  pad = { address: process.env.RESUME_PAD, receipt: { blockNumber: Number(process.env.RESUME_START_BLOCK || 0) } };
  if (!pad.receipt.blockNumber) throw new Error('RESUME_START_BLOCK (the launchpad deploy block) is required when resuming');
  console.log('resuming with', { vault: vault.address, rfac: rfac.address, pad: pad.address, mig: mig.address });
} else {
  vault = await deploy(tw, A.PandexRewards, [keeper], { userFeePercentage: 100 });
  console.log('rewards vault', vault.address);
  // The reward-token factory has no owner or launchpad binding (the caller becomes each token's launchpad),
  // so a previous deployment can be reused: REUSE_RFAC=T...
  rfac = process.env.REUSE_RFAC ? { address: process.env.REUSE_RFAC } : await deploy(tw, A.PandexRewardTokenFactory, [], { userFeePercentage: 100 });
  console.log('reward token factory', rfac.address);
  pad = await deploy(tw, A.PandexLaunchpad, [treasury, virtualTrx.toString(), virtualToken.toString(), 100, 50, createFee.toString(), migrationFee.toString(), rfac.address, vault.address], { userFeePercentage: 100 });
  await send(tw, await tw.contract(A.PandexRewards.abi, vault.address), 'setLaunchpad', [pad.address]);
  console.log('launchpad', pad.address);
  mig = await deploy(tw, A.PandexV3Migrator, [pad.address, net.v3Factory, net.wtrx, treasury], { userFeePercentage: 100 });
  console.log('migrator', mig.address);
  await send(tw, await tw.contract(A.PandexLaunchpad.abi, pad.address), 'setMigrator', [mig.address]);

  const vc = await tw.contract(A.PandexRewards.abi, vault.address);
  for (const [rt, min, fee] of net.payoutTerms ?? []) {
    await send(tw, vc, 'setPayoutTerms', [rt || 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', min.toString(), fee.toString()]);
    console.log('payout terms', rt || 'TRX', String(min), String(fee));
  }
}
const Z = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb';
const router = process.env.RESUME_ROUTER ? { address: process.env.RESUME_ROUTER }
  : await deploy(tw, A.PandexRouter, [net.v3Factory, net.v2Factory || Z, net.wtrx, net.usdt || Z, pad.address, 10000], { userFeePercentage: 100 });
console.log('router', router.address);
const rc = await tw.contract(A.PandexRouter.abi, router.address);
const pc = await tw.contract(A.PandexLaunchpad.abi, pad.address);
const vc2 = await tw.contract(A.PandexRewards.abi, vault.address);
const hubOf = (h) => (h === 'USDT' ? net.usdt : net.wtrx);
const sameAddr = (a, b) => tw.address.fromHex(a) === b;
if (!sameAddr(await pc.router().call(), router.address)) await send(tw, pc, 'setRouter', [router.address]);
if (!sameAddr(await vc2.router().call(), router.address)) await send(tw, vc2, 'setRouter', [router.address]);
// Swap page fee (0.5%, max 1%) to the treasury; the rewards vault's conversions are exempt.
const swapFeeBps = Number(process.env.SWAP_FEE_BPS ?? 50);
if (Number(await rc.swapFeeBps().call()) !== swapFeeBps) { await send(tw, rc, 'setSwapFee', [swapFeeBps, treasury]); console.log('swap fee', swapFeeBps, 'bps to', treasury); }
if (!(await rc.feeExempt(vault.address).call())) { await send(tw, rc, 'setFeeExempt', [vault.address, true]); console.log('vault exempt from swap fee'); }
for (const [t, kind, fee, hub] of net.routes ?? []) {
  try { await send(tw, rc, 'setRoute', [t, kind, fee, hubOf(hub)]); console.log('route', t, kind === 1 ? `V3 ${fee}` : 'V2', 'via', hub); }
  catch (e) { console.log('skip route', t, e.message); }
}
for (const rt of net.rewardTokens ?? []) {
  try { await send(tw, vc2, 'allowRewardToken', [rt, true]); console.log('allowed reward coin', rt); }
  catch (e) { console.log('skip reward coin', rt, e.message); }
}
// Pairing: each pair coin's virtual reserve = virtualTrx valued in that coin at today's price (router quote, fees
// added back approximately), so paired curves graduate at about the same market cap as TRX curves.
for (const q of net.pairTokens ?? []) {
  try {
    const p = await rc.path(Z, q).call();
    const outQ = BigInt((await rc.quote(Z, q, virtualTrx.toString()).call()).toString());
    if (outQ === 0n) throw new Error('no route/price');
    const virtualQuote = (outQ * 1000n ** BigInt(p.length - 1)) / 997n ** BigInt(p.length - 1);
    await send(tw, pc, 'setQuote', [q, virtualQuote.toString()]);
    console.log('pair coin', q, 'virtual', virtualQuote.toString());
  } catch (e) { console.log('skip pair coin', q, e.message); }
}

const out = {
  network: name, node: net.node, launchpad: pad.address, migrator: mig.address, startBlock: pad.receipt.blockNumber,
  rewardsVault: vault.address, rewardTokenFactory: rfac.address, keeper, router: router.address, zap: router.address,
  v3Factory: net.v3Factory, wtrx: net.wtrx, treasury, deployer: tw.defaultAddress.base58,
  params: { virtualTrx: String(virtualTrx), virtualToken: String(virtualToken), feeBps: 100, creatorBps: 50, createFee: String(createFee), migrationFee: String(migrationFee) },
  deployedAt: new Date().toISOString(),
};
fs.mkdirSync(path.join(ROOT, 'deployments'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'deployments', `${name}.json`), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
