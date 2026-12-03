/**
 * Logos bundled with the site (web/public/tokens, MIT-licensed SVGs from @web3icons/core and cryptocurrency-icons),
 * so pickers never depend on hotlinking another site. Matched by symbol.
 */
const BASE = import.meta.env.BASE_URL;
const LOCAL: Record<string, string> = {
  TRX: 'trx', WTRX: 'trx', SUN: 'sun', JST: 'jst', HTX: 'htx', USDT: 'usdt', USDD: 'usdd', WIN: 'win', BTT: 'btt', XAUT: 'xaut', BTC: 'btc', WBTC: 'btc',
};

export function logoFor(symbol: string, remote?: string): string | undefined {
  const k = LOCAL[symbol.toUpperCase()];
  return k ? `${BASE}tokens/${k}.svg` : remote;
}

/** Trading pairs we offer, in display order. Ones the current network's launchpad has not enabled show as unavailable. */
export const PLANNED_PAIRS: { symbol: string; name: string }[] = [
  { symbol: 'TRX', name: 'TRON' },
  { symbol: 'USDT', name: 'Tether USD' },
  { symbol: 'SUN', name: 'SUN' },
  { symbol: 'JST', name: 'JUST' },
  { symbol: 'HTX', name: 'HTX' },
  { symbol: 'BTC', name: 'Bitcoin' },
];

/** Real-world assets shown as "coming soon" (tokenized gold and stocks on TRON, once SunSwap has liquidity for them). */
export const RWA_SOON: { symbol: string; name: string }[] = [
  { symbol: 'XAUT', name: 'Tether Gold' },
  { symbol: 'TSLAx', name: 'Tesla' },
  { symbol: 'NVDAx', name: 'NVIDIA' },
  { symbol: 'AAPLx', name: 'Apple' },
  { symbol: 'SPYx', name: 'S&P 500' },
  { symbol: 'QQQx', name: 'Nasdaq 100' },
  { symbol: 'MSTRx', name: 'Strategy' },
  { symbol: 'COINx', name: 'Coinbase' },
];

/** Reward coins offered on mainnet, in display order (coins this network does not offer show greyed as "Mainnet"). */
export const PLANNED_REWARDS: { symbol: string; name: string; group: string }[] = [
  { symbol: 'TRX', name: 'TRON', group: 'Native' },
  { symbol: 'USDT', name: 'Tether USD', group: 'Stablecoins' },
  { symbol: 'BTC', name: 'Bitcoin (wrapped on TRON)', group: 'Majors' },
  { symbol: 'SUN', name: 'SUN', group: 'SUN ecosystem' },
  { symbol: 'JST', name: 'JUST', group: 'SUN ecosystem' },
  { symbol: 'BTT', name: 'BitTorrent', group: 'SUN ecosystem' },
  { symbol: 'HTX', name: 'HTX', group: 'SUN ecosystem' },
  { symbol: 'WIN', name: 'WINkLink', group: 'SUN ecosystem' },
  { symbol: 'SUNDOG', name: 'Sundog', group: 'Memecoins' },
];
