import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, type Token } from '../lib/api';
import { config } from '../config';
import { useColorMode, useLiveFeed, useQuery } from '../lib/hooks';
import { ago, assetAmount, pct, short, tinyPrice, tokens, trx, usd } from '../lib/format';
import { FeePanel } from '../components/FeePanel';
import { TokenLogo } from '../components/TokenPicker';
import { PriceChart, type ChartMode, type ChartUnit } from '../components/Chart';
import { TradePanel } from '../components/TradePanel';
import { Copy, Empty, Panel, Progress, TokenImage } from '../components/ui';
import { useLaunchpad } from '../wallet/launchpad';
import { ErrorBoundary } from '../components/ErrorBoundary';
import { useWallet } from '@tronweb3/tronwallet-adapter-react-hooks';
import { t } from '../lib/i18n';

const INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'];
const STEP_MS: Record<string, number> = { '1m': 60e3, '5m': 300e3, '15m': 900e3, '1h': 3600e3, '4h': 14400e3, '1d': 86400e3 };

export function TokenPage() {
  const { address = '' } = useParams();
  const [interval, setIv] = useState('1m');
  const [mode, setMode] = useState<ChartMode>('price');
  const { mode: colorMode, toggle: toggleColors } = useColorMode();
  const [unit, setUnit] = useState<ChartUnit>('TRX');
  const [tab, setTab] = useState<'trades' | 'holders'>('trades');
  const tok = useQuery((s) => api.token(address, s), [address], 20_000);
  const trades = useQuery((s) => api.trades(address, s), [address], 20_000);
  const candles = useQuery((s) => api.candles(address, interval, s), [address, interval], 15_000);
  const holders = useQuery((s) => api.holders(address, s), [address], 30_000);
  const reloadAll = () => { tok.reload(); trades.reload(); candles.reload(); holders.reload(); };
  useLiveFeed((e) => { if (e.token === address) reloadAll(); });

  if (tok.error && !tok.data) return <Pending address={address} error={tok.error} onRetry={tok.reload} />;
  const tk = tok.data && 'address' in tok.data ? tok.data : null;
  if (!tk) return <div className="shell"><div className="facet" style={{ height: 300, marginTop: 20, opacity: 0.4 }} /></div>;
  const links = tk.metadata?.links;
  const pairTok = tk.quote ?? null;
  const raised = Number(tk.realTrx ?? 0) / 10 ** (pairTok?.decimals ?? 6);

  return (
    <div className="shell">
      <div className="token-layout">
        <div style={{ display: 'grid', gap: 16, minWidth: 0, alignContent: 'start' }}>
          <section className="facet token-head">
            <TokenImage src={tk.image} alt={tk.name} size="lg" />
            <div style={{ minWidth: 0, flex: 1 }}>
              <div className="row" style={{ flexWrap: 'wrap' }}>
                <h1>{tk.name}</h1>
                <span className="mono" style={{ color: 'var(--red-hot)', fontSize: 16 }}>${tk.symbol}</span>
                {pairTok && <span className="chip pair-chip" title={t('Price, fees and rewards in {s}', { s: pairTok.symbol })}><TokenLogo tok={pairTok} size={14} /> {t('Paired with {s}', { s: pairTok.symbol })}</span>}
                {tk.migrated && <span className="chip chip-red">{t('GRADUATED · LP LOCKED')}</span>}
                {(tk.complete || tk.progress >= 0.9999) && !tk.migrated && <span className="chip chip-red chip-pulse">{t('GRADUATING…')}</span>}
                {tk.admin && !tk.admin.feeAdmin && <span className="chip" title={t('Where fees go can never change')}>🔒 {t('FEES LOCKED')}</span>}
                {tk.admin?.feeAdmin && <span className="chip" title={t('The fee manager can change wallets, but the burn + holder share can never be lowered')}>🛡 {t("COMMUNITY SHARE CAN'T DROP")}</span>}
                {tk.admin?.pendingFeeConfig && (
                  <span className="chip chip-red" title={t('The fee manager scheduled a new fee split; see Creator fees')}>
                    ⚠ {tk.admin.pendingFeeConfig.effectiveAt > Date.now() ? t('FEE SPLIT CHANGES IN {h}H', { h: Math.max(1, Math.ceil((tk.admin.pendingFeeConfig.effectiveAt - Date.now()) / 3_600_000)) }) : t('FEE SPLIT CHANGES SOON')}
                  </span>
                )}
              </div>
              <div className="row" style={{ flexWrap: 'wrap', marginTop: 8 }}>
                <Copy text={tk.address} label={short(tk.address, 6)} />
                <Link className="chip" to={`/u/${tk.creator}`}>{t('creator')} {short(tk.creator)}</Link>
                {links?.website && <a className="chip" href={links.website} target="_blank" rel="noreferrer noopener">{t('web')} ↗</a>}
                {links?.twitter && <a className="chip" href={links.twitter} target="_blank" rel="noreferrer noopener">X ↗</a>}
                {links?.telegram && <a className="chip" href={links.telegram} target="_blank" rel="noreferrer noopener">TG ↗</a>}
                <ShareButtons token={tk} />
              </div>
              {tk.metadata?.description && <p className="muted" style={{ margin: '10px 0 0' }}>{tk.metadata.description}</p>}
            </div>
          </section>

          <div className="stat-row">
            <div className="stat"><small>{t('Market cap')}</small><b>{usd(tk.mcapUsd)}</b></div>
            <div className="stat"><small>{t('Price (TRX)')}</small><b>{tinyPrice(tk.priceTrx)}</b></div>
            <div className="stat"><small>{t('Volume')}</small><b>{tk.volumeTrx.toLocaleString('en-US', { maximumFractionDigits: 0 })} TRX</b></div>
            <div className="stat"><small>{t('Trades')}</small><b>{tk.trades}</b></div>
          </div>

          <Panel title={t('Chart')} right={
            <div className="row chart-tools">
              <div className="tabs">
                {(['price', 'mcap'] as const).map((m) => <button key={m} className={'tab' + (mode === m ? ' on' : '')} onClick={() => setMode(m)}>{m === 'price' ? t('Price') : t('MCap')}</button>)}
              </div>
              <div className="tabs">
                {(['TRX', 'USD'] as const).map((u) => <button key={u} className={'tab' + (unit === u ? ' on' : '')} onClick={() => setUnit(u)}>{u}</button>)}
              </div>
              <button className="tab chart-colors" onClick={toggleColors} title={t('Price color convention')}>
                <span className="up">▲</span><span className="down">▼</span> {colorMode === 'cn' ? t('Red = up') : t('Green = up')}
              </button>
              <div className="tabs">
                {INTERVALS.map((i) => <button key={i} className={'tab' + (interval === i ? ' on' : '')} onClick={() => setIv(i)}>{i}</button>)}
              </div>
            </div>
          }>
            {candles.data && candles.data.items.length > 0
              ? <ErrorBoundary fallback={<Empty title={t('Chart unavailable')} />}><PriceChart key={colorMode} candles={candles.data.items} stepMs={STEP_MS[interval]} mode={mode} unit={unit} trxUsd={tk.priceTrx > 0 ? tk.priceUsd / tk.priceTrx : 0} /></ErrorBoundary>
              : <Empty title={t('No trades yet')}>{t('The first buy draws the first candle.')}</Empty>}
          </Panel>

          <Panel>
            <div className="tabs" style={{ marginBottom: 12 }}>
              <button className={'tab' + (tab === 'trades' ? ' on' : '')} onClick={() => setTab('trades')}>{t('Trades')}</button>
              <button className={'tab' + (tab === 'holders' ? ' on' : '')} onClick={() => setTab('holders')}>{t('Holders')}</button>
            </div>
            {tab === 'trades' ? (
              <table className="list">
                <thead><tr><th>{t('Account')}</th><th>{t('Type')}</th><th>{pairTok ? pairTok.symbol : 'TRX'}</th><th>${tk.symbol}</th><th>{t('Age')}</th></tr></thead>
                <tbody>
                  {(trades.data?.items ?? []).map((x) => (
                    <tr key={x.txId + x.ts} style={x.pending ? { opacity: 0.55 } : undefined} title={x.pending ? t('Confirming (final in ~1 min)') : undefined}>
                      <td>{x.trader === config.launchpad ? <span className="dim">{t('Pandex · creator fees')}</span> : <Link to={`/u/${x.trader}`}>{short(x.trader)}</Link>}</td>
                      <td className={x.isBuy ? 'up' : 'down'}>{x.trader === config.launchpad ? t('BUYBACK') + ' 🔥' : x.isBuy ? t('BUY') : t('SELL')}</td>
                      <td>{pairTok && x.quoteAmount ? assetAmount(x.quoteAmount, pairTok.decimals) : trx(x.trx)}</td>
                      <td>{tokens(x.tokens)}</td>
                      <td className="dim">{ago(x.ts)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <table className="list">
                <thead><tr><th>#</th><th>{t('Holder')}</th><th>{t('Amount')}</th><th>{t('Share')}</th></tr></thead>
                <tbody>
                  {(holders.data?.items ?? []).map((h, i) => (
                    <tr key={h.holder}>
                      <td className="dim">{i + 1}</td>
                      <td>{h.isCurve ? <span className="chip chip-red">{t('BONDING CURVE')}</span> : /dead$/i.test(h.holder) || h.holder === 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb' ? <span className="chip">{t('BURNED')}</span> : <Link to={`/u/${h.holder}`}>{short(h.holder)}</Link>}</td>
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
          <TradePanel token={tk} onTraded={reloadAll} />
          <Panel title={t('Bonding curve')}>
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
              <span className="mono brand" style={{ fontSize: 18 }}>{pct(tk.migrated ? 1 : tk.progress)}</span>
              <span className="muted mono" style={{ fontSize: 12 }}>{t('{n} {u} in curve', { n: raised.toLocaleString('en-US', { maximumFractionDigits: 0 }), u: pairTok?.symbol ?? 'TRX' })}</span>
            </div>
            <Progress value={tk.migrated ? 1 : tk.progress} done={tk.migrated} />
            <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>
              {tk.migrated ? t('Graduated to SunSwap V3. Liquidity locked forever.') : t('When 800M tokens are sold, liquidity moves to a SunSwap V3 pool and is locked forever.')}
            </p>
          </Panel>
          {tk.rewards && <RewardsPanel token={tk} onClaimed={reloadAll} />}
          <FeePanel token={tk} onChanged={reloadAll} />
        </div>
      </div>
    </div>
  );
}

/** Share links point at the backend's /share page, which carries the X/Telegram preview card. */
function ShareButtons({ token: tk }: { token: Token }) {
  const cfg = useQuery((s) => api.config(s), [], 0);
  const [copied, setCopied] = useState(false);
  const base = cfg.data?.publicApiUrl ?? config.apiUrl;
  const url = `${base.replace(/\/$/, '')}/share/${tk.address}`;
  const text = t('{name} (${sym}) on Pandex', { name: tk.name, sym: tk.symbol });
  return (
    <span className="share-row">
      <a className="chip" href={`https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}`} target="_blank" rel="noreferrer noopener">{t('Post on X')} ↗</a>
      <button className="chip" style={{ cursor: 'pointer', background: 'none' }} onClick={() => navigator.clipboard?.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>
        {copied ? t('Link copied ✓') : t('Copy share link')}
      </button>
    </span>
  );
}

function RewardsPanel({ token: tk, onClaimed }: { token: Token; onClaimed: () => void }) {
  const { address, connected } = useWallet();
  const lp = useLaunchpad();
  const [claimable, setClaimable] = useState<bigint | null>(null);
  const [cost, setCost] = useState<bigint | null>(null); // network fee to claim, sun
  const [auto, setAuto] = useState<{ minPayout: bigint; fee: bigint } | null>(null);
  const [force, setForce] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const r = tk.rewards!;
  const sym = r.rewardToken?.symbol ?? 'TRX';
  const dec = r.rewardToken?.decimals ?? 6;
  const minTokens = Number(BigInt(r.minHolderBalance || '0') / 10n ** 18n);

  const refresh = async () => {
    if (!address) return setClaimable(null);
    try {
      const c = await lp.claimable(tk.address, address);
      setClaimable(c);
      setCost(c > 0n ? await lp.estimateFee(tk.address, 'claim()', [], address).catch(() => null) : null);
    } catch { setClaimable(null); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { refresh(); }, [address, tk.address, tk.trades]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { lp.payoutTerms(r.rewardToken?.address ?? 'TRX').then(setAuto).catch(() => setAuto(null)); }, [r.rewardToken?.address]);

  // Fee vs reward, both in TRX terms (token rewards valued at the payout terms' implied rate are not known, so only TRX compares).
  const isTrx = sym === 'TRX';
  const notWorth = isTrx && claimable !== null && cost !== null && claimable > 0n && cost >= claimable;

  const fmt = (v: bigint) => (Number(v) / 10 ** dec).toLocaleString('en-US', { maximumFractionDigits: 6 });
  return (
    <Panel title={t('Holder rewards')} right={<span className="chip chip-red">{t('{p}% of creator fees', { p: r.holderBps / 100 })}</span>}>
      <div className="row mono" style={{ justifyContent: 'space-between', fontSize: 12 }}><span className="muted">{t('Paid in')}</span><span>{sym}</span></div>
      <div className="row mono" style={{ justifyContent: 'space-between', fontSize: 12 }}><span className="muted">{t('Min. holding')}</span><span>{minTokens.toLocaleString('en-US')} ${tk.symbol}</span></div>
      <div className="row mono" style={{ justifyContent: 'space-between', fontSize: 12 }}><span className="muted">{t('Funded so far')}</span><span>{r.fundedTrx.toLocaleString('en-US', { maximumFractionDigits: 2 })} TRX</span></div>
      <div className="row" style={{ justifyContent: 'space-between', margin: '12px 0 8px' }}>
        <span className="muted" style={{ fontSize: 12 }}>{t('Your rewards')}</span>
        <span className="mono brand" style={{ fontSize: 18 }}>{claimable === null ? '—' : `${fmt(claimable)} ${sym}`}</span>
      </div>
      {claimable !== null && claimable > 0n && cost !== null && (
        <div className="row mono" style={{ justifyContent: 'space-between', fontSize: 12, marginBottom: 8 }}>
          <span className="muted">{t('Network fee to claim')}</span><span>{cost === 0n ? t('free (your energy)') : `≈ ${(Number(cost) / 1e6).toFixed(2)} TRX`}</span>
        </div>
      )}
      {notWorth && !force && (
        <p className="err" style={{ marginTop: 0 }}>
          {t("Claiming now costs more than you'd get.")}{auto ? ' ' + t("It's sent to you automatically once it reaches {n} {s}.", { n: fmt(auto.minPayout), s: sym }) : ' ' + t('Wait until it grows.')}{' '}
          <button className="btn btn-sm" style={{ marginLeft: 4 }} onClick={() => setForce(true)}>{t('Claim anyway')}</button>
        </p>
      )}
      <button className="btn btn-red btn-block" disabled={!connected || busy || !claimable || (notWorth && !force)} onClick={async () => {
        setBusy(true); setMsg('');
        try { const id = await lp.claimRewards(tk.address); await lp.waitTx(id); setMsg(t('Claimed ✓')); refresh(); onClaimed(); }
        catch (e) { setMsg(e instanceof Error ? e.message : String(e)); }
        finally { setBusy(false); }
      }}>{busy ? t('Confirm in wallet…') : t('Claim {s}', { s: sym })}</button>
      {msg && <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>{msg}</p>}
      <p className="dim" style={{ fontSize: 11, marginBottom: 0 }}>
        {auto ? t('Rewards of {n} {s} or more are sent automatically (minus a {f} {s} network fee).', { n: fmt(auto.minPayout), s: sym, f: fmt(auto.fee) }) + ' ' : ''}
        {t('Rewards are discretionary, not guaranteed, and give no claim on anything.')}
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
      <Empty title={notFound ? t('Confirming on TRON…') : t("Can't load this token")}>
        {notFound ? (
          <>{t('New tokens appear once their block is final, usually within about a minute.')}<br />
            <span className="dim mono" style={{ fontSize: 11 }}>{address} · {t('checking')} ({tries})</span></>
        ) : error}
      </Empty>
    </div>
  );
}
