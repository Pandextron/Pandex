import { Link } from 'react-router-dom';
import type { Token } from '../lib/api';
import { ago, short, usd, pct } from '../lib/format';
import { Progress, TokenImage } from './ui';
import { TokenLogo } from './TokenPicker';
import { t } from '../lib/i18n';

export function TokenCard({ t: tk }: { t: Token }) {
  return (
    <Link to={`/t/${tk.address}`} className="facet card">
      <div className="card-top">
        <TokenImage src={tk.image} alt={tk.name} />
        <div style={{ minWidth: 0 }}>
          <h3 title={tk.name}>{tk.name}</h3>
          <div className="ticker">${tk.symbol}{tk.quote && <span className="pair-mini" title={t('Paired with {s}', { s: tk.quote.symbol })}> <TokenLogo tok={tk.quote} size={12} /> {tk.quote.symbol}</span>}</div>
          <div className="desc">{tk.metadata?.description || <span className="dim">{t('No description')}</span>}</div>
        </div>
      </div>
      <div className="card-stats">
        <div>
          <div className="dim" style={{ fontSize: 10, fontFamily: 'var(--font-display)', letterSpacing: '0.14em' }}>{t('MARKET CAP')}</div>
          <div className="mcap">{usd(tk.mcapUsd)}</div>
        </div>
        {tk.migrated ? (
          <span className="chip chip-red">{t('GRADUATED')}</span>
        ) : tk.complete || tk.progress >= 0.9999 ? (
          <span className="chip chip-red chip-pulse">{t('GRADUATING…')}</span>
        ) : (
          <span className="mono" style={{ fontSize: 12, color: tk.progress > 0.8 ? 'var(--red-hot)' : 'var(--muted)' }}>{pct(tk.progress)}</span>
        )}
      </div>
      <Progress value={tk.migrated ? 1 : tk.progress} done={tk.migrated} />
      <div className="card-meta">
        <span>{t('by')} {short(tk.creator)}{tk.admin && !tk.admin.feeAdmin ? <span className="lock-tag" title={t('Fee split renounced: it can never change')}> · 🔒 {t('fees locked')}</span> : null}</span>
        <span>{t('{n} trades', { n: tk.trades })} · {ago(tk.createdAt)}</span>
      </div>
    </Link>
  );
}
