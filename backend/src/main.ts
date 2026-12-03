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

  // WTRX: the other side of graduated TRX tokens' pools (read from the router, or the migrator on older setups).
  let wtrxHex: string | null = null;
  for (const c of [config.ZAP_ADDRESS, config.MIGRATOR_ADDRESS]) {
    if (!c || wtrxHex) continue;
    try {
      const r = await tw.transactionBuilder.triggerConstantContract(c, 'wtrx()', {}, [], config.LAUNCHPAD_ADDRESS);
      const h = r.constant_result?.[0];
      if (h && !/^0+$/.test(h)) wtrxHex = h.slice(-40).toLowerCase();
    } catch { /* not available */ }
  }

  // Quote tokens of paired curves: TRX value of one whole token, refreshed every minute from the zap's route.
  const pairList: { address: string; decimals: number }[] = [];
  if (config.REWARD_TOKENS_FILE) for (const t of JSON.parse(fs.readFileSync(config.REWARD_TOKENS_FILE, 'utf8')) as { address: string; decimals: number; pair?: boolean }[]) if (t.pair) pairList.push(t);
  for (const x of config.PAIR_TOKENS.split(',').map((v) => v.trim()).filter(Boolean)) {
    const [, address, decimals] = x.split(':');
    if (!pairList.some((p) => p.address === address)) pairList.push({ address, decimals: Number(decimals ?? 18) });
  }
  const rates = new Map<string, { trxPerWhole: number; decimals: number }>();
  const refreshRates = async () => {
    if (!config.ZAP_ADDRESS) return;
    for (const p of pairList) {
      try {
        const r = await tw.transactionBuilder.triggerConstantContract(config.ZAP_ADDRESS, 'quoteTokenToTrx(address,uint256)', {},
          [{ type: 'address', value: p.address }, { type: 'uint256', value: (10n ** BigInt(p.decimals)).toString() }], config.LAUNCHPAD_ADDRESS);
        const out = Number(BigInt('0x' + (r.constant_result?.[0] || '0'))) / 1e6;
        if (out > 0) rates.set(p.address, { trxPerWhole: out, decimals: p.decimals });
      } catch { /* keep the last known rate */ }
    }
  };
  await refreshRates();
  setInterval(() => void refreshRates(), 60_000).unref();
  const quoteRate = (q: string) => rates.get(q) ?? null;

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
    quoteRate,
    router: config.ZAP_ADDRESS,
    migrator: config.MIGRATOR_ADDRESS,
    wtrxHex: wtrxHex ?? undefined,
  });
  const logRef: { log: (msg: string, extra?: object) => void } = { log: (m, e) => console.log(m, e ?? '') };
  const monitor = config.MONITOR_ENABLED ? new Monitor(db, config, indexer, (m, e) => logRef.log(m, e)) : undefined;
  const app = await buildApp({ config, db, indexer, sanctioned, params, monitor });
  logRef.log = (msg, extra) => app.log.warn(extra ?? {}, msg);
  indexer.on('error', (e) => app.log.warn({ err: String(e) }, 'indexer error (will retry)'));

  await app.listen({ port: config.PORT, host: config.HOST });
  void indexer.start();
  const keeper = config.KEEPER_KEY ? new Keeper(db, config, (msg, extra) => app.log.info(extra ?? {}, msg), quoteRate) : null;
  if (monitor && keeper) monitor.keeperShortfall = () => keeper.shortfall;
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
