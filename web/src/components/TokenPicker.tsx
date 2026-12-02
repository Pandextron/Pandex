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
