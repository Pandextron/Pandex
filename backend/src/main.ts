import fs from 'node:fs';
import { TronWeb } from 'tronweb';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { Indexer } from './indexer.js';
import { TronClient, launchpadAbi } from './chain.js';
import { buildApp } from './server.js';
import { Keeper } from './keeper.js';
import { Monitor } from './monitor.js';

async function main() {
  const config = loadConfig();
  const db = openDb(config.DB_PATH);
  // Guard: a database belongs to exactly one launchpad deployment.
  const { getMeta, setMeta } = await import('./db.js');
  const stored = getMeta(db, 'launchpad');
  if (stored && stored !== config.LAUNCHPAD_ADDRESS) {
    throw new Error(`Database ${config.DB_PATH} belongs to launchpad ${stored}, not ${config.LAUNCHPAD_ADDRESS}. Use another DB_PATH.`);
  }
  setMeta(db, 'launchpad', config.LAUNCHPAD_ADDRESS);
  const client = new TronClient(config.TRON_NODE, config.TRONGRID_API_KEY);

  // Read immutable curve parameters from the launchpad contract.
  const tw = new TronWeb({ fullHost: config.TRON_NODE, headers: config.TRONGRID_API_KEY ? { 'TRON-PRO-API-KEY': config.TRONGRID_API_KEY } : {} });
  tw.setAddress(config.LAUNCHPAD_ADDRESS);
  const pad = tw.contract(launchpadAbi as never, config.LAUNCHPAD_ADDRESS);
  const initialVTrx = BigInt((await pad.virtualTrx().call()).toString());
  const initialVToken = BigInt((await pad.virtualToken().call()).toString());
  const params = {
    createFeeSun: Number((await pad.createFee().call()).toString()),
    migrationFeeSun: Number((await pad.migrationFee().call()).toString()),
  };

  const sanctioned = new Set<string>();
  if (config.SANCTIONS_FILE) {
    for (const line of fs.readFileSync(config.SANCTIONS_FILE, 'utf8').split('\n')) if (line.trim()) sanctioned.add(line.trim());
  }

  const indexer = new Indexer(db, client, {
    launchpad: config.LAUNCHPAD_ADDRESS,
    startBlock: config.START_BLOCK,
    solidifiedOnly: config.INDEX_SOLIDIFIED_ONLY,
    pollMs: config.POLL_MS,
    initialVTrx,
    initialVToken,
  });
  const logRef: { log: (msg: string, extra?: object) => void } = { log: (m, e) => console.log(m, e ?? '') };
  const monitor = config.MONITOR_ENABLED ? new Monitor(db, config, indexer, (m, e) => logRef.log(m, e)) : undefined;
  const app = await buildApp({ config, db, indexer, sanctioned, params, monitor });
  logRef.log = (msg, extra) => app.log.warn(extra ?? {}, msg);
  indexer.on('error', (e) => app.log.warn({ err: String(e) }, 'indexer error (will retry)'));

  await app.listen({ port: config.PORT, host: config.HOST });
  void indexer.start();
  const keeper = config.KEEPER_KEY ? new Keeper(db, config, (msg, extra) => app.log.info(extra ?? {}, msg)) : null;
  keeper?.start();
  monitor?.start();
  if (!keeper) app.log.info('keeper disabled (no KEEPER_KEY)');

  const shutdown = async () => {
    indexer.stop();
    keeper?.stop();
    monitor?.stop();
    await app.close();
    db.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
