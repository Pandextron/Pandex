import { useState } from 'react';
import type { RewardTokenInfo } from '../lib/api';
import { t } from '../lib/i18n';
import { logoFor, PLANNED_PAIRS, PLANNED_REWARDS, RWA_SOON } from '../lib/tokens';

/** Logo (bundled for known tokens, else the list's URL), or a lettered badge when there is none. */
export function TokenLogo({ tok, size = 22 }: { tok: Pick<RewardTokenInfo, 'symbol' | 'logo'>; size?: number }) {
  const [broken, setBroken] = useState(false);
  const src = logoFor(tok.symbol, tok.logo);
  return src && !broken
    ? <img onError={() => setBroken(true)} src={src} alt="" width={size} height={size} style={{ borderRadius: '50%', flex: 'none' }} loading="lazy" />
    : <span className="tok-badge" style={{ width: size, height: size, fontSize: size * 0.36 }}>{tok.symbol.replace(/x$/, '').slice(0, 4)}</span>;
}

/** Holder-reward coin choice: the same logo-card grid as the pair picker. Coins offered on mainnet but not on this
 *  network show greyed with a "Mainnet" tag, like the pair picker. */
export function TokenPicker({ tokens, value, onChange }: { tokens: RewardTokenInfo[]; value: string; onChange: (address: string) => void }) {
  const live = tokens.map((x) => ({ ...x, off: false }));
  const extra = PLANNED_REWARDS
    .filter((p) => !tokens.some((x) => x.symbol.toUpperCase() === p.symbol))
    .map((p) => ({ symbol: p.symbol, name: p.name, group: p.group, address: 'planned:' + p.symbol, decimals: 0, off: true }));
  return (
    <div className="pair-grid reward-grid" role="radiogroup" aria-label={t('Paid in')}>
      {[...live, ...extra].map((x) => (
        <button key={x.address} type="button" role="radio" aria-checked={!x.off && value === x.address} aria-label={x.symbol} disabled={x.off}
          className={'pair-card' + (!x.off && value === x.address ? ' on' : '') + (x.off ? ' off' : '')} onClick={() => !x.off && onChange(x.address)}
          title={x.off ? t('Available on mainnet') : x.name ?? x.symbol}>
          <TokenLogo tok={x} size={30} />
          <span className="pair-text"><b>{x.symbol}</b><small>{x.off ? t('Mainnet') : t(x.group ?? 'Other')}</small></span>
        </button>
      ))}
    </div>
  );
}

/**
 * Trading pair choice for a new launch. "Crypto": TRX, SUN, JST, HTX (each enabled when this network's launchpad allows it)
 * plus $PANDEX (soon). "RWA" (tokenized gold and stocks) is shown locked as coming soon.
 */
export function PairPicker({ pairs, value, onChange }: { pairs: RewardTokenInfo[]; value: string; onChange: (address: string) => void }) {
  const cards = PLANNED_PAIRS.map((p) => {
    if (p.symbol === 'TRX') return { ...p, address: 'TRX', live: true };
    const on = pairs.find((x) => x.symbol.toUpperCase() === p.symbol);
    return { ...p, address: on?.address ?? '', live: !!on, logo: on?.logo };
  });
  // Pair tokens the backend lists that are not in the planned set still show (after the planned ones).
  for (const x of pairs) if (!cards.some((c) => c.address === x.address)) cards.push({ symbol: x.symbol, name: x.name ?? x.symbol, address: x.address, live: true, logo: x.logo });
  return (
    <div className="pair-picker">
      <div className="pair-tabs" role="tablist">
        <button type="button" role="tab" aria-selected className="pair-tab on">{t('Crypto')}</button>
        <button type="button" role="tab" aria-selected={false} aria-disabled className="pair-tab locked" title={t('Tokenized gold and stocks: coming soon')}>
          {t('RWA')} <span className="soon">{t('SOON')}</span>
        </button>
      </div>
      <div className="pair-grid" role="radiogroup" aria-label={t('Trading pair')}>
        {cards.map((p) => (
          <button key={p.symbol} type="button" role="radio" aria-checked={value === p.address && p.live} aria-label={`Pair with ${p.symbol}`} disabled={!p.live}
            className={'pair-card' + (value === p.address && p.live ? ' on' : '') + (p.live ? '' : ' off')} onClick={() => p.live && onChange(p.address)}
            title={p.live ? p.name : t('Available on mainnet')}>
            <TokenLogo tok={p} size={36} />
            <span className="pair-text"><b>{p.symbol}</b><small>{p.live ? (p.symbol === 'TRX' ? t('Default') : p.name) : t('Mainnet')}</small></span>
          </button>
        ))}
        <div className="pair-card off soon-card" aria-disabled title={t('Pair with $PANDEX: coming soon')}>
          <img src={`${import.meta.env.BASE_URL}panda-head-128.png`} alt="" width={36} height={36} style={{ borderRadius: '50%' }} />
          <span className="pair-text"><b>PANDEX</b><small>{t('Coming soon')}</small></span>
        </div>
      </div>
      <div className="rwa-teaser" aria-hidden>
        <small>{t('RWA · coming soon')}</small>
        <div className="rwa-row">
          {RWA_SOON.map((r) => <span key={r.symbol} className="rwa-chip"><TokenLogo tok={{ symbol: r.symbol }} size={18} />{r.symbol}</span>)}
        </div>
      </div>
    </div>
  );
}
