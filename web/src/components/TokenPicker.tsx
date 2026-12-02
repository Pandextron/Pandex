import { useState } from 'react';
import type { RewardTokenInfo } from '../lib/api';
import { t } from '../lib/i18n';

/** Logo (or a lettered badge when the token has no logo). */
export function TokenLogo({ tok, size = 22 }: { tok: RewardTokenInfo; size?: number }) {
  const [broken, setBroken] = useState(false);
  return tok.logo && !broken
    ? <img onError={() => setBroken(true)} src={tok.logo} alt="" width={size} height={size} style={{ borderRadius: '50%', flex: 'none' }} loading="lazy" />
    : <span className="tok-badge" style={{ width: size, height: size, fontSize: size * 0.42 }}>{tok.symbol.slice(0, 3)}</span>;
}

/** Holder-reward token choice, grouped (Native / Stablecoins / SUN ecosystem / Memecoins), with logos. */
export function TokenPicker({ tokens, value, onChange }: { tokens: RewardTokenInfo[]; value: string; onChange: (address: string) => void }) {
  const groups = [...new Set(tokens.map((x) => x.group ?? 'Other'))];
  return (
    <div className="tok-picker" role="radiogroup" aria-label={t('Paid in')}>
      {groups.map((g) => (
        <div key={g} className="tok-group">
          <small>{t(g)}</small>
          <div className="tok-row">
            {tokens.filter((x) => (x.group ?? 'Other') === g).map((x) => (
              <button key={x.address} type="button" role="radio" aria-checked={value === x.address} aria-label={x.symbol}
                className={'tok-opt' + (value === x.address ? ' on' : '')} onClick={() => onChange(x.address)} title={x.name ?? x.symbol}>
                <TokenLogo tok={x} />
                <span>{x.symbol}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** "Trade against" choice for a new launch: TRX (default) or an allowlisted pair token, as big logo cards. */
export function PairPicker({ pairs, value, onChange }: { pairs: RewardTokenInfo[]; value: string; onChange: (address: string) => void }) {
  const all: (RewardTokenInfo & { hint: string })[] = [
    { symbol: 'TRX', address: 'TRX', decimals: 6, name: 'TRON', hint: t('Default · lowest network fees') },
    ...pairs.map((p) => ({ ...p, hint: t('Price, fees and rewards in {s}', { s: p.symbol }) })),
  ];
  return (
    <div className="pair-grid" role="radiogroup" aria-label={t('Trading pair')}>
      {all.map((p) => (
        <button key={p.address} type="button" role="radio" aria-checked={value === p.address} aria-label={`Pair with ${p.symbol}`}
          className={'pair-card' + (value === p.address ? ' on' : '')} onClick={() => onChange(p.address)}>
          {p.address === 'TRX' ? <span className="tok-badge trx" style={{ width: 40, height: 40, fontSize: 15 }}>TRX</span> : <TokenLogo tok={p} size={40} />}
          <span className="pair-text">
            <b>{p.symbol}</b>
            <small>{p.name ?? p.symbol}</small>
            <em>{p.hint}</em>
          </span>
          {value === p.address && <span className="pair-check" aria-hidden>✓</span>}
        </button>
      ))}
    </div>
  );
}
