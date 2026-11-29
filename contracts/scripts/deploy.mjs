// Deploy PandexLaunchpad.
//   Local:  node scripts/deploy.mjs                     (uses tronbox/tre account 0, treasury = account 3)
//   Nile:   TRON_NODE=https://nile.trongrid.io DEPLOYER_KEY=... TREASURY=T... node scripts/deploy.mjs
// Writes deployments/<network>.json with the address and the start block for the indexer.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile, tronWeb, deploy } from './lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NODE = process.env.TRON_NODE || 'http://127.0.0.1:9090';
const SUN = 1_000_000n;
const E18 = 10n ** 18n;

const params = {
  virtualTrx: BigInt(process.env.VIRTUAL_TRX || 35_000) * SUN,
  virtualToken: BigInt(process.env.VIRTUAL_TOKEN || 1_073_000_000) * E18,
  feeBps: Number(process.env.FEE_BPS || 100),
  creatorBps: Number(process.env.CREATOR_BPS || 50),
  createFee: BigInt(process.env.CREATE_FEE_TRX || 20) * SUN,
  migrationFee: BigInt(process.env.MIGRATION_FEE_TRX || 300) * SUN,
  // Share of energy paid by users (1 = platform sponsors 99% within originEnergyLimit and its staked energy)
  userFeePercentage: Number(process.env.USER_ENERGY_PERCENT || 1),
};

let key = process.env.DEPLOYER_KEY;
let treasury = process.env.TREASURY;
const local = !key;
if (local) {
  const keys = (await (await fetch(NODE + '/admin/accounts-json')).json()).privateKeys;
  key = keys[0];
  treasury = tronWeb(NODE, keys[3]).defaultAddress.base58;
}
if (!treasury) throw new Error('TREASURY (multisig address) is required');

const A = compile();
const tw = tronWeb(NODE, key);
const d = await deploy(
  tw,
  A.PandexLaunchpad,
  [treasury, params.virtualTrx.toString(), params.virtualToken.toString(), params.feeBps, params.creatorBps, params.createFee.toString(), params.migrationFee.toString()],
  { userFeePercentage: params.userFeePercentage },
);
const network = local ? 'local' : process.env.NETWORK || 'custom';
const out = { network, node: NODE, launchpad: d.address, startBlock: d.receipt.blockNumber, treasury, deployer: tw.defaultAddress.base58, params: Object.fromEntries(Object.entries(params).map(([k, v]) => [k, v.toString()])) };
fs.mkdirSync(path.join(ROOT, 'deployments'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'deployments', `${network}.json`), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
