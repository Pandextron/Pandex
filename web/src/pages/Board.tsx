import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type Token } from '../lib/api';
import { useLiveFeed, useQuery } from '../lib/hooks';
import { usd, pct, short } from '../lib/format';
import { TokenCard } from '../components/TokenCard';
import { Empty, Progress, TokenImage } from '../components/ui';
import { t } from '../lib/i18n';

const BASE = import.meta.env.BASE_URL;
const SORTS = [
  { k: 'active', label: 'Trending' },
  { k: 'new', label: 'New' },
  { k: 'mcap', label: 'Market cap' },
  { k: 'volume', label: 'Volume' }, // labels pass through t()
] as const;

export function Board() {
  const [params] = useSearchParams();
  const q = params.get('q') ?? '';
  const [sort, setSort] = useState<string>('active');
  const [status, setStatus] = useState<'curve' | 'graduated'>('curve');
  const list = useQuery((s) => api.tokens({ sort, q, status, limit: 60 }, s), [sort, q, status], 15_000);
  const koth = useQuery((s) => api.tokens({ sort: 'mcap', status: 'curve', limit: 10 }, s), [], 15_000);
  useLiveFeed(() => list.reload());
  const health = useQuery((s) => api.health(s), [], 5_000);
  const behind = health.data?.behindBlocks ?? 0;

  const king: Token | undefined = useMemo(() => koth.data?.items.filter((t) => !t.complete).sort((a, b) => b.progress - a.progress)[0], [koth.data]);

  return (
    <div className="shell">
      <section className="hero">
        <div className="facet hero-copy">
          <h1>{t('Launch on TRON.')}<br /><span>{t('Red means up.')}</span></h1>
          <p>{t('Fair-launch memecoins on a bonding curve. When the curve fills, liquidity moves to SunSwap V3 and is locked forever. No presale, no team allocation, no rug-pull switch.')}</p>
          <div className="row">
            <Link to="/create" className="btn btn-red">{t('Launch a token')}</Link>
            <a href="#board" className="btn btn-ghost">{t('Explore')}</a>
          </div>
          <img className="mark" src={`${BASE}panda-512.png`} alt="" />
        </div>
        <div className="facet koth">
          <div className="label">♛ {t('King of the hill')}</div>
          {king ? (
            <Link to={`/t/${king.address}`} style={{ display: 'block', marginTop: 12 }}>
              <div className="row" style={{ gap: 14 }}>
                <TokenImage src={king.image} alt={king.name} size="lg" />
                <div style={{ minWidth: 0 }}>
                  <div style={{ font: '700 22px var(--font-display)' }}>{king.name}</div>
                  <div className="mono" style={{ color: 'var(--red-hot)' }}>${king.symbol}</div>
                  <div className="dim mono" style={{ fontSize: 11 }}>{t('by')} {short(king.creator)}</div>
                </div>
              </div>
              <div className="row" style={{ justifyContent: 'space-between', margin: '16px 0 8px' }}>
                <span className="mcap">{usd(king.mcapUsd)}</span>
                <span className="mono brand">{t('{p} to graduation', { p: pct(king.progress) })}</span>
              </div>
              <Progress value={king.progress} />
            </Link>
          ) : (
            <p className="muted">{t('No one on the hill yet. Be first.')}</p>
          )}
        </div>
      </section>

      {behind > 100 && (
        <div className="facet panel row" role="status" style={{ marginBottom: 14, borderColor: 'var(--red-deep)' }}>
          <span className="brand">●</span>
          <span style={{ fontSize: 13 }}>{t('Syncing with TRON… {n} blocks to go (about {m} min). New launches and trades still show up right away.', { n: behind.toLocaleString('en-US'), m: Math.max(1, Math.ceil(behind / 4500)) })}</span>
        </div>
      )}
      <div className="section-head" id="board">
        <div className="tabs">
          {SORTS.map((s) => (
            <button key={s.k} className={'tab' + (sort === s.k ? ' on' : '')} onClick={() => setSort(s.k)}>{t(s.label)}</button>
          ))}
        </div>
        <div className="tabs">
          <button className={'tab' + (status === 'curve' ? ' on' : '')} onClick={() => setStatus('curve')}>{t('On curve')}</button>
          <button className={'tab' + (status === 'graduated' ? ' on' : '')} onClick={() => setStatus('graduated')}>{t('Graduated')}</button>
        </div>
      </div>
      {q && <p className="muted">{t('Results for “{q}”', { q })} · <Link to="/" className="brand">{t('clear')}</Link></p>}

      {list.error && !list.data ? (
        <Empty title={t("Can't reach the Pandex API")}>{list.error}</Empty>
      ) : list.data && list.data.items.length === 0 ? (
        <Empty title={status === 'graduated' ? t('No graduated tokens yet') : t('No tokens yet')}>
          <Link to="/create" className="brand">{t('Launch the first one →')}</Link>
        </Empty>
      ) : (
        <div className="grid-cards">
          {(list.data?.items ?? []).map((t) => <TokenCard key={t.address} t={t} />)}
          {!list.data && Array.from({ length: 6 }).map((_, i) => <div key={i} className="facet card" style={{ height: 196, opacity: 0.4 }} />)}
        </div>
      )}
    </div>
  );
}
