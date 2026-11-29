import { TronWeb } from 'tronweb';
import type { DB } from './db.js';
import type { Config } from './config.js';

/**
 * Keeper: housekeeping transactions anyone could send, automated.
 *  1. distributeCreatorFees(token) when a token's creator pot passes a threshold (pays creators, holders, burns)
 *  2. PandexRewards.convert(token, minOut) when a token's holder-reward pot (non-TRX rewards) passes a threshold
 *  3. migrator.createPool(token) when a curve passes ~80%, so graduation stays cheap and under TRON's CPU cap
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

  constructor(private db: DB, private cfg: Config, private log: (msg: string, extra?: object) => void) {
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

  private async send(contract: string, sig: string, params: { type: string; value: unknown }[], label: string) {
    const { transaction, result } = await this.tw.transactionBuilder.triggerSmartContract(contract, sig, { feeLimit: 1_000 * SUN }, params, this.tw.defaultAddress.base58 as string);
    if (!result?.result) throw new Error('build failed');
    const signed = await this.tw.trx.sign(transaction);
    const sent = await this.tw.trx.sendRawTransaction(signed);
    if (!sent.result) throw new Error('broadcast failed');
    this.log(`keeper: ${label}`, { txid: sent.txid });
    return sent.txid as string;
  }

  async tick() {
    const tokens = this.db
      .prepare(`SELECT address, progress, complete, migrated, holder_bps, reward_token FROM tokens WHERE hidden = 0 ORDER BY last_trade_at DESC NULLS LAST LIMIT 300`)
      .all() as { address: string; progress: number; complete: number; migrated: number; holder_bps: number; reward_token: string | null }[];
    const launchpad = this.cfg.LAUNCHPAD_ADDRESS;

    for (const t of tokens) {
      // 1. creator fee distribution
      const kd = 'dist:' + t.address;
      if (!this.skip(kd)) {
        try {
          const pot = Number(BigInt('0x' + ((await this.read(launchpad, 'creatorPot(address)', [{ type: 'address', value: t.address }])) || '0'))) / SUN;
          if (pot >= this.cfg.KEEPER_DISTRIBUTE_MIN_TRX) await this.send(launchpad, 'distributeCreatorFees(address)', [{ type: 'address', value: t.address }], `distribute ${t.address} (${pot} TRX)`);
        } catch (e) { this.fail(kd); this.log('keeper distribute failed', { token: t.address, err: String(e) }); }
      }

      // 2. convert holder rewards for token-denominated reward tokens
      const vault = this.cfg.REWARDS_VAULT_ADDRESS;
      const kc = 'conv:' + t.address;
      if (vault && t.holder_bps > 0 && t.reward_token && t.reward_token !== 'TRX' && !this.skip(kc)) {
        try {
          const pot = BigInt('0x' + ((await this.read(vault, 'pot(address)', [{ type: 'address', value: t.address }])) || '0'));
          if (Number(pot) / SUN >= this.cfg.KEEPER_CONVERT_MIN_TRX) {
            const minOut = await this.minOutFor(vault, t.reward_token, pot);
            await this.send(vault, 'convert(address,uint256)', [{ type: 'address', value: t.address }, { type: 'uint256', value: minOut.toString() }], `convert ${t.address} (${Number(pot) / SUN} TRX)`);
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
    }
  }

  /** 95% of the spot-price output from the reward token's WTRX pool (protects conversions from sandwiching). */
  private async minOutFor(vault: string, rewardToken: string, trxIn: bigint): Promise<bigint> {
    const factory = TronWeb.address.fromHex('41' + (await this.read(vault, 'factory()')).slice(-40));
    const wtrx = TronWeb.address.fromHex('41' + (await this.read(vault, 'wtrx()')).slice(-40));
    const fee = Number(BigInt('0x' + (await this.read(vault, 'rewardPoolFee(address)', [{ type: 'address', value: rewardToken }]))));
    const pool = TronWeb.address.fromHex('41' + (await this.read(factory, 'getPool(address,address,uint24)', [{ type: 'address', value: rewardToken }, { type: 'address', value: wtrx }, { type: 'uint24', value: fee }])).slice(-40));
    const c = this.tw.contract(POOL_ABI as never, pool);
    const s0 = await c.slot0().call();
    const sqrtP = BigInt(String(s0[0] ?? s0.sqrtPriceX96));
    const t0 = TronWeb.address.fromHex(String(await c.token0().call()));
    const Q192 = 2n ** 192n;
    // price = token1 per token0 = sqrtP^2 / 2^192
    const out = t0 === wtrx ? (trxIn * sqrtP * sqrtP) / Q192 : (trxIn * Q192) / (sqrtP * sqrtP);
    return (out * 95n) / 100n;
  }
}
