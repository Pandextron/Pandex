import { TronWeb } from 'tronweb';
import type { DB } from './db.js';
import type { Config } from './config.js';
import type { Indexer } from './indexer.js';

export type Level = 'ok' | 'warn' | 'critical';
export interface Check { name: string; level: Level; detail: string }

/**
 * Watches the things that need a human:
 *  - the indexer falling behind TRON
 *  - the keeper wallet running out of TRX
 *  - the launchpad holding less TRX than its live curves should (possible drain)
 *  - a sudden large drop in the launchpad balance
 *  - trading paused by the guardian, guardian power about to expire
 * Alerts go to ALERT_WEBHOOK_URL (Discord or Slack style), at most once per 30 min per problem.
 */
export class Monitor {
  checks: Check[] = [];
  lastRun = 0;
  private tw: TronWeb;
  private behindSince = 0;
  private lastBalance: { at: number; sun: number } | null = null;
  private lastAlert = new Map<string, number>();
  private timer?: NodeJS.Timeout;

  /** Set by main: the keeper's last "not enough TRX" problem, if any. */
  keeperShortfall?: () => { label: string; needTrx: number; haveTrx: number } | null;

  constructor(private db: DB, private cfg: Config, private indexer: Indexer | undefined, private log: (msg: string, extra?: object) => void) {
    this.tw = new TronWeb({ fullHost: cfg.TRON_NODE, headers: cfg.TRONGRID_API_KEY ? { 'TRON-PRO-API-KEY': cfg.TRONGRID_API_KEY } : {} });
    this.tw.setAddress(cfg.LAUNCHPAD_ADDRESS);
  }

  start() {
    const run = () => this.run().catch((e) => this.log('monitor run failed', { err: String(e) }));
    void run();
    this.timer = setInterval(run, this.cfg.MONITOR_INTERVAL_MS);
  }

  stop() { if (this.timer) clearInterval(this.timer); }

  get level(): Level {
    return this.checks.some((c) => c.level === 'critical') ? 'critical' : this.checks.some((c) => c.level === 'warn') ? 'warn' : 'ok';
  }

  private async read(contract: string, sig: string): Promise<bigint> {
    const r = await this.tw.transactionBuilder.triggerConstantContract(contract, sig, {}, [], this.cfg.LAUNCHPAD_ADDRESS);
    return BigInt('0x' + (r.constant_result?.[0] || '0'));
  }

