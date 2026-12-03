import { useEffect, useState } from 'react';
import { useWallet } from '@tronweb3/tronwallet-adapter-react-hooks';
import { api, type Token } from '../lib/api';
import { useQuery } from '../lib/hooks';
import { config } from '../config';
import { useLaunchpad, withSlippage } from '../wallet/launchpad';
import { assetAmount, toRaw, tokens as fmtTokens, trx as fmtTrx, tronscan } from '../lib/format';
import { Panel } from './ui';
import { TokenLogo } from './TokenPicker';
import { t } from '../lib/i18n';

const SLIPPAGES = [0.02, 0.1, 0.2];
const TRX_PRESETS = [100, 500, 1000, 5000];

/** Round a number to 2 significant digits for preset buttons (e.g. 1734 -> 1700). */
const nice = (v: number) => {
  if (!(v > 0)) return 0;
  const p = 10 ** (Math.floor(Math.log10(v)) - 1);
  return Math.round(v / p) * p;
};

/**
 * Buy / sell box. Pay with (or receive) TRX, USDT or the pair coin; the cheapest path is used:
 *  - the curve's own coin (TRX for TRX curves, the pair coin for paired ones) goes straight to the launchpad;
 *  - any other coin goes through the Pandex router, which swaps on SunSwap in the same transaction
 *    (e.g. TRX -> USDT -> BTC -> curve);
 *  - after graduation every trade goes through the router into the token's locked SunSwap pool.
 */
