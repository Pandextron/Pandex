import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, type Token } from '../lib/api';
import { config } from '../config';
import { useLiveFeed, useQuery } from '../lib/hooks';
import { ago, pct, short, tinyPrice, tokens, trx, usd } from '../lib/format';
import { FeePanel } from '../components/FeePanel';
import { PriceChart, type ChartMode, type ChartUnit } from '../components/Chart';
import { TradePanel } from '../components/TradePanel';
import { Copy, Empty, Panel, Progress, TokenImage } from '../components/ui';
import { useLaunchpad } from '../wallet/launchpad';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { useWallet } from '@tronweb3/tronwallet-adapter-react-hooks';

const INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'];
const STEP_MS: Record<string, number> = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '1h': 3600e3, '4h': 14400e3, '1d': 86400e3 };

export function TokenPage() {
  const { address = '' } = useParams();
  const [interval, setIv] = useState('1m');
  const [mode, setMode] = useState<ChartMode>('price');
  const [unit, setUnit] = useState<ChartUnit>('TRX');
  const [tab, setTab] = useState<'trades' | 'holders'>('trades');
  const tok = useQuery((s) => api.token(address, s), [address], 20_000);
  const trades = useQuery((s) => api.trades(address, s), [address], 20_000);
  const candles = useQuery((s) => api.candles(address, interval, s), [address, interval], 15_000);
  const holders = useQuery((s) => api.holders(address, s), [address], 30_000);
  const reloadAll = () => { tok.reload(); trades.reload(); candles.reload(); holders.reload(); };
  useLiveFeed((e) => { if (e.token === address) reloadAll(); });

  if (tok.error && !tok.data) return <Pending address={address} error={tok.error} onRetry={tok.reload} />;
  const t = tok.data && 'address' in tok.data ? tok.data : null;
  if (!t) return <div className="shell"><div className="facet" style={{ height: 300, marginTop: 20, opacity: 0.4 }} /></div>;
  const links = t.metadata?.links;
  const raised = Number(t.realTrx ?? 0) / 1e6;

  return (
    <div className="shell">
      <div className="token-layout">
        <div style={{ display: 'grid', gap: 16, minWidth: 0 }}>
          <section className="facet token-head">
            <TokenImage src={t.image} alt={t.name} size="lg" />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <h1>{t.name}</h1>
                <span className="mono" style={{ color: 'var(--red-hot)', fontSize: 16 }}>${t.symbol}</span>
                {t.migrated && <span className="chip chip-red">GRADUATED · LP LOCKED</span>}
                {t.admin && !t.admin.feeAdmin && <span className="chip" title="Where fees go can never change">🔒 FEES LOCKED</span>}
                {t.admin?.feeAdmin && <span className="chip" title="The fee manager can change wallets, but the burn + holder share can never be lowered">🛡 COMMUNITY SHARE CAN'T DROP</span>}
                {t.admin?.pendingFeeConfig && (
                  <span className="chip chip-red" title="The fee manager scheduled a new fee split; see Creator fees">
                    ⚠ FEE SPLIT CHANGES {t.admin.pendingFeeConfig.effectiveAt > Date.now() ? `IN ${Math.max(1, Math.ceil((t.admin.pendingFeeConfig.effectiveAt - Date.now()) / 3_600_000))}H` : 'SOON'}
                  </span>
                )}
              </div>
              <div className="row" style={{ flexWrap: 'wrap', marginTop: 8 }}>
                <Copy text={t.address} label={short(t.address, 6)} />
                <Link className="chip" to={`/u/${t.creator}`}>creator {short(t.creator)}</Link>
                {links?.website && <a className="chip" href={links.website} target="_blank" rel="noreferrer noopener">web ↗</a>}
                {links?.twitter && <a className="chip" href={links.twitter} target="_blank" rel="noreferrer noopener">X ↗</a>}
                {links?.telegram && <a className="chip" href={links.telegram} target="_blank" rel="noreferrer noopener">TG ↗</a>}
              </div>
              {t.metadata?.description && <p className="muted" style={{ margin: '10px 0 0' }}>{t.metadata.description}</p>}
            </div>
          </section>

          <div className="stat-row">
            <div className="stat"><small>Market cap</small><b>{usd(t.mcapUsd)}</b></div>
            <div className="stat"><small>Price (TRX)</small><b>{tinyPrice(t.priceTrx)}</b></div>
            <div className="stat"><small>Volume</small><b>{t.volumeTrx.toLocaleString('en-US', { maximumFractionDigits: 0 })} TRX</b></div>
            <div className="stat"><small>Trades</small><b>{t.trades}</b></div>
          </div>

          <Panel title="Chart" right={
            <div className="row chart-tools">
              <div className="tabs">
                {(['price', 'mcap'] as const).map((m) => <button key={m} className={'tab' + (mode === m ? ' on' : '')} onClick={() => setMode(m)}>{m === 'price' ? 'Price' : 'MCap'}</button>)}
              </div>
              <div className="tabs">
                {(['TRX', 'USD'] as const).map((u) => <button key={u} className={'tab' + (unit === u ? ' on' : '')} onClick={() => setUnit(u)}>{u}</button>)}
              </div>
              <div className="tabs">
                {INTERVALS.map((i) => <button key={i} className={'tab' + (interval === i ? ' on' : '')} onClick={() => setIv(i)}>{i}</button>)}
              </div>
            </div>
          }>
            {candles.data && candles.data.items.length > 0
              ? <ErrorBoundary fallback={<Empty title="Chart unavailable" />}><PriceChart candles={candles.data.items} stepMs={STEP_MS[interval]} mode={mode} unit={unit} trxUsd={t.priceTrx > 0 ? t.priceUsd / t.priceTrx : 0} /></ErrorBoundary>
              : <Empty title="No trades yet">The first buy draws the first candle.</Empty>}
          </Panel>

          <Panel>
            <div className="tabs" style={{ marginBottom: 12 }}>
              <button className={'tab' + (tab === 'trades' ? ' on' : '')} onClick={() => setTab('trades')}>Trades</button>
              <button className={'tab' + (tab === 'holders' ? ' on' : '')} onClick={() => setTab('holders')}>Holders</button>
            </div>
            {tab === 'trades' ? (
              <table className="list">
                <thead><tr><th>Account</th><th>Type</th><th>TRX</th><th>${t.symbol}</th><th>Age</th></tr></thead>
                <tbody>
                  {(trades.data?.items ?? []).map((x) => (
                    <tr key={x.txId + x.ts} style={x.pending ? { opacity: 0.55 } : undefined} title={x.pending ? 'Confirming (final in ~1 min)' : undefined}>
                      <td>{x.trader === config.launchpad ? <span className="dim">Pandex · creator fees</span> : <Link to={`/u/${x.trader}`}>{short(x.trader)}</Link>}</td>
                      <td className={x.isBuy ? 'up' : 'down'}>{x.trader === config.launchpad ? 'BUYBACK 🔥' : x.isBuy ? 'BUY' : 'SELL'}</td>
                      <td>{trx(x.trx)}</td>
                      <td>{tokens(x.tokens)}</td>
                      <td className="dim">{ago(x.ts)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <table className="list">
                <thead><tr><th>#</th><th>Holder</th><th>Amount</th><th>Share</th></tr></thead>
                <tbody>
                  {(holders.data?.items ?? []).map((h, i) => (
                    <tr key={h.holder}>
                      <td className="dim">{i + 1}</td>
                      <td>{h.isCurve ? <span className="chip chip-red">BONDING CURVE</span> : /dead$/i.test(h.holder) || h.holder === 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb' ? <span className="chip">BURNED</span> : <Link to={`/u/${h.holder}`}>{short(h.holder)}</Link>}</td>
                      <td>{tokens(h.amount)}</td>
                      <td>{(Number(BigInt(h.amount) / 10n ** 15n) / 1e9 * 100).toFixed(2)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Panel>
        </div>

        <div style={{ display: 'grid', gap: 16, alignContent: 'start' }}>
          <TradePanel token={t} onTraded={reloadAll} />
          <Panel title="Bonding curve">
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <span className="mono up" style={{ fontSize: 18 }}>{pct(t.migrated ? 1 : t.progress)}</span>
              <span className="muted mono" style={{ fontSize: 12 }}>{raised.toLocaleString('en-US', { maximumFractionDigits: 0 })} TRX in curve</span>
            </div>
            <Progress value={t.migrated ? 1 : t.progress} done={t.migrated} />
            <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>
              {t.migrated ? 'Graduated to SunSwap V3. Liquidity locked forever.' : 'When 800M tokens are sold, liquidity moves to a SunSwap V3 pool and is locked forever.'}
            </p>
          </Panel>
          {t.rewards && <RewardsPanel token={t} onClaimed={reloadAll} />}
          <FeePanel token={t} onChanged={reloadAll} />
        </div>
      </div>
    </div>
  );
}

function RewardsPanel({ token: t, onClaimed }: { token: Token; onClaimed: () => void }) {
  const { address, connected } = useWallet();
  const lp = useLaunchpad();
  const [claimable, setClaimable] = useState<bigint | null>(null);
  const [cost, setCost] = useState<bigint | null>(null); // network fee to claim, sun
  const [auto, setAuto] = useState<{ minPayout: bigint; fee: bigint } | null>(null);
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const r = t.rewards!;
  const sym = r.rewardToken?.symbol ?? 'TRX';
  const dec = r.rewardToken?.decimals ?? 6;
  const minTokens = Number(BigInt(r.minHolderBalance || '0') / 10n ** 18n);

  const refresh = async () => {
    if (!address) return setClaimable(null);
    try {
      const c = await lp.claimable(t.address, address);
      setClaimable(c);
      setCost(c > 0n ? await lp.estimateFee(t.address, 'claim()', [], address).catch(() => null) : null);
    } catch { setClaimable(null); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { refresh(); }, [address, t.address, t.trades]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { lp.payoutTerms(r.rewardToken?.address ?? 'TRX').then(setAuto).catch(() => setAuto(null)); }, [r.rewardToken?.address]);

  // Fee vs reward, both in TRX terms (token rewards valued at the payout terms' implied rate are not known, so only TRX compares).
  const isTrx = sym === 'TRX';
  const notWorth = isTrx && claimable !== null && cost !== null && claimable > 0n && cost >= claimable;

  const fmt = (v: bigint) => (Number(v) / 10 ** dec).toLocaleString('en-US', { maximumFractionDigits: 6 });
  return (
    <Panel title="Holder rewards" right={<span className="chip chip-red">{r.holderBps / 100}% of creator fees</span>}>
      <div className="row mono" style={{ justifyContent: 'space-between', fontSize: 12 }}><span className="muted">Paid in</span><span>{sym}</span></div>
      <div className="row mono" style={{ justifyContent: 'space-between', fontSize: 12 }}><span className="muted">Min. holding</span><span>{minTokens.toLocaleString('en-US')} ${t.symbol}</span></div>
      <div className="row mono" style={{ justifyContent: 'space-between', fontSize: 12 }}><span className="muted">Funded so far</span><span>{r.fundedTrx.toLocaleString('en-US', { maximumFractionDigits: 2 })} TRX</span></div>
      <div className="row" style={{ justifyContent: 'space-between', margin: '12px 0 8px' }}>
        <span className="muted" style={{ fontSize: 12 }}>Your rewards</span>
        <span className="mono up" style={{ fontSize: 18 }}>{claimable === null ? '—' : `${fmt(claimable)} ${sym}`}</span>
      </div>
      {claimable !== null && claimable > 0n && cost !== null && (
        <div className="row mono" style={{ justifyContent: 'space-between', fontSize: 12, marginBottom: 8 }}>
          <span className="muted">Network fee to claim</span><span>{cost === 0n ? 'free (your energy)' : `≈ ${(Number(cost) / 1e6).toFixed(2)} TRX`}</span>
        </div>
      )}
      {notWorth && !force && (
        <p className="err" style={{ marginTop: 0 }}>
          Claiming now costs more than you'd get.{auto ? ` It's sent to you automatically once it reaches ${fmt(auto.minPayout)} ${sym}.` : ' Wait until it grows.'}{' '}
          <button className="btn btn-sm" style={{ marginLeft: 4 }} onClick={() => setForce(true)}>Claim anyway</button>
        </p>
      )}
      <button className="btn btn-red btn-block" disabled={!connected || busy || !claimable || (notWorth && !force)} onClick={async () => {
        setBusy(true); setMsg('');
        try { const id = await lp.claimRewards(t.address); await lp.waitTx(id); setMsg('Claimed ✓'); refresh(); onClaimed(); }
        catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
        finally { setBusy(false); }
      }}>{busy ? 'Confirm in wallet…' : `Claim ${sym}`}</button>
      {msg && <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>{msg}</p>}
      <p className="dim" style={{ fontSize: 11, marginBottom: 0 }}>
        {auto ? `Rewards of ${fmt(auto.minPayout)} ${sym} or more are sent automatically (minus a ${fmt(auto.fee)} ${sym} network fee). ` : ''}
        Rewards are discretionary, not guaranteed, and give no claim on anything.
      </p>
    </Panel>
  );
}

/** A just-launched token appears once TRON finalises its block (~1 min). Retry quickly until then. */
function Pending({ address, error, onRetry }: { address: string; error: string; onRetry: () => void }) {
  const [tries, setTries] = useState(0);
  useEffect(() => {
    const id = setInterval(() => { setTries((n) => n + 1); onRetry(); }, 3000);
    return () => clearInterval(id);
  }, [onRetry]);
  const notFound = /not found/i.test(error);
  return (
    <div className="shell">
      <Empty title={notFound ? 'Confirming on TRON…' : "Can't load this token"}>
        {notFound ? (
          <>New tokens appear once their block is final, usually within about a minute.<br />
            <span className="dim mono" style={{ fontSize: 11 }}>{address} · checking ({tries})</span></>
        ) : error}
      </Empty>
    </div>
  );
}
