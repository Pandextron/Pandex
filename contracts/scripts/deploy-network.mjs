// Deploy Pandex (launchpad + SunSwap V3 migrator) to a public network.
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
    // Nile tokens with SunSwap V3 WTRX pools (tier with the most liquidity, checked 2026-11-29)
    rewardTokens: [['TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', 500], ['TWrZRHY9aKQZcyjpovdH6qeCEyYZrRQDZt', 3000]], // USDT, SUN
    zapRoutes: [['TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', 500], ['TWrZRHY9aKQZcyjpovdH6qeCEyYZrRQDZt', 3000]], // pay with USDT; SUN route for paired buys
    pairTokens: ['TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', 'TWrZRHY9aKQZcyjpovdH6qeCEyYZrRQDZt'], // USDT, SUN on Nile (routes above)
    // Automatic payout terms [reward token ('' = TRX), min payout, fee per payout] in raw units (fee <= 10% of min)
    payoutTerms: [['', 20_000_000n, 1_500_000n], ['TXYZopYRdj2D9XRtbG411XZZ3kM5VkAeBf', 30_000_000n, 3_000_000n], ['TWrZRHY9aKQZcyjpovdH6qeCEyYZrRQDZt', 1000n * E18, 60n * E18]],
  },
  mainnet: {
    node: 'https://api.trongrid.io',
    v3Factory: 'TThJt8zaJzJMhCEScH7zWKnp5buVZqys9x', // SunSwap V3 factory (mainnet)
    v2Factory: 'TKWJdrQkqHisa1X8HUdHEfREvTzw4pMAaY', // SunSwap V2 factory (mainnet): most memecoin liquidity
    wtrx: 'TNUC9Qb1rRpS5CbWLmNMxXBjyFoydXjWFR', // WTRX (mainnet)
    virtualTrx: null, createFee: null, migrationFee: null, // must be given explicitly
    // Reward tokens checked 2026-12-02 (TRX side of the main pool): USDT V3 0.05% ~$45M; via SunSwap V2: HTX ~$31M,
    // SUN ~$7.2M, JST ~$3.9M, BTT ~$300k, SUNDOG ~$125k. Too thin then: NFT, WIN, USDD (re-check before deploy).
    rewardTokens: [['TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 500]],
    rewardTokensV2: [
      'TUPM7K8REVzD2UdV4R5fe5M8XbnR2DdoJ6', // HTX
      'TSSMHYeV2uE9qYH95DqyoCuNCzEL1NvU3S', // SUN
      'TCFLL5dx5ZJdKnWuesXxi1VPwjLVmWZZy9', // JST
      'TAFjULxiVgT4qWk6UZwjqwZXTSaGaqnVp4', // BTT
      'TXL6rJbvmjD46zeN1JssfgxvSo99qC8MRT', // SUNDOG
    ],
    zapRoutes: [['TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 500]],
    zapRoutesV2: ['TSSMHYeV2uE9qYH95DqyoCuNCzEL1NvU3S', 'TCFLL5dx5ZJdKnWuesXxi1VPwjLVmWZZy9', 'TUPM7K8REVzD2UdV4R5fe5M8XbnR2DdoJ6'], // SUN, JST, HTX (pair buys with TRX)
    // USDT (V3 0.05% ~$45M) is the only stablecoin with real depth; checked 2026-12-02: USD1 ~$41k, USDC/USDD/TUSD < $10k,
    // bridged BTC/WBTC/ETH/DOGE < $2k each, no XAUT pool. Pair tokens need depth for TRX buys and graduation.
    pairTokens: ['TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t', 'TSSMHYeV2uE9qYH95DqyoCuNCzEL1NvU3S', 'TCFLL5dx5ZJdKnWuesXxi1VPwjLVmWZZy9', 'TUPM7K8REVzD2UdV4R5fe5M8XbnR2DdoJ6'], // USDT, SUN, JST, HTX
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
  vault = await deploy(tw, A.PandexRewards, [net.v3Factory, net.v2Factory || 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', net.wtrx, keeper], { userFeePercentage: 100 });
  console.log('rewards vault', vault.address);
  // The reward-token factory has no owner or launchpad binding (the caller becomes each token's launchpad),
  // so a previous deployment can be reused: REUSE_RFAC=T...
  rfac = process.env.REUSE_RFAC ? { address: process.env.REUSE_RFAC } : await deploy(tw, A.PandexRewardTokenFactory, [], { userFeePercentage: 100 });
  console.log('reward token factory', rfac.address);
  pad = await deploy(tw, A.PandexLaunchpad, [treasury, virtualTrx.toString(), virtualToken.toString(), 100, 50, createFee.toString(), migrationFee.toString(), rfac.address, vault.address], { userFeePercentage: 100 });
  await send(tw, await tw.contract(A.PandexRewards.abi, vault.address), 'setLaunchpad', [pad.address]);
  for (const rt of net.rewardTokensV2 ?? []) {
    try { await send(tw, await tw.contract(A.PandexRewards.abi, vault.address), 'allowRewardTokenV2', [rt]); console.log('allowed V2 reward token', rt); }
    catch (e) { console.log('skip V2 reward token', rt, e.message); }
  }
  for (const [rt, fee] of net.rewardTokens ?? []) {
    try { await send(tw, await tw.contract(A.PandexRewards.abi, vault.address), 'allowRewardToken', [rt, fee]); console.log('allowed reward token', rt, fee); }
    catch (e) { console.log('skip reward token', rt, e.message); }
  }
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
const zap = await deploy(tw, A.PandexZap, [net.v3Factory, net.v2Factory || 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb', net.wtrx, pad.address], { userFeePercentage: 100 });
console.log('zap', zap.address);
for (const [t, fee] of net.zapRoutes ?? []) {
  try { await send(tw, await tw.contract(A.PandexZap.abi, zap.address), 'setRoute', [t, fee]); console.log('zap route', t, fee); }
  catch (e) { console.log('skip zap route', t, e.message); }
}
for (const t of net.zapRoutesV2 ?? []) {
  try { await send(tw, await tw.contract(A.PandexZap.abi, zap.address), 'setRouteV2', [t]); console.log('zap V2 route', t); }
  catch (e) { console.log('skip zap V2 route', t, e.message); }
}
// Pairing: each quote's virtual reserve = virtualTrx valued in that token at today's price, so paired curves
// graduate at the same market cap as TRX curves.
const zc = await tw.contract(A.PandexZap.abi, zap.address);
for (const q of net.pairTokens ?? []) {
  try {
    const out = BigInt((await zc.quoteTrxToToken(q, virtualTrx.toString()).call()).toString());
    if (out === 0n) throw new Error('no route/price');
    const virtualQuote = (out * 1000n) / 997n; // undo the pool fee in the quote
    await send(tw, await tw.contract(A.PandexLaunchpad.abi, pad.address), 'setQuote', [q, virtualQuote.toString()]);
    console.log('pair token', q, 'virtual', virtualQuote.toString());
  } catch (e) { console.log('skip pair token', q, e.message); }
}

const out = {
  network: name, node: net.node, launchpad: pad.address, migrator: mig.address, startBlock: pad.receipt.blockNumber,
  rewardsVault: vault.address, rewardTokenFactory: rfac.address, keeper, zap: zap.address,
  v3Factory: net.v3Factory, wtrx: net.wtrx, treasury, deployer: tw.defaultAddress.base58,
  params: { virtualTrx: String(virtualTrx), virtualToken: String(virtualToken), feeBps: 100, creatorBps: 50, createFee: String(createFee), migrationFee: String(migrationFee) },
  deployedAt: new Date().toISOString(),
};
fs.mkdirSync(path.join(ROOT, 'deployments'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'deployments', `${name}.json`), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
