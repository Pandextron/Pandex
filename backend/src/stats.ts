import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { DB } from './db.js';

const DAY = 86_400_000;
const SUN = 1e6;

export interface StatsParams { key?: string; ops?: () => { checks: { name: string; level: string; detail: string }[]; checkedAt: number | null };
  launchpad: string;
  trxUsd: number;
  createFeeSun: number;
  migrationFeeSun: number;
}

interface DayRow {
  day: number; // UTC midnight, ms
  launches: number;
  trades: number;
  volumeTrx: number; // organic: user buys and sells, excludes Pandex buybacks
  buybackTrx: number;
  traders: number;
  protocolFeesTrx: number; // trade fees (Pandex half) + launch fees + graduation fees
  creatorFeesTrx: number; // creator half of trade fees (accrued)
  graduations: number;
}

/**
 * Platform statistics from the indexed chain data (final blocks only).
 * "Organic" volume excludes the protocol's own buyback-and-burn trades.
 * Not included yet: SunSwap pool fees after graduation (collected on the migrator).
 */
export function computeStats(db: DB, p: StatsParams, days: number) {
  const now = Date.now();
  const from = days > 0 ? Math.floor((now - days * DAY) / DAY) * DAY : 0;
  const n = (sql: string, ...args: (string | number)[]) => Number((db.prepare(sql).get(...args) as { v: number | null }).v ?? 0);

  const tradeDays = db.prepare(
    `SELECT CAST(ts / ${DAY} AS INTEGER) * ${DAY} AS day,
            SUM(CASE WHEN trader != ? THEN 1 ELSE 0 END) AS trades,
            SUM(CASE WHEN trader != ? THEN CAST(COALESCE(trx_equiv, trx_amount) AS REAL) ELSE 0 END) / ${SUN} AS volume,
            SUM(CASE WHEN trader = ? THEN CAST(COALESCE(trx_equiv, trx_amount) AS REAL) ELSE 0 END) / ${SUN} AS buyback,
            COUNT(DISTINCT CASE WHEN trader != ? THEN trader END) AS traders,
            SUM(CAST(COALESCE(fee_equiv, fee) AS REAL)) / ${SUN} AS fees
     FROM trades WHERE ts >= ? GROUP BY day`,
  ).all(p.launchpad, p.launchpad, p.launchpad, p.launchpad, from) as { day: number; trades: number; volume: number; buyback: number; traders: number; fees: number }[];
  const launchDays = db.prepare(`SELECT CAST(created_at / ${DAY} AS INTEGER) * ${DAY} AS day, COUNT(*) AS c FROM tokens WHERE created_at >= ? GROUP BY day`).all(from) as { day: number; c: number }[];
  const gradDays = db.prepare(`SELECT CAST(migrated_at / ${DAY} AS INTEGER) * ${DAY} AS day, COUNT(*) AS c, SUM(CASE WHEN quote IS NULL THEN 1 ELSE 0 END) AS trxCurves FROM tokens WHERE migrated_at IS NOT NULL AND migrated_at >= ? GROUP BY day`).all(from) as { day: number; c: number; trxCurves: number }[];

  const byDay = new Map<number, DayRow>();
  const row = (day: number) => {
    let r = byDay.get(day);
    if (!r) { r = { day, launches: 0, trades: 0, volumeTrx: 0, buybackTrx: 0, traders: 0, protocolFeesTrx: 0, creatorFeesTrx: 0, graduations: 0 }; byDay.set(day, r); }
    return r;
  };
  for (const d of tradeDays) {
    const r = row(d.day);
    r.trades = d.trades; r.volumeTrx = d.volume; r.buybackTrx = d.buyback; r.traders = d.traders;
    r.protocolFeesTrx += d.fees / 2; r.creatorFeesTrx += d.fees / 2;
  }
  for (const d of launchDays) { const r = row(d.day); r.launches = d.c; r.protocolFeesTrx += (d.c * p.createFeeSun) / SUN; }
  for (const d of gradDays) { const r = row(d.day); r.graduations = d.c; r.protocolFeesTrx += (d.trxCurves * p.migrationFeeSun) / SUN; }

  // Continuous series (empty days included) from the first day with data.
  const keys = [...byDay.keys()].sort((a, b) => a - b);
  const series: DayRow[] = [];
  if (keys.length) {
    const today = Math.floor(now / DAY) * DAY;
    for (let d = days > 0 ? from : keys[0]; d <= today; d += DAY) series.push(byDay.get(d) ?? row(d));
  }

  const tokens = n('SELECT COUNT(*) AS v FROM tokens');
  const graduated = n('SELECT COUNT(*) AS v FROM tokens WHERE migrated = 1');
  const tradeFeesTrx = n('SELECT SUM(CAST(COALESCE(fee_equiv, fee) AS REAL)) AS v FROM trades') / SUN;
  const sinceTs = (ms: number) => n('SELECT COUNT(DISTINCT trader) AS v FROM trades WHERE trader != ? AND ts >= ?', p.launchpad, now - ms);
  const totals = {
    tokens,
    graduated,
    graduationRate: tokens ? graduated / tokens : 0,
    avgHoursToGraduate: n('SELECT AVG(migrated_at - created_at) AS v FROM tokens WHERE migrated_at IS NOT NULL') / 3_600_000 || null,
    creators: n('SELECT COUNT(DISTINCT creator) AS v FROM tokens'),
    trades: n('SELECT COUNT(*) AS v FROM trades WHERE trader != ?', p.launchpad),
    volumeTrx: n('SELECT SUM(CAST(COALESCE(trx_equiv, trx_amount) AS REAL)) AS v FROM trades WHERE trader != ?', p.launchpad) / SUN,
    buybackTrx: n('SELECT SUM(CAST(COALESCE(trx_equiv, trx_amount) AS REAL)) AS v FROM trades WHERE trader = ?', p.launchpad) / SUN,
    traders: n('SELECT COUNT(DISTINCT trader) AS v FROM trades WHERE trader != ?', p.launchpad),
    traders24h: sinceTs(DAY),
    traders7d: sinceTs(7 * DAY),
    traders30d: sinceTs(30 * DAY),
    revenue: {
      tradeFeesTrx: tradeFeesTrx / 2,
      launchFeesTrx: (tokens * p.createFeeSun) / SUN,
      graduationFeesTrx: (n('SELECT COUNT(*) AS v FROM tokens WHERE migrated = 1 AND quote IS NULL') * p.migrationFeeSun) / SUN,
      totalTrx: tradeFeesTrx / 2 + (tokens * p.createFeeSun + n('SELECT COUNT(*) AS v FROM tokens WHERE migrated = 1 AND quote IS NULL') * p.migrationFeeSun) / SUN,
    },
    creatorFeesAccruedTrx: tradeFeesTrx / 2,
    creatorFeesPaidTrx: n('SELECT SUM(creator_fees_paid_trx) AS v FROM tokens'),
    holderRewardsFundedTrx: n('SELECT SUM(rewards_funded_trx) AS v FROM tokens'),
    trxInCurves: n('SELECT SUM(CAST(real_trx AS REAL)) AS v FROM tokens WHERE migrated = 0 AND quote IS NULL') / SUN,
    pairedTokens: n('SELECT COUNT(*) AS v FROM tokens WHERE quote IS NOT NULL'),
    lockedFeeTokens: n("SELECT COUNT(*) AS v FROM tokens WHERE fee_admin IS NULL"),
  };
  const topTokens = db.prepare(
    `SELECT t.address, t.name, t.symbol, t.migrated, t.mcap_trx AS mcapTrx, SUM(CAST(COALESCE(x.trx_equiv, x.trx_amount) AS REAL)) / ${SUN} AS volumeTrx, COUNT(*) AS trades
     FROM trades x JOIN tokens t ON t.address = x.token
     WHERE x.trader != ? AND x.ts >= ? GROUP BY x.token ORDER BY volumeTrx DESC LIMIT 10`,
  ).all(p.launchpad, from) as Record<string, unknown>[];

  return { generatedAt: now, rangeDays: days, trxUsd: p.trxUsd, totals, series, topTokens, notes: ['Organic volume excludes Pandex buyback-and-burn trades.', 'SunSwap pool fees after graduation are not included yet.'] };
}

