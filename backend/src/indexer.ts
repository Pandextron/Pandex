import { EventEmitter } from 'node:events';
import type { DB } from './db.js';
import { getMeta, setMeta, tx } from './db.js';
import { TronClient, decodeLog, launchpadIface, poolIface, routerIface, tokenIface, toBase58, toHex20, type TxInfo } from './chain.js';

const E18 = 10n ** 18n;
const SUN = 1_000_000;
const CURVE_SUPPLY = 800_000_000n * E18;
const TOTAL_SUPPLY_TOKENS = 1_000_000_000;

function feeCfg(a: Record<string, unknown>) {
  const recipients = (a.recipients as string[]).map((r) => String(r).toLowerCase());
  const bps = (a.bps as unknown[]).map((b) => Number(b));
  return {
    recipients: recipients
      .map((r, i) => ({ address: /^0x0{40}$/.test(r) ? null : toBase58(r), bps: bps[i] }))
      .filter((r) => r.address),
    burnBps: Number(a.burnBps),
  };
}

export interface IndexerOptions {
  launchpad: string; // base58
  startBlock: number;
  solidifiedOnly: boolean;
  pollMs: number;
  /** Launchpad's starting virtual reserves (read from the contract at boot). */
  initialVTrx: bigint;
  initialVToken: bigint;
  /** TRX value of one whole quote token and its decimals (paired curves); null while unknown. */
  quoteRate?: (quote: string) => { trxPerWhole: number; decimals: number } | null;
  /** Pandex router (its RouterTrade event names the real trader of a pool swap) and migrator (its pool swaps are
   *  buyback-and-burn, recorded like curve buybacks: trader = launchpad, excluded from organic volume). */
  router?: string;
  migrator?: string;
  /** WTRX (20-byte hex): the other side of a graduated TRX token's pool. */
  wtrxHex?: string;
}

/** A graduated token's locked SunSwap pool. */
interface PoolInfo { token: string; tokenIs0: boolean }

export interface PendingTrade {
  token: string; trader: string; isBuy: boolean; trx: string; tokens: string; fee: string;
  priceTrx: number; vToken: string; ts: number; txId: string; block: number; logIndex: number;
}
export interface PendingToken {
  token: string; creator: string; name: string; symbol: string; metadataHash: string; ts: number; block: number; txId: string;
}
interface PendingBlock { hash: string; trades: PendingTrade[]; tokens: PendingToken[] }

/** Price in TRX per whole token from virtual reserves (sun, 18-dec token units). */
export function priceTrx(vTrx: bigint, vToken: bigint): number {
  if (vToken === 0n) return 0;
  // (vTrx / 1e6) / (vToken / 1e18), computed with 1e12 extra precision
  return Number((vTrx * E18 * 1_000_000_000_000n) / vToken) / 1e12 / SUN;
}

/**
 * Follows the chain block by block, decodes Pandex events and writes them to the DB.
 * Each block is applied in one DB transaction together with the cursor, so a crash never
 * double-counts or skips a block.
 */
export class Indexer extends EventEmitter {
  private running = false;
  private launchpadHex: string;
  private knownTokens = new Set<string>(); // 20-byte hex
  private quoteOfToken = new Map<string, string>(); // paired token (base58) => quote (base58)
  private pools = new Map<string, PoolInfo>(); // graduated pool (20-byte hex) => token
  private routerHex: string | null;
  private migratorHex: string | null;
  /** Not-yet-final blocks between the indexed (solidified) cursor and the chain head. Re-read on every
   *  refresh and never written to the DB, so a replaced block simply disappears on the next refresh. */
  private pending = new Map<number, PendingBlock>();
  private lastPending = 0;
  /** Highest block seen at the chain head (for /health: how far behind the indexer is). */
  headSeen = 0;

  constructor(private db: DB, private client: TronClient, private opts: IndexerOptions) {
    super();
    this.launchpadHex = toHex20(opts.launchpad);
    this.routerHex = opts.router ? toHex20(opts.router) : null;
    this.migratorHex = opts.migrator ? toHex20(opts.migrator) : null;
    for (const r of db.prepare('SELECT address, quote, pool, pool_token0 FROM tokens').all() as { address: string; quote: string | null; pool: string | null; pool_token0: number | null }[]) {
      this.knownTokens.add(toHex20(r.address));
      if (r.quote) this.quoteOfToken.set(r.address, r.quote);
      if (r.pool && r.pool_token0 !== null) this.pools.set(toHex20(r.pool), { token: r.address, tokenIs0: r.pool_token0 === 1 });
    }
  }

