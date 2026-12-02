import { short } from '../lib/format';
import { t } from '../lib/i18n';

export const SPLIT_COLORS = {
  wallets: ['#ff2338', '#ff6b7a', '#ffa3ad'],
  holders: '#ffd24a',
  burn: '#ff8a3d',
};

export interface SplitPart { kind: 'wallet' | 'holders' | 'burn'; label: string; sub?: string; pct: number; color: string; struck?: boolean }

/** Build legend rows from a routing (bps values). */
export function splitParts(
  recipients: { address: string; bps: number }[],
  holderBps: number,
  burnBps: number,
  opts: { me?: string | null; creator?: string; rewardSymbol?: string; inactive?: boolean; labels?: Record<string, string> } = {},
): SplitPart[] {
  const parts: SplitPart[] = recipients.map((r, i) => ({
    kind: 'wallet',
    label: opts.labels?.[r.address] || (r.address && (r.address === opts.creator || r.address === opts.me) ? (r.address === opts.me ? t('Your wallet') : t('Creator wallet')) : t('Wallet {n}', { n: i + 1 })),
    sub: r.address ? short(r.address) : t('address not set'),
    pct: r.bps / 100,
    color: SPLIT_COLORS.wallets[i] ?? SPLIT_COLORS.wallets[0],
    struck: opts.inactive,
  }));
  if (holderBps > 0) parts.push({ kind: 'holders', label: t('Holder rewards'), sub: t('paid in {s}', { s: opts.rewardSymbol ?? 'TRX' }), pct: holderBps / 100, color: SPLIT_COLORS.holders });
  if (burnBps > 0) parts.push({ kind: 'burn', label: t('Buyback & burn'), sub: t('buys the token and burns it'), pct: burnBps / 100, color: SPLIT_COLORS.burn });
  return parts;
}

/** Colored bar + labelled legend, so every color has a name. */
export function FeeSplit({ parts }: { parts: SplitPart[] }) {
  const total = parts.reduce((s, p) => s + p.pct, 0);
  return (
    <div className="fee-split">
      <div className="split-bar">
        {parts.filter((p) => p.pct > 0).map((p, i) => <i key={i} style={{ width: (p.pct / Math.max(100, total)) * 100 + '%', background: p.color }} title={`${p.label} ${p.pct}%`} />)}
      </div>
      <ul className="split-legend">
        {parts.map((p, i) => (
          <li key={i}>
            <span className="swatch" style={{ background: p.color }} />
            <span className="what">
              <b style={p.struck ? { textDecoration: 'line-through' } : undefined}>{p.label}</b>
              {p.sub && <small className="mono">{p.sub}</small>}
            </span>
            <span className="pct mono">{p.pct}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
