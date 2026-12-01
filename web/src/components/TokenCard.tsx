import { Link } from 'react-router-dom';
import type { Token } from '../lib/api';
import { ago, short, usd, pct } from '../lib/format';
import { Progress, TokenImage } from './ui';

export function TokenCard({ t }: { t: Token }) {
  return (
    <Link to={`/t/${t.address}`} className="facet card">
      <div className="card-top">
        <TokenImage src={t.image} alt={t.name} />
        <div style={{ minWidth: 0 }}>
          <h3 title={t.name}>{t.name}</h3>
          <div className="ticker">${t.symbol}</div>
          <div className="desc">{t.metadata?.description || <span className="dim">No description</span>}</div>
        </div>
      </div>
      <div className="card-stats">
        <div>
          <div className="dim" style={{ fontSize: 10, fontFamily: 'var(--font-display)', letterSpacing: '0.14em' }}>MARKET CAP</div>
          <div className="mcap">{usd(t.mcapUsd)}</div>
        </div>
        {t.migrated ? (
          <span className="chip chip-red">GRADUATED</span>
        ) : (
          <span className="mono" style={{ fontSize: 12, color: t.progress > 0.8 ? 'var(--red-hot)' : 'var(--muted)' }}>{pct(t.progress)}</span>
        )}
      </div>
      <Progress value={t.migrated ? 1 : t.progress} done={t.migrated} />
      <div className="card-meta">
        <span>by {short(t.creator)}{t.admin && !t.admin.feeAdmin ? <span className="lock-tag" title="Fee split renounced: it can never change"> · 🔒 fees locked</span> : null}</span>
        <span>{t.trades} trades · {ago(t.createdAt)}</span>
      </div>
    </Link>
  );
}