  get cursor(): number {
    const v = getMeta(this.db, 'cursor');
    return v === undefined ? this.opts.startBlock - 1 : Number(v);
  }

  async start() {
    this.running = true;
    while (this.running) {
      try {
        const n = await this.tick();
        // Fresh blocks are shown even while the indexer is still catching up (throttled to every ~3 s).
        if (this.opts.solidifiedOnly && Date.now() - this.lastPending > 3000) {
          this.lastPending = Date.now();
          await this.refreshPending().catch((e) => this.emit('error', e));
        }
        if (n === 0) await sleep(this.opts.pollMs);
      } catch (e) {
        this.emit('error', e);
        await sleep(Math.min(this.opts.pollMs * 4, 10_000));
      }
    }
  }

  stop() {
    this.running = false;
  }

  /** Index up to 200 blocks; fetched 8 at a time in parallel, applied strictly in order. */
  async tick(): Promise<number> {
    const head = await this.client.headBlock(this.opts.solidifiedOnly);
    this.headSeen = Math.max(this.headSeen, head);
    let processed = 0;
    let b = this.cursor + 1;
    while (b <= head && processed < 200) {
      const batch: number[] = [];
      for (let i = 0; i < 8 && b + i <= head; i++) batch.push(b + i);
      const infos = await Promise.all(batch.map((n) => withRetry(() => this.client.blockTxInfos(n))));
      for (let i = 0; i < batch.length; i++) {
        const events = this.applyBlock(batch[i], infos[i]);
        for (const e of events) this.emit('event', e);
      }
      processed += batch.length;
      b += batch.length;
    }
    return processed;
  }

  /** Read blocks newer than the final cursor (about the last minute) and keep their Pandex events in memory. */
  async refreshPending() {
    const solid = this.cursor;
    const head = await this.client.headBlock(false);
    if (head <= solid) { this.pending.clear(); return; }
    // The newest ~40 blocks (2 min): when caught up that covers everything above the final cursor; while
    // catching up it still shows brand-new launches and trades.
    const start = Math.max(solid + 1, head - 40);
    const end = head;
    const ids = await this.client.blockIds(start, end + 1);
    for (const k of [...this.pending.keys()]) if (k < start || k > end || ids.get(k) !== this.pending.get(k)!.hash) this.pending.delete(k);
    for (let b = start; b <= end; b++) {
      const hash = ids.get(b);
      if (!hash || this.pending.has(b)) continue;
      const infos = await withRetry(() => this.client.blockTxInfos(b));
      const pb: PendingBlock = { hash, trades: [], tokens: [] };
      for (const info of infos) {
        if (info.receipt?.result && info.receipt.result !== 'SUCCESS') continue;
        (info.log ?? []).forEach((log, i) => {
          if (log.address.toLowerCase() !== this.launchpadHex) return;
          const ev = decodeLog(launchpadIface, log);
          if (!ev) return;
          const a = ev.args;
          if (ev.name === 'TokenCreated') {
            const t: PendingToken = { token: toBase58(a.token as string), creator: toBase58(a.creator as string), name: String(a.name).slice(0, 64),
              symbol: String(a.symbol).slice(0, 16), metadataHash: String(a.metadataHash).toLowerCase(), ts: info.blockTimeStamp, block: b, txId: info.id };
            pb.tokens.push(t);
            this.emit('event', { type: 'token_created', token: t.token, creator: t.creator, name: t.name, symbol: t.symbol, ts: t.ts, pending: true });
          } else if (ev.name === 'Trade') {
            const vTrx = BigInt(String(a.vTrx)), vToken = BigInt(String(a.vToken));
            const ptok = toBase58(a.token as string);
            const tr: PendingTrade = { token: ptok, trader: toBase58(a.trader as string), isBuy: Boolean(a.isBuy),
              trx: this.trxEquiv(ptok, BigInt(String(a.trxAmount))).toString(), tokens: String(a.tokenAmount), fee: String(a.fee), priceTrx: this.priceFor(ptok, vTrx, vToken).priceTrx,
              vToken: vToken.toString(), ts: info.blockTimeStamp, txId: info.id, block: b, logIndex: i };
            pb.trades.push(tr);
            this.emit('event', { type: 'trade', token: tr.token, trader: tr.trader, isBuy: tr.isBuy, trx: tr.trx, tokens: tr.tokens, price: tr.priceTrx, ts: tr.ts, txId: tr.txId, pending: true });
          }
        });
      }
      this.pending.set(b, pb);
    }
  }

