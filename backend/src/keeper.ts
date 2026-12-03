import { TronWeb } from 'tronweb';
import type { DB } from './db.js';
import type { Config } from './config.js';

/**
 * Keeper: housekeeping transactions anyone could send, automated.
 *  1. distributeCreatorFees(token) when a token's creator pot passes a threshold (pays creators, holders, burns)
 *  2. PandexRewards.convert(token, minOut) when a token's holder-reward pot (non-TRX rewards) passes a threshold
 *  3. migrator.createPool(token) when a curve passes ~80%, so graduation stays cheap and under TRON's CPU cap
 *  3b. launchpad.graduate(token) as soon as a curve is full (anyone may call it; this keeps it automatic)
 *  4. launchpad.burnPending(token) when a burn vault may be fired (auto mode, expired hold, inactive admin)
 *  5. rewardToken.payout(holders) for holders whose rewards reached the automatic payout minimum
 *  6. migrator.collectFees(token) for graduated tokens, periodically
 * The keeper key has no access to funds: the contracts only let it trigger these actions.
 */
const SUN = 1_000_000;
const POOL_ABI = [
  { type: 'function', name: 'slot0', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint160' }, { type: 'int24' }, { type: 'uint16' }, { type: 'uint16' }, { type: 'uint16' }, { type: 'uint8' }, { type: 'bool' }] },
  { type: 'function', name: 'token0', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
];

export class Keeper {
  private tw: TronWeb;
  private failures = new Map<string, number>(); // backoff per action
  private running = false;
  private lastRun = new Map<string, number>(); // periodic jobs per token

  constructor(
    private db: DB,
    private cfg: Config,
    private log: (msg: string, extra?: object) => void,
    /** TRX value of one whole quote token (paired curves), for thresholds. */
    private quoteRate: (quote: string) => { trxPerWhole: number; decimals: number } | null = () => null,
  ) {
    this.tw = new TronWeb({ fullHost: cfg.TRON_NODE, privateKey: cfg.KEEPER_KEY!, headers: cfg.TRONGRID_API_KEY ? { 'TRON-PRO-API-KEY': cfg.TRONGRID_API_KEY } : {} });
  }

  start() {
    this.running = true;
    const loop = async () => {
      while (this.running) {
        try { await this.tick(); } catch (e) { this.log('keeper tick failed', { err: String(e) }); }
        await new Promise((r) => setTimeout(r, this.cfg.KEEPER_INTERVAL_MS));
      }
    };
    void loop();
  }

  stop() { this.running = false; }

  private skip(key: string) {
    const until = this.failures.get(key);
    return until !== undefined && until > Date.now();
  }
  private fail(key: string) { this.failures.set(key, Date.now() + 30 * 60_000); }

  private async read(contract: string, sig: string, params: { type: string; value: unknown }[] = []) {
    const r = await this.tw.transactionBuilder.triggerConstantContract(contract, sig, {}, params, this.tw.defaultAddress.base58 as string);
    return r.constant_result?.[0] ?? '';
  }

  /** Last "keeper needs more TRX" problem, for /health and alerts (null when fine). */
  shortfall: { label: string; needTrx: number; haveTrx: number; at: number } | null = null;

  /**
   * Dry-run first, then send with a fee limit sized to the measured energy (+30%). If the wallet cannot cover that
   * (its staked energy counted), the transaction is NOT sent: a failed send would still burn everything up to the
   * fee limit. Graduations (deploying a SunSwap pool) cost ~8M energy, ~800 TRX at 100 sun/energy.
   */
  private async send(contract: string, sig: string, params: { type: string; value: unknown }[], label: string) {
    const from = this.tw.defaultAddress.base58 as string;
    const [sim, res, bal, chain] = await Promise.all([
      this.tw.transactionBuilder.triggerConstantContract(contract, sig, {}, params, from),
      this.tw.trx.getAccountResources(from).catch(() => ({} as Record<string, number>)),
      this.tw.trx.getBalance(from),
      this.tw.trx.getChainParameters().catch(() => [] as { key: string; value?: number }[]),
    ]);
    const ret = (sim.transaction as unknown as { ret?: { ret?: string }[] } | undefined)?.ret;
    if (!sim.result?.result || ret?.some((x) => x.ret === 'FAILED')) throw new Error('dry run failed');
    const energy = Number((sim as { energy_used?: number }).energy_used ?? 0);
    const price = (chain as { key: string; value?: number }[]).find((x) => x.key === 'getEnergyFee')?.value ?? 100;
    const r = res as Record<string, number>;
    const staked = Math.max(0, (r.EnergyLimit ?? 0) - (r.EnergyUsed ?? 0));
    const needSun = Math.ceil(Math.max(0, energy * 1.3 - staked) * price) + 2 * SUN; // +2 TRX bandwidth margin
    const haveSun = Number(bal);
    if (needSun > haveSun) {
      this.shortfall = { label, needTrx: needSun / SUN, haveTrx: haveSun / SUN, at: Date.now() };
      throw new Error(`keeper needs ~${(needSun / SUN).toFixed(0)} TRX for "${label}" but has ${(haveSun / SUN).toFixed(0)} TRX; not sent`);
    }
    const feeLimit = Math.min(Math.max(Math.ceil(energy * 1.3 * price), 20 * SUN), 3_000 * SUN);
    const { transaction, result } = await this.tw.transactionBuilder.triggerSmartContract(contract, sig, { feeLimit }, params, from);
    if (!result?.result) throw new Error('build failed');
    const signed = await this.tw.trx.sign(transaction);
    const sent = await this.tw.trx.sendRawTransaction(signed);
    if (!sent.result) throw new Error('broadcast failed');
    this.shortfall = null;
    this.log(`keeper: ${label}`, { txid: sent.txid, energy, feeLimitTrx: feeLimit / SUN });
    return sent.txid as string;
  }

  async tick() {
    const tokens = this.db
      .prepare(`SELECT address, progress, complete, migrated, pool, holder_bps, reward_token, min_holder_balance, quote FROM tokens WHERE hidden = 0 ORDER BY last_trade_at DESC NULLS LAST LIMIT 300`)
      .all() as { address: string; progress: number; complete: number; migrated: number; pool: string | null; holder_bps: number; reward_token: string | null; min_holder_balance: string | null; quote: string | null }[];
    // Pots of paired curves are in their quote token: value them in TRX for the thresholds.
    const toTrx = (t: { quote: string | null }, raw: bigint) => {
      if (!t.quote) return Number(raw) / SUN;
      const r = this.quoteRate(t.quote);
      return r ? (Number(raw) / 10 ** r.decimals) * r.trxPerWhole : 0;
    };
    const launchpad = this.cfg.LAUNCHPAD_ADDRESS;

    for (const t of tokens) {
      // 1. creator fee distribution
      const kd = 'dist:' + t.address;
      if (!this.skip(kd)) {
        try {
          const pot = toTrx(t, BigInt('0x' + ((await this.read(launchpad, 'creatorPot(address)', [{ type: 'address', value: t.address }])) || '0')));
          if (pot >= this.cfg.KEEPER_DISTRIBUTE_MIN_TRX) {
            await this.send(launchpad, 'distributeCreatorFees(address)', [{ type: 'address', value: t.address }], `distribute ${t.address} (${pot} TRX)`);
            this.soon('payout:' + t.address, this.cfg.KEEPER_PAYOUT_EVERY_MS); // holders were just funded
          }
        } catch (e) { this.fail(kd); this.log('keeper distribute failed', { token: t.address, err: String(e) }); }
      }

      // 2. convert holder rewards when holders are paid in another coin than the fees arrive in
      //    (TRX curve -> USDT/SUN/BTC..., or a paired curve -> TRX/another coin); the vault routes it.
      const vault = this.cfg.REWARDS_VAULT_ADDRESS;
      const kc = 'conv:' + t.address;
      const feeCoin = t.quote ?? 'TRX';
      const rewardCoin = t.reward_token ?? 'TRX';
      if (vault && t.holder_bps > 0 && rewardCoin !== feeCoin && !this.skip(kc)) {
        try {
          const pot = BigInt('0x' + ((await this.read(vault, 'pot(address)', [{ type: 'address', value: t.address }])) || '0'));
          const potTrx = toTrx(t, pot);
          if (pot > 0n && potTrx >= this.cfg.KEEPER_CONVERT_MIN_TRX) {
            const minOut = await this.minOutFor(vault, t.address, rewardCoin, pot);
            await this.send(vault, 'convert(address,uint256)', [{ type: 'address', value: t.address }, { type: 'uint256', value: minOut.toString() }], `convert ${t.address} (${potTrx.toFixed(2)} TRX worth)`);
            this.soon('payout:' + t.address, this.cfg.KEEPER_PAYOUT_EVERY_MS);
          }
        } catch (e) { this.fail(kc); this.log('keeper convert failed', { token: t.address, err: String(e) }); }
      }

      // 3. pre-create the V3 pool near graduation
      const mig = this.cfg.MIGRATOR_ADDRESS;
      const kp = 'pool:' + t.address;
      if (mig && !t.migrated && t.progress >= this.cfg.KEEPER_PRECREATE_PROGRESS && !this.skip(kp)) {
        try {
          await this.send(mig, 'createPool(address)', [{ type: 'address', value: t.address }], `pre-create pool ${t.address}`);
          this.failures.set(kp, Number.MAX_SAFE_INTEGER); // once is enough (idempotent on-chain anyway)
        } catch (e) { this.fail(kp); this.log('keeper createPool failed', { token: t.address, err: String(e) }); }
      }

      // 3b. graduate a filled curve (permissionless; simulated first so a race with another caller costs nothing)
      const kg = 'grad:' + t.address;
      if (t.complete && !t.migrated && !this.skip(kg)) {
        try {
          if (await this.simulate(launchpad, 'graduate(address)', [{ type: 'address', value: t.address }])) {
            await this.send(launchpad, 'graduate(address)', [{ type: 'address', value: t.address }], `graduate ${t.address}`);
          }
          this.failures.set(kg, Date.now() + 60_000); // give the indexer a minute to see Migrated before trying again
        } catch (e) { this.failures.set(kg, Date.now() + 2 * 60_000); this.log('keeper graduate failed', { token: t.address, err: String(e) }); }
      }

      // 4. fire burn vaults that anyone may fire now (simulated first, so held burns are left alone)
      const kb = 'burn:' + t.address;
      if (!this.skip(kb)) {
        try {
          const vault = toTrx(t, BigInt('0x' + ((await this.read(launchpad, 'burnReserve(address)', [{ type: 'address', value: t.address }])) || '0')));
          if (vault >= this.cfg.KEEPER_BURN_MIN_TRX && (await this.simulate(launchpad, 'burnPending(address)', [{ type: 'address', value: t.address }]))) {
            await this.send(launchpad, 'burnPending(address)', [{ type: 'address', value: t.address }], `burn ${t.address} (${vault} TRX)`);
          }
        } catch (e) { this.fail(kb); this.log('keeper burn failed', { token: t.address, err: String(e) }); }
      }

      // 5. automatic holder payouts
      if (t.holder_bps > 0 && this.due('payout:' + t.address, this.cfg.KEEPER_PAYOUT_EVERY_MS)) {
        try { await this.payouts(t); } catch (e) { this.log('keeper payout failed', { token: t.address, err: String(e) }); }
      }

      // 6. collect DEX fees of graduated tokens (TRX side feeds the creator pot)
      if (mig && t.migrated && this.due('collect:' + t.address, this.cfg.KEEPER_COLLECT_EVERY_MS)) {
        try { await this.send(mig, 'collectFees(address)', [{ type: 'address', value: t.address }], `collect fees ${t.address}`); }
        catch (e) { this.log('keeper collect failed', { token: t.address, err: String(e) }); }
      }
    }
  }

  /** Make a periodic job run again ~30s from now (after the funding transaction has confirmed). */
  private soon(key: string, every: number) {
    this.lastRun.set(key, Date.now() - every + 30_000);
  }

  private due(key: string, every: number) {
    const last = this.lastRun.get(key) ?? 0;
    if (Date.now() - last < every) return false;
    this.lastRun.set(key, Date.now());
    return true;
  }

  /** Dry-run a state-changing call; true if it would succeed. */
  private async simulate(contract: string, sig: string, params: { type: string; value: unknown }[]) {
    const r = await this.tw.transactionBuilder.triggerConstantContract(contract, sig, {}, params, this.tw.defaultAddress.base58 as string);
    const ret = (r.transaction as unknown as { ret?: { ret?: string }[] } | undefined)?.ret;
    return Boolean(r.result?.result) && !ret?.some((x) => x.ret === 'FAILED');
  }

  private async payouts(t: { address: string; pool: string | null; reward_token: string | null; min_holder_balance: string | null }) {
    const vault = this.cfg.REWARDS_VAULT_ADDRESS;
    if (!vault) return;
    const rt = !t.reward_token || t.reward_token === 'TRX' ? 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb' : t.reward_token;
    const terms = await this.read(vault, 'payoutTerms(address)', [{ type: 'address', value: rt }]);
    const minPayout = BigInt('0x' + (terms.slice(0, 64) || '0'));
    const fee = BigInt('0x' + (terms.slice(64, 128) || '0'));
    if (minPayout === 0n) return;
    const floor = fee * 10n > minPayout ? fee * 10n : minPayout;
    const skipAddr = new Set([this.cfg.LAUNCHPAD_ADDRESS, t.pool, this.cfg.MIGRATOR_ADDRESS, vault, 'T9yD14Nj9j7xAB4dbGeiX9h8upfCg3PBbY']);
    const minBal = BigInt(t.min_holder_balance ?? '0');
    const holders = (this.db.prepare(`SELECT holder, amount FROM balances WHERE token = ? AND amount != '0'`).all(t.address) as { holder: string; amount: string }[])
      .filter((h) => !skipAddr.has(h.holder) && BigInt(h.amount) >= minBal)
      .slice(0, 500);
    const due: string[] = [];
    for (const h of holders) {
      const c = BigInt('0x' + ((await this.read(t.address, 'claimable(address)', [{ type: 'address', value: h.holder }])) || '0'));
      if (c >= floor) due.push(h.holder);
    }
    for (let i = 0; i < due.length; i += 40) {
      const batch = due.slice(i, i + 40);
      await this.send(t.address, 'payout(address[])', [{ type: 'address[]', value: batch }], `payout ${t.address} to ${batch.length} holders`);
    }
  }

  /** 95% of the vault's spot quote for converting the token's pot (router route, any number of hops); protects
   *  conversions from sandwiching. Falls back to the older TRX-only quote(rewardToken, trxIn). */
  private async minOutFor(vault: string, token: string, rewardCoin: string, pot: bigint): Promise<bigint> {
    let out = 0n;
    const hex = await this.read(vault, 'quoteConvert(address)', [{ type: 'address', value: token }]).catch(() => '');
    if (hex && hex.length >= 128) out = BigInt('0x' + hex.slice(64, 128));
    if (out === 0n && rewardCoin !== 'TRX') {
      const h2 = await this.read(vault, 'quote(address,uint256)', [{ type: 'address', value: rewardCoin }, { type: 'uint256', value: pot.toString() }]).catch(() => '');
      out = BigInt('0x' + (h2 || '0'));
    }
    if (out === 0n) throw new Error('no quote for ' + token);
    return (out * 95n) / 100n;
  }

}