  async run() {
    const c: Check[] = [];
    const now = Date.now();

    // 1. sync
    if (this.indexer && this.indexer.headSeen) {
      const behind = Math.max(0, this.indexer.headSeen - this.indexer.cursor);
      if (behind > this.cfg.MONITOR_MAX_BEHIND) this.behindSince ||= now; else this.behindSince = 0;
      const stuckMin = this.behindSince ? (now - this.behindSince) / 60_000 : 0;
      c.push({ name: 'sync', level: stuckMin >= 5 ? 'warn' : 'ok', detail: `${behind} blocks behind${stuckMin >= 5 ? ` for ${Math.round(stuckMin)} min` : ''}` });
    }

    // 2. keeper balance
    if (this.cfg.KEEPER_KEY) {
      const keeper = TronWeb.address.fromPrivateKey(this.cfg.KEEPER_KEY) as string;
      const trx = Number(await this.tw.trx.getBalance(keeper)) / 1e6;
      const short = this.keeperShortfall?.();
      c.push({
        name: 'keeper',
        level: short ? 'critical' : trx < this.cfg.MONITOR_KEEPER_MIN_TRX ? 'warn' : 'ok',
        detail: short ? `${keeper} has ${trx.toFixed(1)} TRX but needs ~${short.needTrx.toFixed(0)} TRX for: ${short.label}` : `${keeper} has ${trx.toFixed(1)} TRX`,
      });
    }

    // 3. launchpad solvency: it must hold at least the TRX of every live curve. Only meaningful once the indexer has
    //    caught up: while it lags, curves that already graduated on-chain still look live in the database.
    const lagging = !!this.indexer && this.indexer.headSeen > 0 && this.indexer.headSeen - this.indexer.cursor > this.cfg.MONITOR_MAX_BEHIND;
    const balSun = Number(await this.tw.trx.getBalance(this.cfg.LAUNCHPAD_ADDRESS));
    const curvesSun = Number((this.db.prepare('SELECT SUM(CAST(real_trx AS REAL)) AS v FROM tokens WHERE migrated = 0 AND quote IS NULL').get() as { v: number | null }).v ?? 0);
    const short = curvesSun - balSun;
    const tolerance = Math.max(10e6, curvesSun * 0.01); // indexing lag between reads
    c.push({
      name: 'solvency',
      level: lagging ? 'ok' : short > tolerance ? 'critical' : 'ok',
      detail: lagging ? 'checked once the indexer has caught up' : `launchpad holds ${(balSun / 1e6).toFixed(1)} TRX, live curves need ${(curvesSun / 1e6).toFixed(1)} TRX`,
    });

    // 3b. the same for every quote token of paired curves
    for (const q of this.db.prepare('SELECT quote, SUM(CAST(real_trx AS REAL)) AS need FROM tokens WHERE migrated = 0 AND quote IS NOT NULL GROUP BY quote').all() as { quote: string; need: number }[]) {
      const r = await this.tw.transactionBuilder.triggerConstantContract(q.quote, 'balanceOf(address)', {}, [{ type: 'address', value: this.cfg.LAUNCHPAD_ADDRESS }], this.cfg.LAUNCHPAD_ADDRESS);
      const held = Number(BigInt('0x' + (r.constant_result?.[0] || '0')));
      const shortQ = q.need - held;
      c.push({ name: `solvency:${q.quote}`, level: !lagging && shortQ > Math.max(q.need * 0.01, 1) ? 'critical' : 'ok', detail: lagging ? 'checked once the indexer has caught up' : `launchpad holds ${held} raw units of ${q.quote}, paired curves need ${q.need}` });
    }

    // 4. sudden drop (>20% and >1,000 TRX within one interval)
    if (this.lastBalance) {
      const drop = this.lastBalance.sun - balSun;
      const big = drop > 1_000e6 && drop > this.lastBalance.sun * 0.2;
      c.push({ name: 'outflow', level: big ? 'critical' : 'ok', detail: big ? `balance fell ${(drop / 1e6).toFixed(0)} TRX since last check` : 'normal' });
    }
    this.lastBalance = { at: now, sun: balSun };

    // 5. guardian
    try {
      const paused = (await this.read(this.cfg.LAUNCHPAD_ADDRESS, 'isTradingPaused()')) === 1n;
      const expiry = Number(await this.read(this.cfg.LAUNCHPAD_ADDRESS, 'guardianExpiry()')) * 1000;
      const daysLeft = (expiry - now) / 86_400_000;
      c.push({ name: 'trading', level: paused ? 'warn' : 'ok', detail: paused ? 'trading is PAUSED by the guardian' : 'open' });
      if (daysLeft > 0) c.push({ name: 'guardian', level: daysLeft < 7 ? 'warn' : 'ok', detail: `pause power ends in ${daysLeft.toFixed(1)} days` });
    } catch { /* older launchpad without a guardian */ }

    this.checks = c;
    this.lastRun = now;
    for (const x of c) if (x.level !== 'ok') await this.alert(x);
  }

  private async alert(x: Check) {
    const key = `${x.name}:${x.level}`;
    const last = this.lastAlert.get(key) ?? 0;
    if (Date.now() - last < 30 * 60_000) return;
    this.lastAlert.set(key, Date.now());
    const text = `${x.level === 'critical' ? '🚨' : '⚠️'} Pandex ${x.level.toUpperCase()} · ${x.name}: ${x.detail}`;
    this.log(text);
    const url = this.cfg.ALERT_WEBHOOK_URL;
    if (!url) return;
    try {
      await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(/discord/i.test(url) ? { content: text } : { text }),
      });
    } catch (e) {
      this.log('alert webhook failed', { err: String(e) });
    }
  }
}