  /** Pending (not yet final) Pandex activity, oldest first. */
  pendingView(): { tokens: PendingToken[]; trades: PendingTrade[] } {
    const blocks = [...this.pending.entries()].filter(([b]) => b > this.cursor).sort((x, y) => x[0] - y[0]);
    return { tokens: blocks.flatMap(([, p]) => p.tokens), trades: blocks.flatMap(([, p]) => p.trades) };
  }

  /** Price of a token in TRX (and in its quote token when paired) from virtual reserves. */
  priceFor(token: string, vQ: bigint, vToken: bigint): { priceTrx: number; priceQuote: number | null } {
    const q = this.quoteOfToken.get(token);
    if (!q) return { priceTrx: priceTrx(vQ, vToken), priceQuote: null };
    const r = this.opts.quoteRate?.(q);
    const dec = r?.decimals ?? 18;
    if (vToken === 0n) return { priceTrx: 0, priceQuote: 0 };
    const pq = Number((vQ * E18 * 1_000_000_000_000n) / vToken) / 1e12 / 10 ** dec;
    return { priceTrx: pq * (r?.trxPerWhole ?? 0), priceQuote: pq };
  }

  /** TRX value (sun) of a raw amount of the token's curve asset. */
  trxEquiv(token: string, raw: bigint): bigint {
    const q = this.quoteOfToken.get(token);
    if (!q) return raw;
    const r = this.opts.quoteRate?.(q);
    if (!r || !r.trxPerWhole) return 0n;
    return BigInt(Math.round((Number(raw) / 10 ** r.decimals) * r.trxPerWhole * SUN));
  }

  quoteOf(token: string): string | null {
    return this.quoteOfToken.get(token) ?? null;
  }

  /** Bonding-curve progress implied by a virtual token reserve. */
  progressFromVToken(vToken: bigint): number {
    const sold = this.opts.initialVToken - vToken;
    return Math.max(0, Math.min(1, Number((sold * 1_000_000n) / CURVE_SUPPLY) / 1_000_000));
  }

  initialPrice(): number {
    return priceTrx(this.opts.initialVTrx, this.opts.initialVToken);
  }

  /** A trade in a graduated token's pool: recorded like a curve trade so the chart, trades and volume continue. */
  private onPoolSwap(p: PoolInfo, a: Record<string, unknown>, routerUser: Map<string, string>, ctx: { txId: string; logIndex: number; block: number; ts: number }) {
    const a0 = BigInt(String(a.amount0)), a1 = BigInt(String(a.amount1));
    const tokDelta = p.tokenIs0 ? a0 : a1; // pool's view: negative = paid out
    const qDelta = p.tokenIs0 ? a1 : a0;
    if (tokDelta === 0n || qDelta === 0n) return null;
    const isBuy = tokDelta < 0n;
    const tokenAmount = tokDelta < 0n ? -tokDelta : tokDelta;
    const quoteAmount = qDelta < 0n ? -qDelta : qDelta;
    const recipient = String(a.recipient).toLowerCase().replace(/^0x/, '');
    const BURN_HEX = '000000000000000000000000000000000000dead';
    const isBuyback = (this.migratorHex !== null && recipient.endsWith(this.migratorHex)) || recipient.endsWith(BURN_HEX);
    const trader = isBuyback ? this.opts.launchpad : routerUser.get(p.token) ?? toBase58('0x' + recipient.slice(-40));
    // Price after the swap from sqrtPriceX96: token1 per token0 = (s / 2^96)^2 in raw units.
    const s = BigInt(String(a.sqrtPriceX96));
    const q = this.quoteOfToken.get(p.token);
    const qDec = q ? this.opts.quoteRate?.(q)?.decimals ?? 18 : 6;
    const sq = Number(s) / 2 ** 96; // float keeps the precision of very small raw prices (18 vs 6 decimals)
    const raw1per0 = sq * sq;
    const quotePerRawToken = p.tokenIs0 ? raw1per0 : raw1per0 > 0 ? 1 / raw1per0 : 0;
    const priceQuote = (quotePerRawToken * 1e18) / 10 ** qDec; // quote per whole token
    const rate = q ? this.opts.quoteRate?.(q)?.trxPerWhole ?? 0 : 1;
    const price = priceQuote * rate;
    const trxEq = this.trxEquiv(p.token, quoteAmount);
    const res = this.db
      .prepare(
        `INSERT OR IGNORE INTO trades(tx_id, log_index, token, trader, is_buy, trx_amount, token_amount, fee, price_trx, block, ts, trx_equiv, fee_equiv)
         VALUES (?, ?, ?, ?, ?, ?, ?, '0', ?, ?, ?, ?, '0')`,
      )
      .run(ctx.txId, ctx.logIndex, p.token, trader, isBuy ? 1 : 0, quoteAmount.toString(), tokenAmount.toString(), price, ctx.block, ctx.ts, trxEq.toString());
    if (res.changes === 0) return null;
    this.db.prepare(
      `UPDATE tokens SET price_trx = ?, price_quote = ?, mcap_trx = ?, volume_trx = volume_trx + ?, trades = trades + 1, last_trade_at = ? WHERE address = ?`,
    ).run(price, q ? priceQuote : null, price * TOTAL_SUPPLY_TOKENS, isBuyback ? 0 : Number(trxEq) / SUN, ctx.ts, p.token);
    return { type: 'trade', token: p.token, trader, isBuy, trx: trxEq.toString(), tokens: tokenAmount.toString(), price, ts: ctx.ts, txId: ctx.txId, dex: true };
  }

