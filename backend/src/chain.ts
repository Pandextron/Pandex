import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TronWeb, utils } from 'tronweb';

const { Interface } = utils.ethersUtils as unknown as { Interface: new (abi: unknown) => EthersInterface };

interface EthersInterface {
  parseLog(log: { topics: string[]; data: string }): { name: string; args: Record<string, unknown> & unknown[] } | null;
}

const here = path.dirname(fileURLToPath(import.meta.url));

/** ABIs come from the contracts package build output (npm run compile in ../contracts). */
function loadAbi(name: string): unknown[] {
  const p = process.env.ABI_DIR
    ? path.join(process.env.ABI_DIR, `${name}.json`)
    : path.resolve(here, '../../contracts/build', `${name}.json`);
  return JSON.parse(fs.readFileSync(p, 'utf8')).abi;
}

export const launchpadAbi = loadAbi('PandexLaunchpad');
export const tokenAbi = loadAbi('PandexToken');
export const launchpadIface = new Interface(launchpadAbi);
/** SunSwap V3 pool Swap (Uniswap V3 layout) and the Pandex router's trade event. */
export const poolIface = new Interface([
  'event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)',
]);
export const routerIface = new Interface([
  'event RouterTrade(address indexed user, address indexed token, bool isBuy, address otherCoin, uint256 otherAmount, uint256 tokenAmount)',
]);
export const tokenIface = new Interface(tokenAbi);

/** Raw log as returned by wallet/gettransactioninfobyblocknum (hex without 0x, address without 41 prefix). */
export interface RawLog {
  address: string;
  topics: string[];
  data?: string;
}

export interface TxInfo {
  id: string;
  blockNumber: number;
  blockTimeStamp: number;
  log?: RawLog[];
  receipt?: { result?: string };
}

export function decodeLog(iface: EthersInterface, log: RawLog) {
  try {
    return iface.parseLog({ topics: log.topics.map((t) => '0x' + t), data: '0x' + (log.data ?? '') });
  } catch {
    return null;
  }
}

/** 20-byte hex (no prefix) or 0x-hex -> base58 TRON address. */
export function toBase58(hex: string): string {
  const h = hex.replace(/^0x/, '').toLowerCase();
  return TronWeb.address.fromHex(h.length === 40 ? '41' + h : h);
}

/** base58 -> 20-byte lowercase hex without prefix (matches log.address). */
export function toHex20(base58: string): string {
  return TronWeb.address.toHex(base58).slice(2).toLowerCase();
}

export class TronClient {
  constructor(private node: string, private apiKey?: string) {}

  private async post<T>(p: string, body: unknown): Promise<T> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.apiKey) headers['TRON-PRO-API-KEY'] = this.apiKey;
    const res = await fetch(this.node + p, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`${p} HTTP ${res.status}${res.status === 429 ? ' (rate limited: set TRONGRID_API_KEY)' : ''}`);
    return (await res.json()) as T;
  }

  async headBlock(solidified: boolean): Promise<number> {
    const b = await this.post<{ block_header?: { raw_data: { number?: number } } }>(
      solidified ? '/walletsolidity/getnowblock' : '/wallet/getnowblock',
      {},
    );
    return b.block_header?.raw_data.number ?? 0;
  }

  async blockTxInfos(num: number): Promise<TxInfo[]> {
    const r = await this.post<TxInfo[] | Record<string, never>>('/wallet/gettransactioninfobyblocknum', { num });
    return Array.isArray(r) ? r : [];
  }

  /** Block ids for [start, endExclusive) (max 100) — used to detect replaced (forked) blocks. */
  async blockIds(start: number, endExclusive: number): Promise<Map<number, string>> {
    const r = await this.post<{ block?: { blockID: string; block_header: { raw_data: { number: number } } }[] }>(
      '/wallet/getblockbylimitnext',
      { startNum: start, endNum: endExclusive },
    );
    const m = new Map<number, string>();
    for (const b of r.block ?? []) m.set(b.block_header.raw_data.number, b.blockID);
    return m;
  }

  async blockTimestamp(num: number): Promise<number> {
    const b = await this.post<{ block_header?: { raw_data: { timestamp?: number } } }>('/wallet/getblockbynum', { num });
    return b.block_header?.raw_data.timestamp ?? 0;
  }
}

/** Verify a TIP-191 (signMessageV2) signature. */
export async function verifyMessage(node: string, message: string, signature: string): Promise<string | null> {
  try {
    const tw = new TronWeb({ fullHost: node });
    return await tw.trx.verifyMessageV2(message, signature);
  } catch {
    return null;
  }
}

export function keccakUtf8(s: string): string {
  return TronWeb.sha3(s); // 0x-prefixed keccak256
}
