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
    wtrx: 'TYsbWxNnyTgsZaTFaue9hqpxkU3Fkco94a', // WTRX used by SunSwap on Nile
    virtualTrx: 500n, // TRX; curve fills with ~1.5k TRX on testnet
    createFee: 20n,
    migrationFee: 10n,
  },
  mainnet: {
    node: 'https://api.trongrid.io',
    v3Factory: 'TThJt8zaJzJMhCEScH7zWKnp5buVZqys9x', // SunSwap V3 factory (mainnet)
    wtrx: 'TNUC9Qb1rRpS5CbWLmNMxXBjyFoydXjWFR', // WTRX (mainnet)
    virtualTrx: null, createFee: null, migrationFee: null, // must be given explicitly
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
// Resume support: EXISTING_LAUNCHPAD + START_BLOCK skip the launchpad deployment (e.g. after a receipt timeout).
const pad = process.env.EXISTING_LAUNCHPAD
  ? { address: process.env.EXISTING_LAUNCHPAD, receipt: { blockNumber: Number(process.env.START_BLOCK) } }
  : await deploy(tw, A.PandexLaunchpad, [treasury, virtualTrx.toString(), virtualToken.toString(), 100, 50, createFee.toString(), migrationFee.toString()], { userFeePercentage: 100 });
console.log('launchpad', pad.address);
const mig = await deploy(tw, A.PandexV3Migrator, [pad.address, net.v3Factory, net.wtrx, treasury], { userFeePercentage: 100 });
console.log('migrator', mig.address);
await send(tw, await tw.contract(A.PandexLaunchpad.abi, pad.address), 'setMigrator', [mig.address]);

const out = {
  network: name, node: net.node, launchpad: pad.address, migrator: mig.address, startBlock: pad.receipt.blockNumber,
  v3Factory: net.v3Factory, wtrx: net.wtrx, treasury, deployer: tw.defaultAddress.base58,
  params: { virtualTrx: String(virtualTrx), virtualToken: String(virtualToken), feeBps: 100, creatorBps: 50, createFee: String(createFee), migrationFee: String(migrationFee) },
  deployedAt: new Date().toISOString(),
};
fs.mkdirSync(path.join(ROOT, 'deployments'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'deployments', `${name}.json`), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