  private applyBlock(block: number, infos: TxInfo[]) {
    const out: Array<Record<string, unknown>> = [];
    tx(this.db, () => {
      for (const info of infos) {
        if (info.receipt?.result && info.receipt.result !== 'SUCCESS') continue;
        const logs = info.log ?? [];
        // The router names the wallet behind pool swaps it made in this transaction.
        const routerUser = new Map<string, string>(); // token base58 => user base58
        if (this.routerHex) for (const log of logs) {
          if (log.address.toLowerCase() !== this.routerHex) continue;
          const ev = decodeLog(routerIface, log);
          if (ev?.name === 'RouterTrade') routerUser.set(toBase58(ev.args.token as string), toBase58(ev.args.user as string));
        }
        logs.forEach((log, i) => {
          const addr = log.address.toLowerCase();
          const ts = info.blockTimeStamp;
          const pool = this.pools.get(addr);
          if (pool) {
            const ev = decodeLog(poolIface, log);
            if (ev?.name === 'Swap') {
              const r = this.onPoolSwap(pool, ev.args, routerUser, { txId: info.id, logIndex: i, block, ts });
              if (r) out.push(r);
            }
            return;
          }
          if (addr === this.launchpadHex) {
            const ev = decodeLog(launchpadIface, log);
            if (ev) {
              const r = this.onLaunchpadEvent(ev.name, ev.args, { txId: info.id, logIndex: i, block, ts });
              if (r) out.push(r);
            }
          } else if (this.knownTokens.has(addr)) {
            const ev = decodeLog(tokenIface, log);
            if (ev?.name === 'Transfer') this.onTransfer(toBase58(addr), ev.args);
          }
        });
      }
      setMeta(this.db, 'cursor', String(block));
    });
    return out;
  }

