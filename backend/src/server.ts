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
import type { DB } from './db.js';
import type { Indexer } from './indexer.js';
import { issueNonce, readSession, signSession, verifySignIn } from './auth.js';
import { HttpError, MAX_IMAGE_BYTES, metadataFields, metadataForToken, saveMetadata } from './metadata.js';

const TRON_ADDR = /^T[1-9A-HJ-NP-Za-km-z]{33}$/;
const addr = z.string().regex(TRON_ADDR, 'invalid TRON address');
const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

export interface AppDeps {
  config: Config;
  db: DB;
  indexer?: Indexer;
  sanctioned?: Set<string>;
}

export async function buildApp({ config, db, indexer, sanctioned = new Set() }: AppDeps): Promise<FastifyInstance> {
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
  await app.register(cors, { origin: origins, methods: ['GET', 'POST'], allowedHeaders: ['content-type', 'authorization'] });
  await app.register(rateLimit, { max: 300, timeWindow: '1 minute' });
  await app.register(multipart, { limits: { fileSize: MAX_IMAGE_BYTES, files: 1, fields: 10, fieldSize: 2_000 } });
  await app.register(websocket, { options: { maxPayload: 1024 } });

  // Geoblock (country comes from a trusted CDN header such as Cloudflare's CF-IPCountry).
  const blocked = new Set(config.BLOCKED_COUNTRIES.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean));
  app.addHook('onRequest', async (req, reply) => {
    if (req.url === '/health') return;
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
  app.get('/health', async () => ({ ok: true, indexedBlock: indexer?.cursor ?? null }));

  const rewardTokens = [{ symbol: 'TRX', address: 'TRX', decimals: 6 }].concat(
    config.REWARD_TOKENS.split(',').map((x) => x.trim()).filter(Boolean).map((x) => {
      const [symbol, address, decimals] = x.split(':');
      return { symbol, address, decimals: Number(decimals ?? 6) };
    }),
  );
  const rewardSymbol = (addr: unknown) => rewardTokens.find((t) => t.address === addr) ?? (addr ? { symbol: '?', address: String(addr), decimals: 6 } : null);

  app.get('/config', async () => ({
    launchpad: config.LAUNCHPAD_ADDRESS,
    trxUsd: config.TRX_USD,
    maxImageBytes: MAX_IMAGE_BYTES,
    rewardTokens,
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
    };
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
    return { items: rows.map(tokenRow) };
  });

  app.get('/tokens/:address', async (req, reply) => {
    const { address } = z.object({ address: addr }).parse(req.params);
    const r = db.prepare('SELECT * FROM tokens WHERE address = ? AND hidden = 0').get(address) as Record<string, unknown> | undefined;
    if (!r) return reply.code(404).send({ error: 'not found' });
    return tokenRow(r);
  });

  app.get('/tokens/:address/trades', async (req) => {
    const { address } = z.object({ address: addr }).parse(req.params);
    const { limit, before } = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), before: z.coerce.number().int().optional() }).parse(req.query);
    const rows = db
      .prepare(`SELECT tx_id, trader, is_buy, trx_amount, token_amount, fee, price_trx, ts FROM trades WHERE token = ? ${before ? 'AND ts < ?' : ''} ORDER BY ts DESC, log_index DESC LIMIT ?`)
      .all(...(before ? [address, before, limit] : [address, limit])) as Record<string, unknown>[];
    return { items: rows.map((t) => ({ txId: t.tx_id, trader: t.trader, isBuy: Boolean(t.is_buy), trx: t.trx_amount, tokens: t.token_amount, fee: t.fee, priceTrx: t.price_trx, ts: t.ts })) };
  });

  app.get('/tokens/:address/candles', async (req) => {
    const { address } = z.object({ address: addr }).parse(req.params);
    const { interval, limit } = z.object({ interval: z.enum(['1m', '5m', '15m', '1h', '4h', '1d']).default('5m'), limit: z.coerce.number().int().min(1).max(1000).default(300) }).parse(req.query);
    const ms = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '1h': 3600e3, '4h': 14400e3, '1d': 86400e3 }[interval];
    // Integer bucket math (node:sqlite binds JS numbers as REAL, so cast explicitly).
    const rows = db
      .prepare(
        `WITH b AS (SELECT CAST(ts / ? AS INTEGER) AS bucket, ts, log_index, price_trx, trx_amount FROM trades WHERE token = ?)
         SELECT bucket * ? AS t,
                (SELECT price_trx FROM b b2 WHERE b2.bucket = b.bucket ORDER BY ts ASC, log_index ASC LIMIT 1) AS o,
                MAX(price_trx) AS h, MIN(price_trx) AS l,
                (SELECT price_trx FROM b b3 WHERE b3.bucket = b.bucket ORDER BY ts DESC, log_index DESC LIMIT 1) AS c,
                SUM(CAST(trx_amount AS REAL)) / 1e6 AS v
         FROM b GROUP BY bucket ORDER BY bucket DESC LIMIT ?`,
      )
      .all(ms, address, ms, limit) as Record<string, number>[];
    return { interval, items: rows.reverse() };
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
