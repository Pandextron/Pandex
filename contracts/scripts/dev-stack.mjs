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
const pad = await deploy(owner, A.PandexLaunchpad, [treasury, (35_000n * SUN).toString(), (1_073_000_000n * E18).toString(), 100, 50, (20n * SUN).toString(), (300n * SUN).toString()], { userFeePercentage: 1 });
const mig = await deploy(owner, A.PandexV3Migrator, [pad.address, factory.address, wtrx.address, treasury], { userFeePercentage: 1 });
await send(owner, await owner.contract(A.PandexLaunchpad.abi, pad.address), 'setMigrator', [mig.address]);

const out = {
  network: 'local', node: NODE, launchpad: pad.address, startBlock: pad.receipt.blockNumber,
  migrator: mig.address, v3Factory: factory.address, wtrx: wtrx.address, treasury,
};
fs.mkdirSync(path.join(ROOT, 'deployments'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'deployments', 'local.json'), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2));