  private onLaunchpadEvent(
    name: string,
    a: Record<string, unknown>,
    ctx: { txId: string; logIndex: number; block: number; ts: number },
  ): Record<string, unknown> | null {
    const db = this.db;
    switch (name) {
      case 'TokenCreated': {
        const token = toBase58(a.token as string);
        const creator = toBase58(a.creator as string);
        const p0 = priceTrx(this.opts.initialVTrx, this.opts.initialVToken);
        db.prepare(
          `INSERT OR IGNORE INTO tokens(address, creator, name, symbol, metadata_hash, created_block, created_at, create_tx, v_trx, v_token, price_trx, mcap_trx)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(token, creator, String(a.name).slice(0, 64), String(a.symbol).slice(0, 16), String(a.metadataHash).toLowerCase(), ctx.block, ctx.ts, ctx.txId,
          this.opts.initialVTrx.toString(), this.opts.initialVToken.toString(), p0, p0 * TOTAL_SUPPLY_TOKENS);
        this.knownTokens.add(toHex20(token));
        // Tokens are minted to the launchpad in the constructor (before this event), so seed its balance.
        db.prepare('INSERT OR REPLACE INTO balances(token, holder, amount) VALUES (?, ?, ?)').run(token, this.opts.launchpad, (BigInt(TOTAL_SUPPLY_TOKENS) * E18).toString());
        return { type: 'token_created', token, creator, name: a.name, symbol: a.symbol, ts: ctx.ts };
      }
      case 'Trade': {
        const token = toBase58(a.token as string);
        const trader = toBase58(a.trader as string);
        const isBuy = Boolean(a.isBuy);
        const trxAmount = BigInt(String(a.trxAmount));
        const tokenAmount = BigInt(String(a.tokenAmount));
        const fee = BigInt(String(a.fee));
        const vTrx = BigInt(String(a.vTrx));
        const vToken = BigInt(String(a.vToken));
        const { priceTrx: price, priceQuote } = this.priceFor(token, vTrx, vToken);
        const trxEq = this.trxEquiv(token, trxAmount);
        const feeEq = this.trxEquiv(token, fee);
        const row = db.prepare('SELECT sold, real_trx FROM tokens WHERE address = ?').get(token) as { sold: string; real_trx: string } | undefined;
        if (!row) return null;
        const sold = isBuy ? BigInt(row.sold) + tokenAmount : BigInt(row.sold) - tokenAmount;
        const netTrx = isBuy ? trxAmount - fee : trxAmount + fee; // TRX added to / removed from the curve
        const realTrx = isBuy ? BigInt(row.real_trx) + netTrx : BigInt(row.real_trx) - netTrx;
        const progress = Number((sold * 1_000_000n) / CURVE_SUPPLY) / 1_000_000;
        const res = db
          .prepare(
            `INSERT OR IGNORE INTO trades(tx_id, log_index, token, trader, is_buy, trx_amount, token_amount, fee, price_trx, block, ts, trx_equiv, fee_equiv)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(ctx.txId, ctx.logIndex, token, trader, isBuy ? 1 : 0, trxAmount.toString(), tokenAmount.toString(), fee.toString(), price, ctx.block, ctx.ts, trxEq.toString(), feeEq.toString());
        if (res.changes === 0) return null; // already indexed
        db.prepare(
          `UPDATE tokens SET v_trx = ?, v_token = ?, sold = ?, real_trx = ?, price_trx = ?, price_quote = ?, mcap_trx = ?, progress = ?,
             volume_trx = volume_trx + ?, trades = trades + 1, last_trade_at = ? WHERE address = ?`,
        ).run(vTrx.toString(), vToken.toString(), sold.toString(), (realTrx < 0n ? 0n : realTrx).toString(), price, priceQuote, price * TOTAL_SUPPLY_TOKENS, progress, Number(trxEq) / SUN, ctx.ts, token);
        return { type: 'trade', token, trader, isBuy, trx: trxEq.toString(), tokens: tokenAmount.toString(), price, progress, ts: ctx.ts, txId: ctx.txId };
      }
      case 'TokenPaired': {
        const token = toBase58(a.token as string);
        const quote = toBase58(a.quote as string);
        this.quoteOfToken.set(token, quote);
        const v0 = BigInt(String(a.virtualQuote));
        const { priceTrx: p0, priceQuote } = this.priceFor(token, v0, this.opts.initialVToken);
        db.prepare('UPDATE tokens SET quote = ?, v_trx = ?, price_trx = ?, price_quote = ?, mcap_trx = ? WHERE address = ?')
          .run(quote, v0.toString(), p0, priceQuote, p0 * TOTAL_SUPPLY_TOKENS, token);
        return { type: 'token_paired', token, quote, ts: ctx.ts };
      }
      case 'FeeConfigSet': {
        const token = toBase58(a.token as string);
        db.prepare('UPDATE tokens SET fee_config = ?, holder_bps = ?, pending_fee_config = NULL WHERE address = ?')
          .run(JSON.stringify(feeCfg(a)), Number(a.holderBps ?? 0), token);
        return { type: 'fee_config', token, ts: ctx.ts };
      }
      case 'FeeConfigProposed': {
        const token = toBase58(a.token as string);
        db.prepare('UPDATE tokens SET pending_fee_config = ? WHERE address = ?')
          .run(JSON.stringify({ ...feeCfg(a), holderBps: Number(a.holderBps), effectiveAt: Number(a.effectiveAt) * 1000 }), token);
        return { type: 'fee_config', token, ts: ctx.ts };
      }
      case 'FeeConfigCancelled': {
        db.prepare('UPDATE tokens SET pending_fee_config = NULL WHERE address = ?').run(toBase58(a.token as string));
        return null;
      }
      case 'FeeAdminChanged': {
        const to = String(a.to).toLowerCase();
        db.prepare('UPDATE tokens SET fee_admin = ? WHERE address = ?').run(/^0x0{40}$/.test(to) ? null : toBase58(to), toBase58(a.token as string));
        return null;
      }
      case 'BurnModeSet': {
        db.prepare('UPDATE tokens SET manual_burn = ? WHERE address = ?').run(a.manual ? 1 : 0, toBase58(a.token as string));
        return null;
      }
      case 'HolderRewardsSet': {
        const token = toBase58(a.token as string);
        const rt = String(a.rewardToken).toLowerCase();
        db.prepare('UPDATE tokens SET holder_bps = ?, reward_token = ?, min_holder_balance = ? WHERE address = ?').run(
          Number(a.holderBps), /^0x0{40}$/.test(rt) ? 'TRX' : toBase58(rt), String(a.minHolderBalance), token);
        return null;
      }
      case 'HolderRewardsFunded': {
        const token = toBase58(a.token as string);
        db.prepare('UPDATE tokens SET rewards_funded_trx = rewards_funded_trx + ? WHERE address = ?').run(Number(this.trxEquiv(token, BigInt(String(a.trx)))) / SUN, token);
        return { type: 'rewards_funded', token, trx: String(a.trx), ts: ctx.ts };
      }
      case 'BuybackBurn': {
        const token = toBase58(a.token as string);
        const row = db.prepare('SELECT burned FROM tokens WHERE address = ?').get(token) as { burned: string } | undefined;
        if (!row) return null;
        const burned = BigInt(row.burned) + BigInt(String(a.tokensBurned));
        db.prepare('UPDATE tokens SET burned = ? WHERE address = ?').run(burned.toString(), token);
        return { type: 'buyback_burn', token, trx: String(a.trxSpent), tokens: String(a.tokensBurned), ts: ctx.ts };
      }
      case 'CreatorFeePaid': {
        const token = toBase58(a.token as string);
        db.prepare('UPDATE tokens SET creator_fees_paid_trx = creator_fees_paid_trx + ? WHERE address = ?').run(Number(this.trxEquiv(token, BigInt(String(a.amount)))) / SUN, token);
        return null;
      }
      case 'CurveComplete': {
        const token = toBase58(a.token as string);
        db.prepare('UPDATE tokens SET complete = 1, progress = 1, completed_at = COALESCE(completed_at, ?) WHERE address = ?').run(ctx.ts, token);
        return { type: 'curve_complete', token, ts: ctx.ts };
      }
      case 'Migrated': {
        const token = toBase58(a.token as string);
        const pool = toBase58(a.pool as string);
        // V3 orders a pool's tokens by address: the token is token0 when its address is the smaller one.
        const q = this.quoteOfToken.get(token);
        const other = q ? toHex20(q) : this.opts.wtrxHex ?? '';
        const tokenIs0 = other ? toHex20(token) < other : true;
        db.prepare('UPDATE tokens SET migrated = 1, pool = ?, pool_token0 = ?, migrated_at = COALESCE(migrated_at, ?) WHERE address = ?').run(pool, tokenIs0 ? 1 : 0, ctx.ts, token);
        this.pools.set(toHex20(pool), { token, tokenIs0 });
        return { type: 'migrated', token, pool, ts: ctx.ts };
      }
      default:
        return null;
    }
  }

  private onTransfer(token: string, a: Record<string, unknown>) {
    const from = toBase58(a.from as string);
    const to = toBase58(a.to as string);
    const value = BigInt(String(a.value));
    const zero = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb';
    if (from === zero) return; // mint is seeded on TokenCreated
    const get = this.db.prepare('SELECT amount FROM balances WHERE token = ? AND holder = ?');
    const put = this.db.prepare('INSERT INTO balances(token, holder, amount) VALUES (?, ?, ?) ON CONFLICT(token, holder) DO UPDATE SET amount = excluded.amount');
    const fromBal = BigInt((get.get(token, from) as { amount: string } | undefined)?.amount ?? '0') - value;
    const toBal = BigInt((get.get(token, to) as { amount: string } | undefined)?.amount ?? '0') + value;
    put.run(token, from, (fromBal < 0n ? 0n : fromBal).toString());
    put.run(token, to, toBal.toString());
  }
}

/** Retry transient node errors (rate limits, timeouts) with backoff. */
async function withRetry<T>(fn: () => Promise<T>, tries = 5): Promise<T> {
  let delay = 500;
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) {
      if (i >= tries - 1) throw e;
      await sleep(delay);
      delay *= 2;
    }
  }
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