export function registerStats(app: FastifyInstance, db: DB, p: StatsParams) {
  const q = z.object({ days: z.coerce.number().int().min(0).max(3650).default(0) });
  let cache: { key: string; at: number; v: ReturnType<typeof computeStats> } | null = null;
  const get = (days: number) => {
    const key = String(days);
    if (cache && cache.key === key && Date.now() - cache.at < 30_000) return cache.v;
    const v = computeStats(db, p, days);
    cache = { key, at: Date.now(), v };
    return v;
  };

  // Team only: every stats route needs the key. Compared in constant time.
  const allowed = (req: FastifyRequest) => {
    if (!p.key) return false;
    const given = String(req.headers['x-stats-key'] ?? (req.query as { key?: string })?.key ?? '');
    const a = Buffer.from(given), b = Buffer.from(p.key);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'OPTIONS' || !/^\/stats(\.csv|\/ops)?(\?|$)/.test(req.url)) return;
    if (!allowed(req)) return reply.code(p.key ? 401 : 403).send({ error: p.key ? 'team key required' : 'stats are disabled (STATS_KEY not set)' });
  });

  app.get('/stats', async (req) => get(q.parse(req.query).days));

  // Operations (team): coins waiting to graduate, coins about to, and the monitor's checks (bot balance, sync...).
  app.get('/stats/ops', async () => {
    const waiting = db.prepare(
      `SELECT address, name, symbol, quote, completed_at AS completedAt FROM tokens WHERE complete = 1 AND migrated = 0 AND hidden = 0 ORDER BY completed_at`,
    ).all();
    const soon = db.prepare(
      `SELECT address, name, symbol, quote, progress FROM tokens WHERE complete = 0 AND migrated = 0 AND hidden = 0 AND progress >= 0.8 ORDER BY progress DESC LIMIT 20`,
    ).all();
    const recent = db.prepare(
      `SELECT address, name, symbol, migrated_at AS migratedAt FROM tokens WHERE migrated = 1 ORDER BY migrated_at DESC LIMIT 10`,
    ).all();
    const o = p.ops?.() ?? { checks: [], checkedAt: null };
    return { waiting, soon, recent, checks: o.checks, checkedAt: o.checkedAt, generatedAt: Date.now() };
  });

  app.get('/stats.csv', async (req, reply) => {
    const s = get(q.parse(req.query).days);
    const head = 'date,launches,trades,organic_volume_trx,organic_volume_usd,buyback_trx,unique_traders,protocol_revenue_trx,creator_fees_trx,graduations';
    const lines = s.series.map((r) => [
      new Date(r.day).toISOString().slice(0, 10), r.launches, r.trades, r.volumeTrx.toFixed(2), (r.volumeTrx * s.trxUsd).toFixed(2),
      r.buybackTrx.toFixed(2), r.traders, r.protocolFeesTrx.toFixed(2), r.creatorFeesTrx.toFixed(2), r.graduations,
    ].join(','));
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="pandex-stats.csv"');
    return [head, ...lines].join('\n') + '\n';
  });
}