export function TradePanel({ token, onTraded }: { token: Token; onTraded: () => void }) {
  const { address, connected } = useWallet();
  const lp = useLaunchpad();
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [amount, setAmount] = useState('');
  const [slip, setSlip] = useState(0.02);
  const [quote, setQuote] = useState<string | null>(null);
  const [route, setRoute] = useState<string | null>(null);
  const [hops, setHops] = useState(0); // SunSwap swaps in the current route
  const [netFee, setNetFee] = useState<number | null>(null); // TRX
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [lastTx, setLastTx] = useState<string | null>(null);
  const [coin, setCoin] = useState<string>('TRX'); // pay-with (buy) or receive (sell): 'TRX' or a coin address
  const [bal, setBal] = useState<{ coin: bigint; tok: bigint } | null>(null);
  const [perTrx, setPerTrx] = useState<number | null>(null); // whole coins per 1 TRX, for presets

  const appCfg = useQuery((sig) => api.config(sig), [], 0);
  const router = appCfg.data?.zap ?? null;
  const trxUsd = appCfg.data?.trxUsd ?? 0;
  const pairTok = token.quote ?? null; // paired curve asset
  const graduated = !!token.migrated;
  const known = [...(appCfg.data?.rewardTokens ?? []), ...(appCfg.data?.pairTokens ?? [])];
  const usdt = known.find((r) => r.symbol === 'USDT' && r.address !== 'TRX');
  // Coins offered: TRX, USDT and the pair coin (the router is needed for anything but the curve's own coin).
  const coins: CoinInfo[] = [{ symbol: 'TRX', address: 'TRX', decimals: 6 }];
  if (router && usdt && usdt.address !== pairTok?.address) coins.push(usdt);
  if (pairTok) coins.push(pairTok);
  const sel = coins.find((c) => c.address === coin) ?? coins[0];
  const curveCoin = pairTok ? pairTok.address : 'TRX';
  const direct = !graduated && sel.address === curveCoin; // straight to the launchpad, cheapest
  const symOf = (a: string) => (a === 'TRX' ? 'TRX' : known.find((k) => k.address === a)?.symbol ?? (a === token.address ? '$' + token.symbol : a.slice(0, 4) + '…'));

  const refreshBal = async () => {
    if (!address) return setBal(null);
    try {
      const [c, k] = await Promise.all([
        sel.address === 'TRX' ? lp.trxBalance(address) : lp.tokenBalance(sel.address, address).catch(() => 0n),
        lp.tokenBalance(token.address, address),
      ]);
      setBal({ coin: c, tok: k });
    } catch { /* node unreachable */ }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { refreshBal(); }, [address, token.address, sel.address]);

  // Rate for sensible presets in the chosen coin (e.g. about 100 TRX worth of USDT).
  useEffect(() => {
    setPerTrx(null);
    if (sel.address === 'TRX' || !router) return;
    lp.routerQuote(router, 'TRX', sel.address, 100_000_000n).then((raw) => setPerTrx(Number(raw) / 10 ** sel.decimals / 100)).catch(() => setPerTrx(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel.address, router]);

  /** Route shown under the quote, e.g. "TRX → USDT → BTC → curve". */
  useEffect(() => {
    setRoute(null);
    setHops(graduated ? 1 : 0);
    if (direct || !router) return;
    const [from, to] = side === 'buy' ? [sel.address, graduated ? token.address : curveCoin] : [graduated ? token.address : curveCoin, sel.address];
    lp.routerPath(router, from, to).then((p) => {
      if (p.length < 2) return;
      setHops(p.length - 1);
      const names = p.map((a) => (a === token.address ? '$' + token.symbol : known.find((k) => k.address === a)?.symbol ?? 'TRX'));
      const hops = side === 'buy' ? [...names, ...(graduated ? [] : [t('curve')])] : [...(graduated ? [] : [t('curve')]), ...names];
      setRoute(hops.join(' → '));
    }).catch(() => setRoute(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [side, sel.address, direct, router, graduated]);

  /** Estimate: tokens out (buy) or coins out (sell), raw. */
  const estimate = async (): Promise<{ out: bigint; refund?: bigint }> => {
    if (side === 'buy') {
      const raw = toRaw(amount, sel.decimals);
      if (graduated) return { out: await lp.routerQuote(router!, sel.address, token.address, raw) };
      const curveIn = direct ? raw : await lp.routerQuote(router!, sel.address, curveCoin, raw);
      const q = await lp.quoteBuy(token.address, curveIn);
      return { out: q.tokensOut, refund: q.refund };
    }
    const amt = toRaw(amount, 18);
    if (graduated) return { out: await lp.routerQuote(router!, token.address, sel.address, amt) };
    const q = await lp.quoteSell(token.address, amt);
    return { out: direct ? q.trxOut : await lp.routerQuote(router!, curveCoin, sel.address, q.trxOut) };
  };

  // live quote
  useEffect(() => {
    setQuote(null);
    setNetFee(null);
    const n = Number(amount);
    if (!amount || !(n > 0) || ((token.complete || token.progress >= 0.9999) && !graduated)) return;
    const id = setTimeout(async () => {
      try {
        const e = await estimate();
        void estimateNetFee().then(setNetFee).catch(() => setNetFee(null));
        const refund = e.refund && e.refund > 0n ? ' · ' + t('part refunded (curve fills)') : '';
        setQuote(side === 'buy'
          ? `≈ ${fmtTokens(e.out)} $${token.symbol}${refund}`
          : `≈ ${assetAmount(e.out, sel.decimals, 4)} ${sel.symbol}`);
      } catch {
        setQuote(null);
      }
    }, 250);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amount, side, token.address, sel.address, graduated, address, hops]);

  /** Network fee (TRX) the wallet would burn for this trade: dry run of the exact call, or a typical figure per
   *  swap when the dry run cannot complete (e.g. the coin is not approved yet). Staked energy is taken into account. */
  const estimateNetFee = async (): Promise<number | null> => {
    if (!address) return null;
    const ZERO = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb';
    const dl = Math.floor(Date.now() / 1000) + 600;
    const arg = (c: string) => (c === 'TRX' ? ZERO : c);
    const typical = (side === 'buy' ? 110_000 : 70_000) + 170_000 * hops;
    let sun: bigint;
    if (side === 'sell') {
      const amt = toRaw(amount, 18).toString();
      sun = direct
        ? await lp.estimateFee(config.launchpad, 'sell(address,uint256,uint256,uint256)', [{ type: 'address', value: token.address }, { type: 'uint256', value: amt }, { type: 'uint256', value: 0 }, { type: 'uint256', value: dl }], address, 0, typical)
        : await lp.estimateFee(router!, 'sell(address,uint256,address,uint256,uint256)', [{ type: 'address', value: token.address }, { type: 'uint256', value: amt }, { type: 'address', value: arg(sel.address) }, { type: 'uint256', value: 1 }, { type: 'uint256', value: dl }], address, 0, typical);
    } else if (direct && !pairTok) {
      sun = await lp.estimateFee(config.launchpad, 'buy(address,uint256,uint256)', [{ type: 'address', value: token.address }, { type: 'uint256', value: 0 }, { type: 'uint256', value: dl }], address, Math.floor(Number(amount) * 1e6), typical);
    } else if (direct && pairTok) {
      sun = await lp.estimateFee(config.launchpad, 'buyWithQuote(address,uint256,uint256,uint256)', [{ type: 'address', value: token.address }, { type: 'uint256', value: toRaw(amount, pairTok.decimals).toString() }, { type: 'uint256', value: 0 }, { type: 'uint256', value: dl }], address, 0, typical + 20_000);
    } else {
      const raw = toRaw(amount, sel.decimals);
      sun = await lp.estimateFee(router!, 'buy(address,address,uint256,uint256,uint256)', [{ type: 'address', value: token.address }, { type: 'address', value: arg(sel.address) }, { type: 'uint256', value: sel.address === 'TRX' ? '0' : raw.toString() }, { type: 'uint256', value: 1 }, { type: 'uint256', value: dl }], address, sel.address === 'TRX' ? Number(raw) : 0, typical);
    }
    return Number(sun) / 1e6;
  };

  const submit = async () => {
    setBusy(true);
    setMsg(null);
    const step = (s: string) => setMsg({ ok: true, text: s });
    try {
      const e = await estimate();
      const minOut = withSlippage(e.out, slip);
      let txid: string;
      if (side === 'sell') {
        const amt = toRaw(amount, 18);
        txid = direct ? await lp.sell(token.address, amt, minOut) : await lp.routerSell(router!, token.address, amt, sel.address, minOut, graduated, step);
      } else if (direct && pairTok) {
        txid = await lp.buyWithQuote(token.address, pairTok.address, toRaw(amount, pairTok.decimals), minOut, step);
      } else if (direct) {
        txid = await lp.buy(token.address, Number(amount), minOut);
      } else {
        txid = await lp.routerBuy(router!, token.address, sel.address, toRaw(amount, sel.decimals), minOut, step);
      }
      setMsg({ ok: true, text: t('Sent — confirming on TRON (~3–10 s)…') });
      setLastTx(txid);
      await lp.waitTx(txid);
      setMsg({ ok: true, text: side === 'buy' ? t('Bought ✓') : t('Sold ✓') });
      setAmount('');
      refreshBal();
      onTraded();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  if ((token.complete || token.progress >= 0.9999) && !graduated) return <Graduating token={token} onDone={onTraded} />;
  if (graduated && !router) {
    return (
      <Panel title={t('Trade')}>
        <p className="muted" style={{ marginTop: 0 }}>{t('This token graduated. Its liquidity is locked forever in a SunSwap V3 pool.')}</p>
        <a className="btn btn-red btn-block" href={`https://sun.io/#/v3/swap?inputCurrency=${pairTok ? pairTok.address : 'TRX'}&outputCurrency=${token.address}`} target="_blank" rel="noreferrer">{t('Trade on SunSwap ↗')}</a>
      </Panel>
    );
  }

  const presets = sel.address === 'TRX'
    ? TRX_PRESETS.map((v) => String(v))
    : perTrx ? TRX_PRESETS.map((v) => String(nice(v * perTrx))) : ['10', '50', '100', '500'];
  const balText = !bal ? '—'
    : side === 'sell' ? `${fmtTokens(bal.tok)} $${token.symbol}`
    : sel.address === 'TRX' ? `${fmtTrx(bal.coin)} TRX` : `${assetAmount(bal.coin, sel.decimals)} ${sel.symbol}`;
  const unit = side === 'buy' ? sel.symbol : '$' + token.symbol;

  return (
    <Panel title={t('Trade')} right={graduated
      ? <span className="chip chip-red">{t('SunSwap pool')}</span>
      : pairTok ? <span className="chip pair-chip"><TokenLogo tok={pairTok} size={14} /> {t('Paired with {s}', { s: pairTok.symbol })}</span> : undefined}>
      <div className="tabs" style={{ width: '100%', marginBottom: 14 }}>
        <button className={'tab' + (side === 'buy' ? ' on' : '')} style={{ flex: 1 }} onClick={() => { setSide('buy'); setAmount(''); }}>{t('Buy')}</button>
        <button className={'tab' + (side === 'sell' ? ' on' : '')} style={{ flex: 1 }} onClick={() => { setSide('sell'); setAmount(''); }}>{t('Sell')}</button>
      </div>

      {coins.length > 1 && (
        <div className="row" style={{ justifyContent: 'space-between', fontSize: 12, marginBottom: 8 }}>
          <span className="muted">{side === 'buy' ? t('Pay with') : t('Receive')}</span>
          <div className="coin-pick" role="radiogroup" aria-label={side === 'buy' ? t('Pay with') : t('Receive')}>
            {coins.map((c) => (
              <button key={c.address} type="button" role="radio" aria-checked={sel.address === c.address} aria-label={c.symbol}
                className={'coin-opt' + (sel.address === c.address ? ' on' : '')} onClick={() => { setCoin(c.address); if (side === 'buy') setAmount(''); }}>
                <TokenLogo tok={c} size={16} /> {c.symbol}
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="amount-box">
        <input inputMode="decimal" placeholder="0.0" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} aria-label="Amount" />
        <span>{unit}</span>
      </div>
      <div className="quick">
        {side === 'buy'
          ? presets.map((v) => <button key={v} className="btn btn-sm" onClick={() => setAmount(v)}>{Number(v).toLocaleString('en-US')} {sel.symbol}</button>)
          : [25, 50, 100].map((p) => (
              <button key={p} className="btn btn-sm" disabled={!bal?.tok} onClick={() => {
                const raw = ((bal?.tok ?? 0n) * BigInt(p)) / 100n;
                setAmount((Number(raw / 10n ** 12n) / 1e6).toString());
              }}>{p}%</button>
            ))}
      </div>
      <div className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
        <span className="muted">{t('Balance')}</span>
        <span className="mono">{balText}</span>
      </div>
      <div className="row" style={{ justifyContent: 'space-between', fontSize: 12, margin: '8px 0 12px' }}>
        <span className="muted">{t('Max slippage')}</span>
        <div className="row" style={{ gap: 4 }}>
          {SLIPPAGES.map((s) => (
            <button key={s} className={'btn btn-sm' + (slip === s ? ' btn-red' : '')} onClick={() => setSlip(s)}>{s * 100}%</button>
          ))}
        </div>
      </div>
      <div className="mono" style={{ minHeight: 20, fontSize: 13, marginBottom: 4 }}>{quote}</div>
      {route && <div className="dim mono" style={{ fontSize: 11, marginBottom: 8 }}>{t('Route')}: {route}</div>}
      {netFee !== null && Number(amount) > 0 && (
        <div className={'net-fee mono' + (netFee >= 15 ? ' high' : '')}>
          {t('Network fee')} ≈ {netFee < 0.01 ? '0' : netFee.toFixed(1)} TRX{trxUsd ? ` (~$${(netFee * trxUsd).toFixed(2)})` : ''}
          {!direct && !graduated && <span className="dim"> · {t('cheapest: pay with {s}', { s: symOf(curveCoin) })}</span>}
        </div>
      )}
      <button className="btn btn-red btn-block" disabled={!connected || busy || !(Number(amount) > 0)} onClick={submit}>
        {!connected ? t('Connect wallet') : busy ? t('Confirm in wallet…') : side === 'buy' ? t('Buy {s}', { s: '$' + token.symbol }) : t('Sell {s}', { s: '$' + token.symbol })}
      </button>
      {msg && <p className={msg.ok ? 'ok' : 'err'} style={{ marginBottom: 0 }}>{msg.text}</p>}
      {lastTx && <p style={{ fontSize: 11, margin: '4px 0 0' }}><a className="dim" href={tronscan(`transaction/${lastTx}`)} target="_blank" rel="noreferrer noopener">{t('Last transaction on Tronscan ↗')}</a></p>}
      <p className="dim" style={{ fontSize: 11, marginBottom: 0 }}>
        {graduated
          ? t('Graduated: trades go through the locked SunSwap pool (1% pool fee).')
          : t('1% fee per trade.')}{' '}
        {direct
          ? (side === 'buy' && pairTok ? t('The first time, your wallet asks you to approve {s}.', { s: pairTok.symbol }) : '')
          : sel.address !== curveCoin ? t('Swapped on SunSwap in the same transaction: a little more in pool fees and network fee than paying with {s}.', { s: symOf(curveCoin) }) : ''}
        {!direct && sel.address !== 'TRX' && side === 'buy' ? ' ' + t('The first time, your wallet asks you to approve {s}.', { s: sel.symbol }) : ''}
        {graduated && side === 'sell' ? ' ' + t('The first time, your wallet asks you to approve ${s}.', { s: token.symbol }) : ''}
      </p>
      {graduated && <p style={{ fontSize: 11, margin: '6px 0 0' }}><a className="dim" href={`https://sun.io/#/v3/swap?inputCurrency=${pairTok ? pairTok.address : 'TRX'}&outputCurrency=${token.address}`} target="_blank" rel="noreferrer">{t('Also on SunSwap ↗')}</a></p>}
    </Panel>
  );
}

interface CoinInfo { symbol: string; address: string; decimals: number; logo?: string }

/** Curve is full, waiting for the move to SunSwap. The bot graduates it; anyone can press the button if it is slow. */
function Graduating({ token, onDone }: { token: Token; onDone: () => void }) {
  const lp = useLaunchpad();
  const { connected, address } = useWallet();
  const [cost, setCost] = useState<number | null>(null); // TRX the caller would burn
  useEffect(() => {
    if (!address) return;
    lp.estimateFee(config.launchpad, 'graduate(address)', [{ type: 'address', value: token.address }], address, 0, 8_000_000)
      .then((v) => setCost(Number(v) / 1e6)).catch(() => setCost(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, token.address]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [since] = useState(Date.now());
  const [, tick] = useState(0);
  useEffect(() => { const id = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(id); }, []);
  const secs = Math.floor((Date.now() - since) / 1000);
  const go = async () => {
    setBusy(true); setMsg(null);
    try {
      const id = await lp.graduate(token.address);
      setMsg({ ok: true, text: t('Sent, confirming…') });
      await lp.waitTx(id);
      setMsg({ ok: true, text: t('Graduated ✓') });
      onDone();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally { setBusy(false); }
  };
  return (
    <Panel title={t('Trade')}>
      <div className="graduating" role="status" aria-live="polite">
        <span className="grad-spin" aria-hidden />
        <div>
          <b>{t('Graduating to SunSwap…')}</b>
          <p>{t('The bonding curve is full, so trading is paused for a moment while the liquidity moves to SunSwap and is locked forever. This usually takes under a minute and this page updates by itself.')}</p>
        </div>
      </div>
      {secs > 90 && (
        <>
          <p className="dim" style={{ fontSize: 12 }}>{t('Taking longer than usual. Pandex normally does this for you; anyone can also finish it, paying the network fee themselves:')}</p>
          {cost !== null && <p className="net-fee high" style={{ fontSize: 12 }}>{t('Network fee for graduating')} ≈ {cost.toFixed(0)} TRX {t('(it deploys the SunSwap pool)')}</p>}
          <button className="btn btn-block" disabled={!connected || busy} onClick={go}>{connected ? t('Graduate now') : t('Connect wallet to graduate')}</button>
        </>
      )}
      {msg && <p className={msg.ok ? 'ok' : 'err'} style={{ fontSize: 12, marginBottom: 0 }}>{msg.text}</p>}
    </Panel>
  );
}
