import { useState } from 'react';
import { Link } from 'react-router-dom';
import { config } from '../config';
import { useQuery } from '../lib/hooks';
import { usd } from '../lib/format';
import { t } from '../lib/i18n';
import { Bars } from '../components/Bars';
import { Empty, Panel } from '../components/ui';

interface Day { day: number; launches: number; trades: number; volumeTrx: number; buybackTrx: number; traders: number; protocolFeesTrx: number; creatorFeesTrx: number; graduations: number }
interface StatsResp {
  generatedAt: number; rangeDays: number; trxUsd: number;
  totals: {
    tokens: number; graduated: number; graduationRate: number; avgHoursToGraduate: number | null; creators: number;
    trades: number; volumeTrx: number; buybackTrx: number; traders: number; traders24h: number; traders7d: number; traders30d: number;
    revenue: { tradeFeesTrx: number; launchFeesTrx: number; graduationFeesTrx: number; totalTrx: number };
    creatorFeesAccruedTrx: number; creatorFeesPaidTrx: number; holderRewardsFundedTrx: number; trxInCurves: number; lockedFeeTokens: number;
  };
  series: Day[];
  topTokens: { address: string; name: string; symbol: string; migrated: number; mcapTrx: number; volumeTrx: number; trades: number }[];
}

const RANGES = [{ d: 7, l: '7D' }, { d: 30, l: '30D' }, { d: 90, l: '90D' }, { d: 0, l: 'All' }];
const num = (v: number, digits = 0) => v.toLocaleString('en-US', { maximumFractionDigits: digits });

