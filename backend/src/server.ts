import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import helmet from '@fastify/helmet';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import multipart from '@fastify/multipart';
import websocket from '@fastify/websocket';
import { z } from 'zod';
import type { Config } from './config.js';
import { tx, type DB } from './db.js';
import type { Indexer } from './indexer.js';
import { issueNonce, readSession, signSession, verifySignIn } from './auth.js';
import { HttpError, MAX_IMAGE_BYTES, PROMISE_PATTERN, metadataFields, metadataForToken, saveMetadata } from './metadata.js';
import { registerStats } from './stats.js';
import { registerShare } from './share.js';

const TRON_ADDR = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;
const addr = z.string().regex(TRON_ADDR, 'invalid TRON address');
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

export interface AppDeps {
  config: Config;
  db: DB;
  indexer?: Indexer;
  sanctioned?: Set<string>;
  /** Launchpad fee parameters (read from the contract at boot), for revenue stats. */
  params?: { createFeeSun: number; migrationFeeSun: number };
  monitor?: { level: 'ok' | 'warn' | 'critical'; checks: { name: string; level: string; detail: string }[]; lastRun: number };
}

export async function buildApp({ config, db, indexer, sanctioned = new Set(), params, monitor }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({
    logger: config.NODE_ENV === 'test' ? false : { level: 'info' },
    trustProxy: config.TRUST_PROXY,
    bodyLimit: 64 * 1024,
  });

  // ------------------------------------------------------------ security middleware
  await app.register(helmet, {
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], imgSrc: ["'self'"], frameAncestors: ["'none'"] } },
    crossOriginResourcePolicy: { policy: 'cross-origin' }, // images are embedded by the web app
  });
  const origins = config.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  // Chrome's Private/Local Network Access: a public site (e.g. GitHub Pages) calling a backend on the user's own
  // machine needs this preflight header. Only sent to allowed origins.
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'OPTIONS' && req.headers['access-control-request-private-network'] === 'true' && origins.includes(String(req.headers.origin))) {
      reply.header('access-control-allow-private-network', 'true');
    }
  });
  await app.register(cors, { origin: origins, methods: ['GET', 'POST'], allowedHeaders: ['content-type', 'authorization', 'x-stats-key'] });
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });
  await app.register(multipart, { limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 10, fieldSize: 2_000 } });
  await app.register(websocket, { options: { maxPayload: 1024 } });

  // Geoblock (country comes from a trusted CDN header such as Cloudflare's CF-IPCountry).
  const blocked = new Set(config.BLOCKED_COUNTRIES.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean));
  app.addHook('onRequest', async (req, reply) => {
    // Link previews are fetched by X/Telegram crawlers from anywhere; they expose no trading.
    if (req.url === '/health' || req.url.startsWith('/share/') || req.url.startsWith('/og/')) return;
    const country = String(req.headers[config.COUNTRY_HEADER] ?? '').toUpperCase();
    if (country && blocked.has(country)) {
      return reply.code(451).send({ error: 'Pandex is not available in your region.' });
    }
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message });
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'invalid request', issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) app.log.error(err);
    return reply.code(status).send({ error: status >= 500 ? 'internal error' : (err as Error).message });
  });

  const requireAuth = (req: FastifyRequest): string => {
    const h = req.headers.authorization;
    const sub = readSession(config.SESSION_SECRET, h?.startsWith('Bearer ') ? h.slice(7) : undefined);
    if (!sub) throw new HttpError(401, 'sign in required');
    if (sanctioned.has(sub)) throw new HttpError(403, 'address not permitted');
    return sub;
  };

  // ------------------------------------------------------------ health / config
  // Uptime monitors: HTTP 503 when a critical check fails (e.g. the launchpad holds less TRX than its curves).
  app.get('/health', async (_req, reply) => {
    const status = monitor?.level ?? 'ok';
    if (status === 'critical') reply.code(503);
    return {
      ok: status !== 'critical',
      status,
      indexedBlock: indexer?.cursor ?? null,
      headBlock: indexer?.headSeen || null,
      behindBlocks: indexer && indexer.headSeen ? Math.max(0, indexer.headSeen - indexer.cursor) : null,
      checks: monitor?.checks ?? [],
      checkedAt: monitor?.lastRun || null,
    };
  });

  registerShare(app, db, config);
  registerStats(app, db, { key: config.STATS_KEY, ops: () => ({ checks: monitor?.checks ?? [], checkedAt: monitor?.lastRun || null }), launchpad: config.LAUNCHPAD_ADDRESS, trxUsd: config.TRX_USD, createFeeSun: params?.createFeeSun ?? 0, migrationFeeSun: params?.migrationFeeSun ?? 0 });

  type RewardTokenInfo = { symbol: string; address: string; decimals: number; name?: string; logo?: string; group?: string; pair?: boolean };
  // Entries marked "hidden" stay in the file (and allowed on-chain) but are not offered on the site.
  const fromFile: RewardTokenInfo[] = config.REWARD_TOKENS_FILE ? (JSON.parse(fs.readFileSync(config.REWARD_TOKENS_FILE, 'utf8')) as (RewardTokenInfo & { hidden?: boolean })[]).filter((t) => !t.hidden) : [];
  const fromEnv: RewardTokenInfo[] = config.REWARD_TOKENS.split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
    const [symbol, address, decimals] = x.split(':');
    const group = /^(USDT|USDD|USDC|TUSD)$/.test(symbol) ? 'Stablecoins' : /^(SUN|JST|BTT|WIN|HTX|NFT)$/.test(symbol) ? 'SUN ecosystem' : 'Memecoins';
    return { symbol, address, decimals: Number(decimals ?? 6), group };
  });
  const rewardTokens: RewardTokenInfo[] = [{ symbol: 'TRX', address: 'TRX', decimals: 6, name: 'TRON', group: 'Native' }];
  for (const t of [...fromFile, ...fromEnv]) if (!rewardTokens.some((x) => x.address === t.address)) rewardTokens.push(t);
  // Quote tokens for paired launches (TRX is always available and listed first by the site).
  const pairTokens: RewardTokenInfo[] = fromFile.filter((t) => t.pair);
  for (const x of config.PAIR_TOKENS.split(',').map((v) => v.trim()).filter(Boolean)) {
    const [symbol, address, decimals] = x.split(':');
    if (pairTokens.some((p) => p.address === address)) continue;
    pairTokens.push({ ...(rewardTokens.find((r) => r.address === address) ?? { symbol, address, decimals: Number(decimals ?? 18) }), symbol, address, decimals: Number(decimals ?? 18), pair: true });
  }
  const pairInfo = (addr: unknown) => (addr ? pairTokens.find((p) => p.address === addr) ?? { symbol: '?', address: String(addr), decimals: 18 } : null);
  const rewardSymbol = (addr: unknown) => rewardTokens.find((t) => t.address === addr) ?? pairTokens.find((t) => t.address === addr) ?? (addr ? { symbol: '?', address: String(addr), decimals: 6 } : null);

  app.get('/config', async () => ({
    launchpad: config.LAUNCHPAD_ADDRESS,
    trxUsd: config.TRX_USD,
    maxImageBytes: MAX_IMAGE_BYTES,
    rewardTokens,
    pairTokens,
    zap: config.ZAP_ADDRESS ?? null,
    publicApiUrl: config.PUBLIC_API_URL,
    contracts: { launchpad: config.LAUNCHPAD_ADDRESS, migrator: config.MIGRATOR_ADDRESS ?? null, rewardsVault: config.REWARDS_VAULT_ADDRESS ?? null, zap: config.ZAP_ADDRESS ?? null },
  }));

  // ------------------------------------------------------------ auth (sign in with TRON)
  app.post('/auth/nonce', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const { address } = z.object({ address: addr }).parse(req.body);
    if (sanctioned.has(address)) throw new HttpError(403, 'address not permitted');
    const host = String(req.headers.origin ?? 'pandex').replace(/^https?:\/\//, '');
    return issueNonce(db, address, host);
  });

  app.post('/auth/verify', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const { address, nonce, signature } = z
      .object({ address: addr, nonce: z.string().regex(/^[a-f0-9]{32}$/), signature: z.string().regex(/^0x[a-fA-F0-9]{130}$/) })
      .parse(req.body);
    if (sanctioned.has(address)) throw new HttpError(403, 'address not permitted');
    const ok = await verifySignIn(db, config.TRON_NODE, address, nonce, signature);
    if (!ok) throw new HttpError(401, 'signature verification failed');
    return { token: signSession(config.SESSION_SECRET, address, config.SESSION_TTL_SEC), address, expiresIn: config.SESSION_TTL_SEC };
  });

  app.get('/me', async (req) => ({ address: requireAuth(req) }));

  // ------------------------------------------------------------ metadata (before createToken)
  app.post('/metadata', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req) => {
    const creator = requireAuth(req);
    const fields: Record<string, string> = {};
    let image: Buffer | null = null;
    for await (const part of req.parts()) {
      if (part.type === 'file') {
        if (part.fieldname !== 'image') throw new HttpError(400, 'unexpected file field');
        image = await part.toBuffer();
        if (part.file.truncated) throw new HttpError(413, 'image too large (max 1 MB)');
      } else {
        fields[part.fieldname] = String(part.value);
      }
    }
    if (!image) throw new HttpError(400, 'image is required');
    const parsed = metadataFields.parse(fields);
    const { hash, doc } = saveMetadata(db, config.UPLOAD_DIR, creator, parsed, image);
    return { metadataHash: hash, doc };
  });

  app.get('/metadata/:hash', async (req, reply) => {
    const { hash } = z.object({ hash: z.string().regex(/^0x[a-f0-9]{64}$/) }).parse(req.params);
    const row = db.prepare('SELECT doc FROM metadata WHERE hash = ?').get(hash) as { doc: string } | undefined;
    if (!row) return reply.code(404).send({ error: 'not found' });
    // Served verbatim so clients can verify keccak256(body) === on-chain metadataHash.
    return reply.type('application/json').send(row.doc);
  });

  app.get('/images/:file', async (req, reply) => {
    const { file } = z.object({ file: z.string().regex(/^[a-f0-9]{64}\.(png|jpg|webp|gif)$/) }).parse(req.params);
    const full = path.join(config.UPLOAD_DIR, file);
    if (!fs.existsSync(full)) return reply.code(404).send({ error: 'not found' });
    reply.header('cache-control', 'public, max-age=31536000, immutable');
    reply.header('content-security-policy', "default-src 'none'; sandbox");
    return reply.type(MIME[file.split('.').pop()!]).send(fs.createReadStream(full));
  });

  // ------------------------------------------------------------ tokens
  const tokenRow = (r: Record<string, unknown>) => {
    const meta = metadataForToken(db, String(r.metadata_hash), String(r.creator));
    return {
      address: r.address,
      creator: r.creator,
      name: r.name,
      symbol: r.symbol,
      metadataHash: r.metadata_hash,
      metadata: meta,
      image: meta ? `/images/${String(meta.image).replace(/^sha256:/, '')}` : null,
      createdAt: r.created_at,
      priceTrx: r.price_trx,
      priceUsd: Number(r.price_trx) * config.TRX_USD,
      mcapTrx: r.mcap_trx,
      mcapUsd: Number(r.mcap_trx) * config.TRX_USD,
      progress: r.progress,
      realTrx: r.real_trx,
      volumeTrx: r.volume_trx,
      trades: r.trades,
      lastTradeAt: r.last_trade_at,
      complete: Boolean(r.complete),
      migrated: Boolean(r.migrated),
      pool: r.pool,
      feeConfig: r.fee_config ? JSON.parse(String(r.fee_config)) : null,
      burned: r.burned,
      creatorFeesPaidTrx: r.creator_fees_paid_trx,
      rewards: Number(r.holder_bps) > 0
        ? { holderBps: r.holder_bps, rewardToken: rewardSymbol(r.reward_token), minHolderBalance: r.min_holder_balance, fundedTrx: r.rewards_funded_trx }
        : null,
      quote: pairInfo(r.quote),
      priceQuote: (r.price_quote as number | null) ?? null,
      admin: {
        feeAdmin: (r.fee_admin as string | null) ?? null,
        pendingFeeConfig: r.pending_fee_config ? JSON.parse(String(r.pending_fee_config)) : null,
        manualBurn: Boolean(r.manual_burn),
      },
    };
  };

  // ---- pending (not yet final) overlay: fresh blocks shown within seconds, never stored
  const pending = () => indexer?.pendingView() ?? { tokens: [], trades: [] };
  const withPending = (row: ReturnType<typeof tokenRow>, pv = pending()) => {
    const trades = pv.trades.filter((t) => t.token === row.address);
    if (!trades.length) return row;
    const last = trades[trades.length - 1];
    const priceTrx = last.priceTrx;
    const progress = indexer ? indexer.progressFromVToken(BigInt(last.vToken)) : Number(row.progress);
    return {
      ...row,
      priceTrx, priceUsd: priceTrx * config.TRX_USD, mcapTrx: priceTrx * 1e9, mcapUsd: priceTrx * 1e9 * config.TRX_USD,
      progress, trades: Number(row.trades) + trades.length, lastTradeAt: last.ts,
      volumeTrx: Number(row.volumeTrx) + trades.reduce((s, t) => s + Number(BigInt(t.trx)) / 1e6, 0),
      pending: true,
    };
  };
  const pendingTokenRow = (p: { token: string; creator: string; name: string; symbol: string; metadataHash: string; ts: number; block: number; txId: string }) => {
    const p0 = indexer?.initialPrice() ?? 0;
    return tokenRow({ address: p.token, creator: p.creator, name: p.name, symbol: p.symbol, metadata_hash: p.metadataHash, created_at: p.ts,
      price_trx: p0, mcap_trx: p0 * 1e9, progress: 0, real_trx: '0', volume_trx: 0, trades: 0, last_trade_at: null, complete: 0, migrated: 0,
      pool: null, fee_config: null, burned: '0', creator_fees_paid_trx: 0, holder_bps: 0, reward_token: null, min_holder_balance: null, rewards_funded_trx: 0, fee_admin: p.creator, pending_fee_config: null, manual_burn: 0 });
  };

  app.get('/tokens', async (req) => {
    const q = z
      .object({
        sort: z.enum(['new', 'mcap', 'active', 'volume']).default('new'),
        limit: z.coerce.number().int().min(1).max(100).default(30),
        offset: z.coerce.number().int().min(0).max(10_000).default(0),
        q: z.string().trim().max(40).optional(),
        creator: addr.optional(),
        status: z.enum(['all', 'curve', 'graduated']).default('all'),
      })
      .parse(req.query);
    const order = { new: 'created_at DESC', mcap: 'mcap_trx DESC', active: 'last_trade_at DESC NULLS LAST', volume: 'volume_trx DESC' }[q.sort];
    const where = ['hidden = 0'];
    const args: (string | number)[] = [];
    if (q.q) {
      if (TRON_ADDR.test(q.q)) { where.push('address = ?'); args.push(q.q); }
      else { where.push('(name LIKE ? ESCAPE \'\\\' OR symbol LIKE ? ESCAPE \'\\\')'); const like = '%' + q.q.replace(/[\\%_]/g, (m) => '\\' + m) + '%'; args.push(like, like); }
    }
    if (q.creator) { where.push('creator = ?'); args.push(q.creator); }
    if (q.status === 'curve') where.push('migrated = 0');
    if (q.status === 'graduated') where.push('migrated = 1');
    const rows = db.prepare(`SELECT * FROM tokens WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...args, q.limit, q.offset) as Record<string, unknown>[];
    const pv = pending();
    const items = rows.map((r) => withPending(tokenRow(r), pv));
    // Brand-new (not yet final) tokens go first on the default views.
    if ((q.sort === 'new' || q.sort === 'active') && q.status !== 'graduated' && !q.creator && q.offset === 0) {
      const have = new Set(items.map((i) => i.address));
      const needle = (q.q ?? '').toLowerCase();
      const fresh = pv.tokens
        .filter((t) => !have.has(t.token) && (!needle || t.name.toLowerCase().includes(needle) || t.symbol.toLowerCase().includes(needle) || t.token === q.q))
        .reverse()
        .map((t) => ({ ...withPending(pendingTokenRow(t), pv), pending: true }));
      return { items: [...fresh, ...items].slice(0, q.limit) };
    }
    return { items };
  });

  app.get('/tokens/:address', async (req, reply) => {
    const { address } = z.object({ address: addr }).parse(req.params);
    const r = db.prepare('SELECT * FROM tokens WHERE address = ? AND hidden = 0').get(address) as Record<string, unknown> | undefined;
    const pv = pending();
    if (!r) {
      const p = pv.tokens.find((t) => t.token === address);
      if (!p) return reply.code(404).send({ error: 'not found' });
      return { ...withPending(pendingTokenRow(p), pv), pending: true };
    }
    const labels = Object.fromEntries((db.prepare('SELECT address, label FROM fee_labels WHERE token = ?').all(address) as { address: string; label: string }[]).map((l) => [l.address, l.label]));
    return { ...withPending(tokenRow(r), pv), labels };
  });

  // Fee wallet labels ("Marketing", "Dev"): cosmetic, off-chain, set by the token's fee manager (or its creator once locked).
  app.post('/tokens/:address/labels', { config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } }, async (req) => {
    const who = requireAuth(req);
    const { address } = z.object({ address: addr }).parse(req.params);
    const body = z.object({
      labels: z.array(z.object({
        address: addr,
        label: z.string().trim().max(24).refine((v) => !PROMISE_PATTERN.test(v), 'label must not promise income, yield or returns'),
      })).max(3),
    }).parse(req.body);
    const tok = db.prepare('SELECT creator, fee_admin, fee_config, pending_fee_config FROM tokens WHERE address = ?').get(address) as
      { creator: string; fee_admin: string | null; fee_config: string | null; pending_fee_config: string | null } | undefined;
    if (!tok) throw new HttpError(404, 'not found');
    const manager = tok.fee_admin ?? tok.creator;
    if (who !== manager) throw new HttpError(403, 'only the fee manager can label wallets');
    const allowed = new Set<string>();
    for (const c of [tok.fee_config, tok.pending_fee_config]) {
      for (const r of (c ? (JSON.parse(c).recipients as { address: string }[]) : [])) allowed.add(r.address);
    }
    const now = Date.now();
    tx(db, () => {
      for (const l of body.labels) {
        if (!allowed.has(l.address)) throw new HttpError(400, `${l.address} is not a fee wallet of this token`);
        if (l.label) {
          db.prepare(`INSERT INTO fee_labels(token, address, label, set_by, updated_at) VALUES (?, ?, ?, ?, ?)
                      ON CONFLICT(token, address) DO UPDATE SET label = excluded.label, set_by = excluded.set_by, updated_at = excluded.updated_at`)
            .run(address, l.address, l.label, who, now);
        } else {
          db.prepare('DELETE FROM fee_labels WHERE token = ? AND address = ?').run(address, l.address);
        }
      }
    });
    return { ok: true };
  });

  app.get('/tokens/:address/trades', async (req) => {
    const { address } = z.object({ address: addr }).parse(req.params);
    const { limit, before } = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), before: z.coerce.number().int().optional() }).parse(req.query);
    const rows = db
      .prepare(`SELECT tx_id, trader, is_buy, trx_amount, trx_equiv, token_amount, fee, price_trx, ts FROM trades WHERE token = ? ${before ? 'AND ts < ?' : ''} ORDER BY ts DESC, log_index DESC LIMIT ?`)
      .all(...(before ? [address, before, limit] : [address, limit])) as Record<string, unknown>[];
    // trx = TRX value (sun); quoteAmount = the raw amount in the pair token for paired tokens
    const final = rows.map((t) => ({ txId: t.tx_id, trader: t.trader, isBuy: Boolean(t.is_buy), trx: t.trx_equiv ?? t.trx_amount, quoteAmount: t.trx_equiv != null && t.trx_equiv !== t.trx_amount ? t.trx_amount : null, tokens: t.token_amount, fee: t.fee, priceTrx: t.price_trx, ts: t.ts, pending: false }));
    const fresh = before ? [] : pending().trades.filter((t) => t.token === address).reverse()
      .map((t) => ({ txId: t.txId, trader: t.trader, isBuy: t.isBuy, trx: t.trx, tokens: t.tokens, fee: t.fee, priceTrx: t.priceTrx, ts: t.ts, pending: true }));
    return { items: [...fresh, ...final].slice(0, limit) };
  });

  app.get('/tokens/:address/candles', async (req) => {
    const { address } = z.object({ address: addr }).parse(req.params);
    const { interval, limit } = z.object({ interval: z.enum(['1m', '5m', '15m', '1h', '4h', '1d']).default('5m'), limit: z.coerce.number().int().min(1).max(1000).default(300) }).parse(req.query);
    const ms = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '1h': 3600e3, '4h': 14400e3, '1d': 86400e3 }[interval];
    // Integer bucket math (node:sqlite binds JS numbers as REAL, so cast explicitly).
    const rows = db
      .prepare(
        `WITH b AS (SELECT CAST(ts / ? AS INTEGER) AS bucket, ts, log_index, price_trx, trx_amount, trx_equiv FROM trades WHERE token = ?)
         SELECT bucket * ? AS t,
                (SELECT price_trx FROM b b2 WHERE b2.bucket = b.bucket ORDER BY ts ASC, log_index ASC LIMIT 1) AS o,
                MAX(price_trx) AS h, MIN(price_trx) AS l,
                (SELECT price_trx FROM b b3 WHERE b3.bucket = b.bucket ORDER BY ts DESC, log_index DESC LIMIT 1) AS c,
                SUM(CAST(COALESCE(trx_equiv, trx_amount) AS REAL)) / 1e6 AS v
         FROM b GROUP BY bucket ORDER BY bucket DESC LIMIT ?`,
      )
      .all(ms, address, ms, limit) as Record<string, number>[];
    const items = rows.reverse();
    // Fold not-yet-final trades into the candles so the chart moves within seconds.
    for (const t of pending().trades.filter((x) => x.token === address)) {
      const bucket = Math.floor(t.ts / ms) * ms;
      const last = items[items.length - 1];
      const tv = Number(BigInt(t.trx)) / 1e6;
      if (last && last.t === bucket) {
        last.h = Math.max(last.h, t.priceTrx); last.l = Math.min(last.l, t.priceTrx); last.c = t.priceTrx; last.v += tv;
      } else if (!last || bucket > last.t) {
        items.push({ t: bucket, o: last ? last.c : t.priceTrx, h: t.priceTrx, l: t.priceTrx, c: t.priceTrx, v: tv });
      }
    }
    return { interval, items };
  });

  app.get('/tokens/:address/holders', async (req) => {
    const { address } = z.object({ address: addr }).parse(req.params);
    const rows = db
      .prepare(`SELECT holder, amount FROM balances WHERE token = ? AND amount != '0' ORDER BY LENGTH(amount) DESC, amount DESC LIMIT 50`)
      .all(address) as { holder: string; amount: string }[];
    return { items: rows.map((r) => ({ holder: r.holder, amount: r.amount, isCurve: r.holder === config.LAUNCHPAD_ADDRESS })) };
  });

  app.post('/tokens/:address/report', { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } }, async (req) => {
    const reporter = requireAuth(req);
    const { address } = z.object({ address: addr }).parse(req.params);
    const { reason } = z.object({ reason: z.string().trim().min(3).max(300) }).parse(req.body);
    db.prepare('INSERT OR IGNORE INTO reports(token, reporter, reason, created_at) VALUES (?, ?, ?, ?)').run(address, reporter, reason, Date.now());
    return { ok: true };
  });

  // ------------------------------------------------------------ live feed
  const sockets = new Set<import('ws').WebSocket>();
  app.get('/ws', { websocket: true }, (socket) => {
    if (sockets.size >= 5_000) return socket.close(1013, 'busy');
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('message', () => {}); // server push only
  });
  indexer?.on('event', (e) => {
    const msg = JSON.stringify(e);
    for (const s of sockets) if (s.readyState === 1) s.send(msg);
  });

  return app;
}
