import { EventEmitter } from 'node:events';
import type { DB } from './db.js';
import { getMeta, setMeta, tx } from './db.js';
import { TronClient, decodeLog, launchpadIface, tokenIface, toBase58, toHex20, type TxInfo } from './chain.js';

const E18 = 10n ** 18n;
const SUN = 1_000_000;
const CURVE_SUPPLY = 800_000_000n * E18;
const TOTAL_SUPPLY_TOKENS = 1_000_000_000;

export interface IndexerOptions {
  launchpad: string; // base58
  startBlock: number;
  solidifiedOnly: boolean;
  pollMs: number;
  /** Launchpad's starting virtual reserves (read from the contract at boot). */
  initialVTrx: bigint;
  initialVToken: bigint;
}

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

  constructor(private db: DB, private client: TronClient, private opts: IndexerOptions) {
    super();
    this.launchpadHex = toHex20(opts.launchpad);
    for (const r of db.prepare('SELECT address FROM tokens').all() as { address: string }[]) {
      this.knownTokens.add(toHex20(r.address));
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

  /** Index up to 50 blocks; returns how many were processed. */
  async tick(): Promise<number> {
    const head = await this.client.headBlock(this.opts.solidifiedOnly);
    let processed = 0;
    for (let b = this.cursor + 1; b <= head && processed < 50; b++) {
      const infos = await this.client.blockTxInfos(b);
      const events = this.applyBlock(b, infos);
      processed++;
      for (const e of events) this.emit('event', e);
    }
    return processed;
  }

  private applyBlock(block: number, infos: TxInfo[]) {
    const out: Array<Record<string, unknown>> = [];
    tx(this.db, () => {
      for (const info of infos) {
        if (info.receipt?.result && info.receipt.result !== 'SUCCESS') continue;
        const logs = info.log ?? [];
        logs.forEach((log, i) => {
          const addr = log.address.toLowerCase();
          const ts = info.blockTimeStamp;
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
        const price = priceTrx(vTrx, vToken);
        const row = db.prepare('SELECT sold, real_trx FROM tokens WHERE address = ?').get(token) as { sold: string; real_trx: string } | undefined;
        if (!row) return null;
        const sold = isBuy ? BigInt(row.sold) + tokenAmount : BigInt(row.sold) - tokenAmount;
        const netTrx = isBuy ? trxAmount - fee : trxAmount + fee; // TRX added to / removed from the curve
        const realTrx = isBuy ? BigInt(row.real_trx) + netTrx : BigInt(row.real_trx) - netTrx;
        const progress = Number((sold * 1_000_000n) / CURVE_SUPPLY) / 1_000_000;
        const res = db
          .prepare(
            `INSERT OR IGNORE INTO trades(tx_id, log_index, token, trader, is_buy, trx_amount, token_amount, fee, price_trx, block, ts)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(ctx.txId, ctx.logIndex, token, trader, isBuy ? 1 : 0, trxAmount.toString(), tokenAmount.toString(), fee.toString(), price, ctx.block, ctx.ts);
        if (res.changes === 0) return null; // already indexed
        db.prepare(
          `UPDATE tokens SET v_trx = ?, v_token = ?, sold = ?, real_trx = ?, price_trx = ?, mcap_trx = ?, progress = ?,
             volume_trx = volume_trx + ?, trades = trades + 1, last_trade_at = ? WHERE address = ?`,
        ).run(vTrx.toString(), vToken.toString(), sold.toString(), (realTrx < 0n ? 0n : realTrx).toString(), price, price * TOTAL_SUPPLY_TOKENS, progress, Number(trxAmount) / SUN, ctx.ts, token);
        return { type: 'trade', token, trader, isBuy, trx: trxAmount.toString(), tokens: tokenAmount.toString(), price, progress, ts: ctx.ts, txId: ctx.txId };
      }
      case 'FeeConfigSet': {
        const token = toBase58(a.token as string);
        const recipients = (a.recipients as string[]).map((r) => r.toLowerCase());
        const bps = (a.bps as unknown[]).map((b) => Number(b));
        const cfg = {
          recipients: recipients
            .map((r, i) => ({ address: /^0x0{40}$/.test(r) ? null : toBase58(r), bps: bps[i] }))
            .filter((r) => r.address),
          burnBps: Number(a.burnBps),
        };
        db.prepare('UPDATE tokens SET fee_config = ? WHERE address = ?').run(JSON.stringify(cfg), token);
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
        db.prepare('UPDATE tokens SET rewards_funded_trx = rewards_funded_trx + ? WHERE address = ?').run(Number(BigInt(String(a.trx))) / SUN, token);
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
        db.prepare('UPDATE tokens SET creator_fees_paid_trx = creator_fees_paid_trx + ? WHERE address = ?').run(Number(BigInt(String(a.amount))) / SUN, token);
        return null;
      }
      case 'CurveComplete': {
        const token = toBase58(a.token as string);
        db.prepare('UPDATE tokens SET complete = 1, progress = 1 WHERE address = ?').run(token);
        return { type: 'curve_complete', token, ts: ctx.ts };
      }
      case 'Migrated': {
        const token = toBase58(a.token as string);
        const pool = toBase58(a.pool as string);
        db.prepare('UPDATE tokens SET migrated = 1, pool = ? WHERE address = ?').run(pool, token);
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

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}
