import { useParams } from 'react-router-dom';
import { api } from '../lib/api';
import { useQuery } from '../lib/hooks';
import { TokenCard } from '../components/TokenCard';
import { Copy, Empty } from '../components/ui';
import { short, tronscan } from '../lib/format';
import { t } from '../lib/i18n';

export function Profile() {
  const { address = '' } = useParams();
  const created = useQuery((s) => api.tokens({ creator: address, sort: 'new', limit: 100 }, s), [address]);
  return (
    <div className="shell">
      <div className="row" style={{ margin: '28px 0 18px', flexWrap: 'wrap' }}>
        <h1 style={{ font: '700 28px var(--font-display)', margin: 0 }}>{short(address, 6)}</h1>
        <Copy text={address} label={t('copy')} />
        <a className="chip" href={tronscan(`address/${address}`)} target="_blank" rel="noreferrer noopener">Tronscan ↗</a>
      </div>
      <h2 className="panel-title">{t('Created tokens')}</h2>
      {created.data && created.data.items.length === 0 ? (
        <Empty title={t('No tokens created yet')} />
      ) : (
        <div className="grid-cards">{(created.data?.items ?? []).map((t) => <TokenCard key={t.address} t={t} />)}</div>
      )}
    </div>
  );
}
