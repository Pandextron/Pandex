const SUB = '₀₁₂₃₄₅₆₇₈₉';

/** $1.2K / $3.4M style. */
export function usd(n: number): string {
  if (!isFinite(n)) return '—';
  if (n === 0) return '$0';
  const a = Math.abs(n);
  if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
  if (a >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + n.toFixed(a >= 1 ? 2 : 4);
}

/** Tiny prices with subscript zero count: 0.0₅1460 */
export function tinyPrice(n: number): string {
  if (!isFinite(n) || n === 0) return '0';
  if (n >= 0.01) return n.toPrecision(4);
  const s = n.toExponential(3); // 1.460e-6
  const [m, e] = s.split('e-');
  const zeros = Number(e) - 1;
  const digits = m.replace('.', '').replace(/0+$/, '');
  return '0.0' + String(zeros).split('').map((d) => SUB[Number(d)]).join('') + digits;
}

export function trx(sun: string | number | bigint, digits = 2): string {
  const v = Number(BigInt(String(sun))) / 1e6;
  return v.toLocaleString('en-US', { maximumFractionDigits: digits });
}

export function tokens(raw: string | bigint): string {
  const v = Number(BigInt(String(raw)) / 10n ** 12n) / 1e6;
  if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K';
  return v.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

export function short(addr: string, n = 4): string {
  return addr ? `${addr.slice(0, n + 1)}…${addr.slice(-n)}` : '';
}

export function ago(ms: number | null | undefined): string {
  if (!ms) return '—';
  const s = Math.max(1, Math.floor((Date.now() - ms) / 1000));
  if (s < 60) return s + 's';
  if (s < 3600) return Math.floor(s / 60) + 'm';
  if (s < 86400) return Math.floor(s / 3600) + 'h';
  return Math.floor(s / 86400) + 'd';
}

export function pct(n: number, digits = 1): string {
  return (n * 100).toFixed(digits) + '%';
}

const NET = (import.meta.env.VITE_NETWORK as string | undefined) ?? 'Mainnet';
export const tronscan = (path: string) =>
  `https://${NET === 'Nile' ? 'nile.' : NET === 'Shasta' ? 'shasta.' : ''}tronscan.org/#/${path}`;

/** Raw token amount (e.g. 18-decimal SUN) to a short human number. */
export function assetAmount(raw: string | bigint | number | null | undefined, decimals = 6, digits = 2): string {
  if (raw === null || raw === undefined) return '—';
  const v = Number(BigInt(String(raw))) / 10 ** decimals;
  if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e4) return (v / 1e3).toFixed(1) + 'K';
  return v.toLocaleString('en-US', { maximumFractionDigits: v < 1 ? 4 : digits });
}

/** Parse a decimal string into raw units. */
export function toRaw(amount: string, decimals: number): bigint {
  const [i, f = ''] = (amount || '0').split('.');
  return BigInt(i || '0') * 10n ** BigInt(decimals) + BigInt((f + '0'.repeat(decimals)).slice(0, decimals) || '0');
}
