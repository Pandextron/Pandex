import { short } from '../lib/format';
import { t } from '../lib/i18n';

export const SPLIT_COLORS = {
  wallets: ['#ff2338', '#ff7a45', '#c084fc'],
  holders: '#ffd24a',
  burn: '#38bdf8',
  empty: '#2a2a33',
};

export interface SplitPart { kind: 'wallet' | 'holders' | 'burn' | 'empty'; label: string; sub?: string; pct: number; color: string; struck?: boolean }

/** Build legend rows from a routing (bps values). */
export function splitParts(
  recipients: { address: string; bps: number; label?: string }[],
  holderBps: number,
  burnBps: number,
  opts: { me?: string | null; creator?: string; rewardSymbol?: string; inactive?: boolean; labels?: Record<string, string> } = {},
): SplitPart[] {
  const parts: SplitPart[] = recipients.map((r, i) => ({
    kind: 'wallet',
    label: r.label || opts.labels?.[r.address] || (r.address && (r.address === opts.creator || r.address === opts.me) ? (r.address === opts.me ? t('Your wallet') : t('Creator wallet')) : t('Wallet {n}', { n: i + 1 })),
    sub: r.address ? short(r.address) : t('address not set'),
    pct: r.bps / 100,
    color: SPLIT_COLORS.wallets[i] ?? SPLIT_COLORS.wallets[0],
    struck: opts.inactive,
  }));
  if (holderBps > 0) parts.push({ kind: 'holders', label: t('Holder rewards'), sub: t('paid in {s}', { s: opts.rewardSymbol ?? 'TRX' }), pct: holderBps / 100, color: SPLIT_COLORS.holders });
  if (burnBps > 0) parts.push({ kind: 'burn', label: t('Buyback & burn'), sub: t('buys the token and burns it'), pct: burnBps / 100, color: SPLIT_COLORS.burn });
  return parts;
}

/** Donut of the split. Gaps between slices keep every part visible; the center shows the allocated total. */
export function Donut({ parts, size = 168, center }: { parts: SplitPart[]; size?: number; center?: string }) {
  const r = 15.915; // circumference 100, so dash lengths are percentages
  const shown = parts.filter((p) => p.pct > 0);
  const gap = shown.length > 1 ? 0.8 : 0;
  let offset = 25; // start at 12 o'clock
  return (
    <svg className="donut" width={size} height={size} viewBox="0 0 42 42" role="img" aria-label={shown.map((p) => `${p.label} ${p.pct}%`).join(', ')}>
      <circle cx="21" cy="21" r={r} fill="none" stroke={SPLIT_COLORS.empty} strokeWidth="5.5" />
      {shown.map((p, i) => {
        const len = Math.max(0, Math.min(100, p.pct) - gap);
        const el = <circle key={i} cx="21" cy="21" r={r} fill="none" stroke={p.color} strokeWidth="5.5" strokeDasharray={`${len} ${100 - len}`} strokeDashoffset={offset}><title>{`${p.label} ${p.pct}%`}</title></circle>;
        offset -= p.pct;
        return el;
      })}
      {center && <text x="21" y="21" textAnchor="middle" dominantBaseline="central" className="donut-center">{center}</text>}
    </svg>
  );
}

/** Donut + labelled legend, so every color has a name. */
export function FeeSplit({ parts }: { parts: SplitPart[] }) {
  const total = parts.filter((p) => p.kind !== 'empty').reduce((s, p) => s + p.pct, 0);
  return (
    <div className="fee-split">
      <Donut parts={parts} size={132} center={`${Math.round(total)}%`} />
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
