import { useEffect, useState } from 'react';
import { useWallet } from '@tronweb3/tronwallet-adapter-react-hooks';
import { api, type Token } from '../lib/api';
import { useQuery } from '../lib/hooks';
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
 * Buy / sell box.
 *  - TRX tokens: pay with TRX, or USDT (swapped to TRX by the zap).
 *  - Paired tokens (SUN, JST…): pay with TRX (swapped to the pair token by the zap) or the pair token itself;
 *    sells pay out in the pair token.
 */
export function TradePanel({ token, onTraded }: { token: Token; onTraded: () => void }) {
  const { address, connected } = useWallet();
  const lp = useLaunchpad();
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [amount, setAmount] = useState('');
  const [slip, setSlip] = useState(0.02);
  const [quote, setQuote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [lastTx, setLastTx] = useState<string | null>(null);
  const [payWith, setPayWith] = useState<string>('TRX'); // 'TRX' or a token address
  const [bal, setBal] = useState<{ trx: bigint; tok: bigint; pay: bigint | null } | null>(null);
  const [perTrx, setPerTrx] = useState<number | null>(null); // whole pay-tokens per 1 TRX, for presets

  const appCfg = useQuery((sig) => api.config(sig), [], 0);
  const zap = appCfg.data?.zap ?? null;
  const pairTok = token.quote ?? null; // paired curve asset
  const usdt = appCfg.data?.rewardTokens.find((r) => r.symbol === 'USDT');
  // the other currency offered next to TRX
  const alt = pairTok ?? (usdt && zap ? usdt : null);
  const payTok = side === 'buy' && payWith !== 'TRX' && alt && payWith === alt.address ? alt : null;
  const unit = side === 'buy' ? (payTok ? payTok.symbol : 'TRX') : '$' + token.symbol;
  const sellUnit = pairTok ? pairTok.symbol : 'TRX';

  const refreshBal = async () => {
    if (!address) return setBal(null);
    try {
      const [tb, k, pb] = await Promise.all([
        lp.trxBalance(address),
        lp.tokenBalance(token.address, address),
        alt ? lp.tokenBalance(alt.address, address).catch(() => null) : Promise.resolve(null),
      ]);
      setBal({ trx: tb, tok: k, pay: pb });
    } catch { /* node unreachable */ }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { refreshBal(); }, [address, token.address, alt?.address]);

  // Rate for sensible presets in the alternative currency (e.g. ≈100 TRX worth of SUN).
  useEffect(() => {
    if (!alt || !zap) return;
    lp.zapQuote(zap, alt.address, 100_000_000n, true).then((raw) => setPerTrx(Number(raw) / 10 ** alt.decimals / 100)).catch(() => setPerTrx(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [alt?.address, zap]);

  const parsedTokens = (): bigint => toRaw(amount, 18);

  /** Raw curve-asset input for a buy and the min-out of any swap in front of it. */
  const buyInput = async (): Promise<{ curveIn: bigint | number; swapOut?: bigint }> => {
    if (pairTok) {
      if (payTok) return { curveIn: toRaw(amount, pairTok.decimals) };
      const out = await lp.zapQuote(zap!, pairTok.address, toRaw(amount, 6), true); // TRX -> pair token
      return { curveIn: out, swapOut: out };
    }
    if (payTok) {
      const trxSun = await lp.zapSpotTrx(zap!, payTok.address, toRaw(amount, payTok.decimals)); // USDT -> TRX
      return { curveIn: trxSun, swapOut: trxSun };
    }
    return { curveIn: Number(amount) };
  };

  // live quote
  useEffect(() => {
    setQuote(null);
    const n = Number(amount);
    if (!amount || !(n > 0) || token.complete) return;
    const id = setTimeout(async () => {
      try {
        if (side === 'buy') {
          const { curveIn, swapOut } = await buyInput();
          const q = await lp.quoteBuy(token.address, curveIn);
          const via = swapOut !== undefined
            ? ` · ≈ ${pairTok ? `${assetAmount(swapOut, pairTok.decimals)} ${pairTok.symbol}` : `${fmtTrx(swapOut)} TRX`}`
            : '';
          const refund = q.refund > 0n ? ' · ' + t('{n} TRX refunded (curve fills)', { n: pairTok ? assetAmount(q.refund, pairTok.decimals) : fmtTrx(q.refund) }).replace('TRX', pairTok ? pairTok.symbol : 'TRX') : '';
          setQuote(`≈ ${fmtTokens(q.tokensOut)} $${token.symbol}${via}${refund}`);
        } else {
          const q = await lp.quoteSell(token.address, parsedTokens());
          setQuote(`≈ ${pairTok ? assetAmount(q.trxOut, pairTok.decimals, 4) : fmtTrx(q.trxOut, 4)} ${sellUnit}`);
        }
      } catch {
        setQuote(null);
      }
    }, 250);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amount, side, token.address, payWith]);

  const submit = async () => {
    setBusy(true);
    setMsg(null);
    const step = (s: string) => setMsg({ ok: true, text: s });
    try {
      let txid: string;
      if (side === 'sell') {
        const amt = parsedTokens();
        const q = await lp.quoteSell(token.address, amt);
        txid = await lp.sell(token.address, amt, withSlippage(q.trxOut, slip));
      } else if (pairTok && payTok) {
        const raw = toRaw(amount, pairTok.decimals);
        const q = await lp.quoteBuy(token.address, raw);
        txid = await lp.buyWithQuote(token.address, pairTok.address, raw, withSlippage(q.tokensOut, slip), step);
      } else if (pairTok) {
        const out = await lp.zapQuote(zap!, pairTok.address, toRaw(amount, 6), true);
        const minQuote = withSlippage(out, slip);
        const q = await lp.quoteBuy(token.address, minQuote);
        txid = await lp.buyPairedWithTrx(zap!, token.address, Number(amount), minQuote, withSlippage(q.tokensOut, slip));
      } else if (payTok) {
        const raw = toRaw(amount, payTok.decimals);
        const trxSun = await lp.zapSpotTrx(zap!, payTok.address, raw);
        const minTrx = withSlippage(trxSun, slip);
        const q = await lp.quoteBuy(token.address, Number(minTrx) / 1e6);
        txid = await lp.buyWithToken(zap!, payTok.address, raw, token.address, minTrx, withSlippage(q.tokensOut, slip), step);
      } else {
        const q = await lp.quoteBuy(token.address, Number(amount));
        txid = await lp.buy(token.address, Number(amount), withSlippage(q.tokensOut, slip));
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

  if (token.migrated) {
    return (
      <Panel title={t('Trade')}>
        <p className="muted" style={{ marginTop: 0 }}>{t('This token graduated. Its liquidity is locked forever in a SunSwap V3 pool.')}</p>
        <a className="btn btn-red btn-block" href={`https://sun.io/#/v3/swap?inputCurrency=${pairTok ? pairTok.address : 'TRX'}&outputCurrency=${token.address}`} target="_blank" rel="noreferrer">{t('Trade on SunSwap ↗')}</a>
      </Panel>
    );
  }
  if (token.complete) return <Graduating token={token} onDone={onTraded} />;

  const presets = !payTok
    ? TRX_PRESETS.map((v) => String(v))
    : perTrx ? TRX_PRESETS.map((v) => String(nice(v * perTrx))) : ['10', '50', '100', '500'];
  const balText = !bal ? '—'
    : side === 'sell' ? `${fmtTokens(bal.tok)} $${token.symbol}`
    : payTok ? `${assetAmount(bal.pay ?? 0n, payTok.decimals)} ${payTok.symbol}`
    : `${fmtTrx(bal.trx)} TRX`;

  return (
    <Panel title={t('Trade')} right={pairTok ? <span className="chip pair-chip"><TokenLogo tok={pairTok} size={14} /> {t('Paired with {s}', { s: pairTok.symbol })}</span> : undefined}>
      <div className="tabs" style={{ width: '100%', marginBottom: 14 }}>
        <button className={'tab' + (side === 'buy' ? ' on' : '')} style={{ flex: 1 }} onClick={() => { setSide('buy'); setAmount(''); }}>{t('Buy')}</button>
        <button className={'tab' + (side === 'sell' ? ' on' : '')} style={{ flex: 1 }} onClick={() => { setSide('sell'); setAmount(''); }}>{t('Sell')}</button>
      </div>

      {side === 'buy' && alt && zap && (
        <div className="row" style={{ justifyContent: 'space-between', fontSize: 12, marginBottom: 8 }}>
          <span className="muted">{t('Pay with')}</span>
          <div className="row" style={{ gap: 4 }}>
            {[{ k: 'TRX', label: 'TRX' }, { k: alt.address, label: alt.symbol }].map((p) => (
              <button key={p.k} className={'btn btn-sm' + (payWith === p.k ? ' btn-red' : '')} onClick={() => { setPayWith(p.k); setAmount(''); }}>{p.label}</button>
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
          ? presets.map((v) => <button key={v} className="btn btn-sm" onClick={() => setAmount(v)}>{Number(v).toLocaleString('en-US')} {payTok ? payTok.symbol : 'TRX'}</button>)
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
      <div className="mono" style={{ minHeight: 20, fontSize: 13, marginBottom: 10 }}>{quote}</div>
      <button className="btn btn-red btn-block" disabled={!connected || busy || !(Number(amount) > 0)} onClick={submit}>
        {!connected ? t('Connect wallet') : busy ? t('Confirm in wallet…') : side === 'buy' ? t('Buy {s}', { s: '$' + token.symbol }) : t('Sell {s}', { s: '$' + token.symbol })}
      </button>
      {msg && <p className={msg.ok ? 'ok' : 'err'} style={{ marginBottom: 0 }}>{msg.text}</p>}
      {lastTx && <p style={{ fontSize: 11, margin: '4px 0 0' }}><a className="dim" href={tronscan(`transaction/${lastTx}`)} target="_blank" rel="noreferrer noopener">{t('Last transaction on Tronscan ↗')}</a></p>}
      <p className="dim" style={{ fontSize: 11, marginBottom: 0 }}>
        {t('1% fee per trade.')}{' '}
        {pairTok
          ? (side === 'sell'
            ? t('Sells pay out in {s}.', { s: pairTok.symbol })
            : payTok
              ? t('The first time, your wallet asks you to approve {s}.', { s: pairTok.symbol })
              : t('Your TRX is swapped to {s} on SunSwap in the same transaction.', { s: pairTok.symbol }))
          : payTok ? t('USDT is swapped to TRX on SunSwap in the same transaction; the first time, your wallet also asks you to approve USDT.') : ''}
      </p>
    </Panel>
  );
}

/** Curve is full, waiting for the move to SunSwap. The bot graduates it; anyone can press the button if it is slow. */
function Graduating({ token, onDone }: { token: Token; onDone: () => void }) {
  const lp = useLaunchpad();
  const { connected } = useWallet();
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
          <p className="dim" style={{ fontSize: 12 }}>{t('Taking longer than usual. Anyone can finish it (you pay the network fee):')}</p>
          <button className="btn btn-block" disabled={!connected || busy} onClick={go}>{connected ? t('Graduate now') : t('Connect wallet to graduate')}</button>
        </>
      )}
      {msg && <p className={msg.ok ? 'ok' : 'err'} style={{ fontSize: 12, marginBottom: 0 }}>{msg.text}</p>}
    </Panel>
  );
}
