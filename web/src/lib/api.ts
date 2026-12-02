import { config } from '../config';

export interface TokenMeta {
  v: number;
  name: string;
  symbol: string;
  description: string;
  image: string;
  links: { website: string | null; twitter: string | null; telegram: string | null };
  creator: string;
}

export interface Token {
  address: string;
  creator: string;
  name: string;
  symbol: string;
  metadataHash: string;
  metadata: TokenMeta | null;
  image: string | null;
  createdAt: number;
  priceTrx: number;
  priceUsd: number;
  mcapTrx: number;
  mcapUsd: number;
  progress: number;
  realTrx: string;
  volumeTrx: number;
  trades: number;
  lastTradeAt: number | null;
  complete: boolean;
  migrated: boolean;
  pool: string | null;
  feeConfig: { recipients: { address: string; bps: number }[]; burnBps: number } | null;
  burned: string;
  creatorFeesPaidTrx: number;
  rewards: {
    holderBps: number;
    rewardToken: RewardTokenInfo | null;
    minHolderBalance: string;
    fundedTrx: number;
  } | null;
  /** Pair token for paired launches (null = TRX). Curve amounts (realTrx, pots, burn vault) are in this token. */
  quote?: RewardTokenInfo | null;
  priceQuote?: number | null;
  /** Fee wallet labels set by the fee manager ("Marketing", "Dev"…), keyed by address. Single-token responses only. */
  labels?: Record<string, string>;
  admin?: {
    feeAdmin: string | null;
    pendingFeeConfig: { recipients: { address: string; bps: number }[]; burnBps: number; holderBps: number; effectiveAt: number } | null;
    manualBurn: boolean;
  };
}

export interface RewardTokenInfo { symbol: string; address: string; decimals: number; name?: string; logo?: string; group?: string; pair?: boolean }

export interface Trade {
  txId: string;
  trader: string;
  isBuy: boolean;
  trx: string;
  tokens: string;
  fee: string;
  priceTrx: number;
  ts: number;
  /** In a block that is not final yet (shown within seconds, confirmed after ~1 min). */
  pending?: boolean;
  /** Raw amount in the pair token (paired tokens only); `trx` is always the TRX value. */
  quoteAmount?: string | null;
}

export interface Candle { t: number; o: number; h: number; l: number; c: number; v: number }
export interface Holder { holder: string; amount: string; isCurve: boolean }
export interface AppConfig {
  launchpad: string; trxUsd: number; maxImageBytes: number; rewardTokens: RewardTokenInfo[]; zap?: string | null;
  publicApiUrl?: string;
  /** Tokens new launches may pair with (TRX is always available). */
  pairTokens?: RewardTokenInfo[];
  contracts?: { launchpad: string; migrator: string | null; rewardsVault: string | null; zap: string | null };
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const r = await fetch(config.apiUrl + path, { signal });
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new ApiError(r.status, (j as { error?: string }).error ?? `HTTP ${r.status}`);
  }
  return (await r.json()) as T; // a cancelled or truncated body throws instead of yielding {}
}

type LabelJob = { session: string; token: string; labels: { address: string; label: string }[]; until: number };
const QKEY = 'pandex.pendingLabels';
function readQueue(): LabelJob[] {
  try { return (JSON.parse(sessionStorage.getItem(QKEY) ?? '[]') as LabelJob[]).filter((x) => x.until > Date.now()); } catch { return []; }
}
function writeQueue(q: LabelJob[]) {
  try { sessionStorage.setItem(QKEY, JSON.stringify(q)); } catch { /* storage unavailable */ }
}
let draining = false;
/** Process queued label saves (safe to call any time; one loop at a time). */
export async function resumeLabelQueue() {
  if (draining) return;
  draining = true;
  try {
    for (let q = readQueue(); q.length; q = readQueue()) {
      for (const job of q) {
        try {
          await api.saveLabels(job.session, job.token, job.labels);
          writeQueue(readQueue().filter((x) => x.token !== job.token));
        } catch (e) {
          if (!(e instanceof ApiError) || e.status !== 404) writeQueue(readQueue().filter((x) => x.token !== job.token)); // give up on real errors
        }
      }
      if (readQueue().length) await new Promise((r) => setTimeout(r, 5000));
    }
  } finally {
    draining = false;
  }
}

export const api = {
  config: (s?: AbortSignal) => get<AppConfig>('/config', s),
  health: (s?: AbortSignal) => get<{ ok: boolean; indexedBlock: number | null; behindBlocks: number | null }>('/health', s),
  tokens: (q: { sort?: string; q?: string; creator?: string; status?: string; limit?: number }, s?: AbortSignal) => {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== '') p.set(k, String(v));
    return get<{ items: Token[] }>('/tokens?' + p.toString(), s);
  },
  token: (address: string, s?: AbortSignal) => get<Token>(`/tokens/${address}`, s),
  trades: (address: string, s?: AbortSignal) => get<{ items: Trade[] }>(`/tokens/${address}/trades?limit=100`, s),
  candles: (address: string, interval: string, s?: AbortSignal) => get<{ items: Candle[] }>(`/tokens/${address}/candles?interval=${interval}`, s),
  holders: (address: string, s?: AbortSignal) => get<{ items: Holder[] }>(`/tokens/${address}/holders`, s),
  imageUrl: (path: string | null) => (path ? config.apiUrl + path : null),

  async saveLabels(session: string, token: string, labels: { address: string; label: string }[]) {
    const r = await fetch(config.apiUrl + `/tokens/${token}/labels`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + session }, body: JSON.stringify({ labels }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new ApiError(r.status, (j as { error?: string }).error ?? `HTTP ${r.status}`);
  },

  /**
   * After a launch the token appears once its block is final (~1 min). Labels wait in sessionStorage and are
   * retried every 5 s (also after a page reload, via resumeLabelQueue) until the backend knows the token.
   */
  saveLabelsWhenIndexed(session: string, token: string, labels: { address: string; label: string }[]) {
    const q = readQueue().filter((x) => x.token !== token);
    q.push({ session, token, labels, until: Date.now() + 5 * 60_000 });
    writeQueue(q);
    return resumeLabelQueue();
  },

  async uploadMetadata(token: string, form: FormData) {
    const r = await fetch(config.apiUrl + '/metadata', { method: 'POST', body: form, headers: { authorization: 'Bearer ' + token } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const issues = (j as { issues?: { path: string; message: string }[] }).issues;
      throw new ApiError(r.status, issues?.length ? issues.map((i) => `${i.path}: ${i.message}`).join(', ') : (j as { error?: string }).error ?? `HTTP ${r.status}`);
    }
    return j as { metadataHash: string; doc: TokenMeta };
  },
};
