import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useWallet } from '@tronweb3/tronwallet-adapter-react-hooks';
import { config } from '../config';
import { useQuery } from '../lib/hooks';
import { t } from '../lib/i18n';
import { useLaunchpad } from '../wallet/launchpad';
import { Panel } from './ui';

interface Ops {
  waiting: { address: string; name: string; symbol: string; completedAt: number | null }[];
  soon: { address: string; name: string; symbol: string; progress: number }[];
  recent: { address: string; name: string; symbol: string; migratedAt: number | null }[];
  checks: { name: string; level: string; detail: string }[];
}

async function getOps(key: string, signal: AbortSignal): Promise<Ops> {
  const r = await fetch(`${config.apiUrl}/stats/ops`, { signal, headers: { 'x-stats-key': key } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

const ago = (ms: number | null) => {
  if (!ms) return '';
  const m = Math.floor((Date.now() - ms) / 60_000);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

/** Team operations: graduation queue with a manual Graduate button (cost shown first), bot and system health. */
export function Operations({ statsKey }: { statsKey: string }) {
  const q = useQuery((s) => getOps(statsKey, s), [statsKey], 20_000);
  const o = q.data;
  return (
    <Panel title={t('Operations')} right={<span className="chip">{t('team only')}</span>}>
      {!o ? <p className="muted" style={{ margin: 0 }}>{q.error ? t("Can't load operations") : '…'}</p> : (
        <div className="ops">
          <div>
            <h3 className="ops-h">{t('Waiting to graduate')} <span className={o.waiting.length ? 'err' : 'dim'}>({o.waiting.length})</span></h3>
            {o.waiting.length === 0 ? <p className="dim ops-empty">{t('None. The bot graduates full coins automatically.')}</p>
              : o.waiting.map((w) => <GraduateRow key={w.address} tok={w} onDone={q.reload} />)}
            <h3 className="ops-h">{t('About to graduate (80%+)')}</h3>
            {o.soon.length === 0 ? <p className="dim ops-empty">{t('None')}</p> : (
              <ul className="ops-list">{o.soon.map((s) => <li key={s.address}><Link to={`/t/${s.address}`}>{s.name} <span className="brand">${s.symbol}</span></Link><span className="mono">{(s.progress * 100).toFixed(1)}%</span></li>)}</ul>
            )}
            <h3 className="ops-h">{t('Recently graduated')}</h3>
            {o.recent.length === 0 ? <p className="dim ops-empty">{t('None yet')}</p> : (
              <ul className="ops-list">{o.recent.map((s) => <li key={s.address}><Link to={`/t/${s.address}`}>{s.name} <span className="brand">${s.symbol}</span></Link><span className="dim">{ago(s.migratedAt)}</span></li>)}</ul>
            )}
          </div>
          <div>
            <h3 className="ops-h">{t('Health')}</h3>
            {o.checks.length === 0 ? <p className="dim ops-empty">{t('Monitoring is off on this server.')}</p> : (
              <ul className="ops-list">{o.checks.map((c) => (
                <li key={c.name}><span><span className={'dot ' + c.level} /> {c.name}</span><span className="ops-detail">{c.detail}</span></li>
              ))}</ul>
            )}
          </div>
        </div>
      )}
    </Panel>
  );
}

function GraduateRow({ tok, onDone }: { tok: Ops['waiting'][number]; onDone: () => void }) {
  const lp = useLaunchpad();
  const { address, connected } = useWallet();
  const [cost, setCost] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (!address) return;
    lp.estimateFee(config.launchpad, 'graduate(address)', [{ type: 'address', value: tok.address }], address, 0, 8_000_000)
      .then((v) => setCost(Number(v) / 1e6)).catch(() => setCost(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, tok.address]);
  const go = async () => {
    setBusy(true); setMsg(null);
    try {
      const id = await lp.graduate(tok.address);
      setMsg({ ok: true, text: t('Sent, confirming…') });
      await lp.waitTx(id);
      setMsg({ ok: true, text: t('Graduated ✓') });
      onDone();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally { setBusy(false); }
  };
  return (
    <div className="ops-grad">
      <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
        <Link to={`/t/${tok.address}`}>{tok.name} <span className="brand">${tok.symbol}</span></Link>
        <span className="dim" style={{ fontSize: 12 }}>{t('waiting {m}', { m: ago(tok.completedAt) })}</span>
        <div className="spacer" />
        {cost !== null && <span className="net-fee high" style={{ margin: 0 }}>≈ {cost.toFixed(0)} TRX</span>}
        <button className="btn btn-sm btn-red" disabled={!connected || busy} onClick={go}>{connected ? t('Graduate now') : t('Connect wallet')}</button>
      </div>
      {msg && <p className={msg.ok ? 'ok' : 'err'} style={{ fontSize: 12, margin: '4px 0 0' }}>{msg.text}</p>}
    </div>
  );
}