async function getStats(days: number, signal: AbortSignal): Promise<StatsResp> {
  const r = await fetch(`${config.apiUrl}/stats?days=${days}`, { signal });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/** Public platform statistics (also the investor view: CSV / JSON downloads). */
export function Stats() {
  const [days, setDays] = useState(30);
  const [table, setTable] = useState(false);
  const q = useQuery((s) => getStats(days, s), [days], 60_000);
  const s = q.data;
  const px = s?.trxUsd ?? 0;
  const trxUsd = (v: number) => `${num(v)} TRX · ${usd(v * px)}`;

  return (
    <div className="shell stats">
      <div className="row" style={{ margin: '24px 0 16px', flexWrap: 'wrap', gap: 12 }}>
        <h1 style={{ font: '700 30px var(--font-display)', margin: 0, letterSpacing: '0.04em', textTransform: 'uppercase' }}>{t('Pandex')} <span className="brand">{t('stats')}</span></h1>
        <div className="spacer" />
        <div className="tabs" role="group" aria-label={t('Time range')}>
          {RANGES.map((r) => <button key={r.d} className={'tab' + (days === r.d ? ' on' : '')} onClick={() => setDays(r.d)}>{t(r.l)}</button>)}
        </div>
        <a className="btn btn-sm" href={`${config.apiUrl}/stats.csv?days=${days}`}>{t('Download CSV')}</a>
        <a className="btn btn-sm" href={`${config.apiUrl}/stats?days=${days}`} target="_blank" rel="noreferrer noopener">JSON</a>
      </div>

      {q.error && !s ? <Empty title={t("Can't reach the Pandex API")}>{q.error}</Empty> : !s ? <div className="facet" style={{ height: 300, opacity: 0.4 }} /> : (
        <>
          <div className="kpis">
            <Kpi label={t('Tokens launched')} value={num(s.totals.tokens)} sub={t('{n} creators', { n: num(s.totals.creators) })} />
            <Kpi label={t('Graduated')} value={num(s.totals.graduated)} sub={t('{p}% of launches', { p: (s.totals.graduationRate * 100).toFixed(1) })} />
            <Kpi label={t('Trading volume')} value={usd(s.totals.volumeTrx * px)} sub={`${num(s.totals.volumeTrx)} TRX · ${t('{n} trades', { n: num(s.totals.trades) })}`} />
            <Kpi label={t('Traders')} value={num(s.totals.traders)} sub={t('24h {a} · 7d {b} · 30d {c}', { a: s.totals.traders24h, b: s.totals.traders7d, c: s.totals.traders30d })} />
            <Kpi label={t('Pandex revenue')} value={usd(s.totals.revenue.totalTrx * px)} sub={`${num(s.totals.revenue.totalTrx, 1)} TRX`} />
            <Kpi label={t('TRX in bonding curves')} value={usd(s.totals.trxInCurves * px)} sub={`${num(s.totals.trxInCurves)} TRX`} />
          </div>

          <div className="stats-grid">
            <Panel title={t('Daily volume (TRX)')}><Bars data={s.series.map((d) => ({ x: d.day, y: d.volumeTrx }))} unit="TRX" /></Panel>
            <Panel title={t('Daily launches')}><Bars data={s.series.map((d) => ({ x: d.day, y: d.launches }))} /></Panel>
            <Panel title={t('Daily unique traders')}><Bars data={s.series.map((d) => ({ x: d.day, y: d.traders }))} /></Panel>
            <Panel title={t('Daily Pandex revenue (TRX)')}><Bars data={s.series.map((d) => ({ x: d.day, y: d.protocolFeesTrx }))} unit="TRX" /></Panel>
          </div>

          <div className="stats-grid">
            <Panel title={t('Revenue by source (all time)')}>
              <dl className="kv">
                <dt>{t('Trade fees (0.5% of every trade)')}</dt><dd>{trxUsd(s.totals.revenue.tradeFeesTrx)}</dd>
                <dt>{t('Launch fees')}</dt><dd>{trxUsd(s.totals.revenue.launchFeesTrx)}</dd>
                <dt>{t('Graduation fees')}</dt><dd>{trxUsd(s.totals.revenue.graduationFeesTrx)}</dd>
                <dt><b>{t('Total')}</b></dt><dd><b>{trxUsd(s.totals.revenue.totalTrx)}</b></dd>
              </dl>
              <p className="dim" style={{ fontSize: 12, margin: 0 }}>{t('SunSwap pool fees after graduation are not included yet.')}</p>
            </Panel>
            <Panel title={t('For creators and holders (all time)')}>
              <dl className="kv">
                <dt>{t('Creator fees earned')}</dt><dd>{trxUsd(s.totals.creatorFeesAccruedTrx)}</dd>
                <dt>{t('Paid to creator wallets')}</dt><dd>{trxUsd(s.totals.creatorFeesPaidTrx)}</dd>
                <dt>{t('Holder rewards funded')}</dt><dd>{trxUsd(s.totals.holderRewardsFundedTrx)}</dd>
                <dt>{t('Spent on buyback & burn')}</dt><dd>{trxUsd(s.totals.buybackTrx)}</dd>
                <dt>{t('Tokens with locked fees')}</dt><dd>{num(s.totals.lockedFeeTokens)}</dd>
                {s.totals.avgHoursToGraduate !== null && <><dt>{t('Average time to graduate')}</dt><dd>{num(s.totals.avgHoursToGraduate, 1)} h</dd></>}
              </dl>
            </Panel>
          </div>

          <Panel title={t('Top tokens by volume')} right={<span className="chip">{RANGES.find((r) => r.d === days)?.l}</span>}>
            {s.topTokens.length === 0 ? <p className="muted">{t('No trades in this period.')}</p> : (
              <table className="list">
                <thead><tr><th>#</th><th>{t('Token')}</th><th>{t('Volume')}</th><th>{t('Trades')}</th><th>{t('Market cap')}</th></tr></thead>
                <tbody>
                  {s.topTokens.map((x, i) => (
                    <tr key={x.address}>
                      <td className="dim">{i + 1}</td>
                      <td><Link to={`/t/${x.address}`}>{x.name} <span className="brand">${x.symbol}</span></Link>{x.migrated ? <span className="chip chip-red" style={{ marginLeft: 6 }}>{t('GRADUATED')}</span> : null}</td>
                      <td>{num(x.volumeTrx)} TRX</td>
                      <td>{num(x.trades)}</td>
                      <td>{usd(x.mcapTrx * px)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>

          <Panel title={t('Daily numbers')} right={<button className="btn btn-sm" onClick={() => setTable((v) => !v)}>{table ? t('Hide table') : t('Show table')}</button>}>
            {table ? (
              <div style={{ overflowX: 'auto' }}>
                <table className="list">
                  <thead><tr><th>{t('Date')}</th><th>{t('Launches')}</th><th>{t('Trades')}</th><th>{t('Volume')} (TRX)</th><th>{t('Traders')}</th><th>{t('Revenue')} (TRX)</th><th>{t('Graduated')}</th></tr></thead>
                  <tbody>
                    {[...s.series].reverse().map((d) => (
                      <tr key={d.day}>
                        <td>{new Date(d.day).toISOString().slice(0, 10)}</td><td>{d.launches}</td><td>{d.trades}</td><td>{num(d.volumeTrx)}</td><td>{d.traders}</td><td>{num(d.protocolFeesTrx, 1)}</td><td>{d.graduations}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <p className="muted" style={{ margin: 0 }}>{t('Every number above, per day. Also available as CSV for spreadsheets.')}</p>}
          </Panel>
          <p className="dim" style={{ fontSize: 12 }}>{t('Volume counts user buys and sells; Pandex buyback-and-burn trades are excluded. Data comes from final TRON blocks and refreshes every minute.')}</p>
        </>
      )}
    </div>
  );
}

function Kpi({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="facet kpi">
      <small>{label}</small>
      <b>{value}</b>
      {sub && <span>{sub}</span>}
    </div>
  );
}
