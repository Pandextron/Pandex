import { useEffect, useMemo, useState } from 'react';
import { useWallet } from '@tronweb3/tronwallet-adapter-react-hooks';
import { api, type RewardTokenInfo } from '../lib/api';
import { useQuery } from '../lib/hooks';
import { useLaunchpad, withSlippage } from '../wallet/launchpad';
import { assetAmount, toRaw, tronscan } from '../lib/format';
import { Panel } from '../components/ui';
import { TokenLogo } from '../components/TokenPicker';
import { t } from '../lib/i18n';

const ZERO = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb';
const SLIPPAGES = [0.005, 0.01, 0.03];
type Coin = RewardTokenInfo;

/**
 * Swap any supported TRON coin for another through the Pandex router (SunSwap pools, one transaction).
 * A platform fee (shown before signing, e.g. 0.5%) is taken from the input and goes to the Pandex treasury.
 */
export function Swap() {
  const { address, connected } = useWallet();
  const lp = useLaunchpad();
  const cfg = useQuery((s) => api.config(s), [], 0);
  const router = cfg.data?.zap ?? null;
  const trxUsd = cfg.data?.trxUsd ?? 0;
  const coins: Coin[] = useMemo(() => {
    const out: Coin[] = [{ symbol: 'TRX', address: 'TRX', decimals: 6, name: 'TRON' }];
    for (const c of [...(cfg.data?.rewardTokens ?? []), ...(cfg.data?.pairTokens ?? [])]) if (!out.some((x) => x.address === c.address)) out.push(c);
    return out;
  }, [cfg.data]);
  const [from, setFrom] = useState('TRX');
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [slip, setSlip] = useState(0.01);
  const [feeBps, setFeeBps] = useState<number | null>(null);
  const [quote, setQuote] = useState<{ out: bigint; fee: bigint } | null>(null);
  const [route, setRoute] = useState<string | null>(null);
  const [netFee, setNetFee] = useState<number | null>(null);
  const [bal, setBal] = useState<bigint | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [lastTx, setLastTx] = useState<string | null>(null);

  const fromC = coins.find((c) => c.address === from) ?? coins[0];
  const toC = coins.find((c) => c.address === to) ?? coins.find((c) => c.address !== fromC.address) ?? coins[0];
  const arg = (c: string) => (c === 'TRX' ? ZERO : c);
  const sym = (a: string) => (a === 'TRX' ? 'TRX' : coins.find((c) => c.address === a)?.symbol ?? 'TRX');

  useEffect(() => {
    if (!router) return;
    lp.read(router, 'swapFeeBps()').then((h) => setFeeBps(h ? Number(BigInt('0x' + h)) : 0)).catch(() => setFeeBps(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [router]);

  const refreshBal = () => {
    if (!address) return setBal(null);
    (fromC.address === 'TRX' ? lp.trxBalance(address) : lp.tokenBalance(fromC.address, address)).then(setBal).catch(() => setBal(null));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(refreshBal, [address, fromC.address]);

  // quote, route and network fee
  useEffect(() => {
    setQuote(null); setRoute(null); setNetFee(null);
    if (!router || !(Number(amount) > 0) || fromC.address === toC.address) return;
    const raw = toRaw(amount, fromC.decimals);
    const id = setTimeout(async () => {
      try {
        const h = await lp.read(router, 'quoteSwap(address,address,uint256,address)', [
          { type: 'address', value: arg(fromC.address) }, { type: 'address', value: arg(toC.address) },
          { type: 'uint256', value: raw.toString() }, { type: 'address', value: address ?? ZERO },
        ]);
        if (h && h.length >= 128) setQuote({ out: BigInt('0x' + h.slice(0, 64)), fee: BigInt('0x' + h.slice(64, 128)) });
        const p = await lp.routerPath(router, fromC.address, toC.address);
        if (p.length >= 2) setRoute(p.map((a) => coins.find((c) => c.address === a)?.symbol ?? 'TRX').join(' → '));
        if (address) {
          const dl = Math.floor(Date.now() / 1000) + 600;
          const sun = await lp.estimateFee(router, 'swap(address,address,uint256,uint256,address,uint256)', [
            { type: 'address', value: arg(fromC.address) }, { type: 'address', value: arg(toC.address) },
            { type: 'uint256', value: fromC.address === 'TRX' ? '0' : raw.toString() }, { type: 'uint256', value: 1 },
            { type: 'address', value: address }, { type: 'uint256', value: dl },
          ], address, fromC.address === 'TRX' ? Number(raw) : 0, 120_000 + 170_000 * Math.max(1, p.length - 1));
          setNetFee(Number(sun) / 1e6);
        }
      } catch { setQuote(null); }
    }, 300);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amount, fromC.address, toC.address, router, address]);

  const flip = () => { setFrom(toC.address); setTo(fromC.address); setAmount(''); };

  const submit = async () => {
    if (!router || !quote) return;
    setBusy(true); setMsg(null);
    try {
      const raw = toRaw(amount, fromC.decimals);
      if (fromC.address !== 'TRX') await lp.ensureAllowance(fromC.address, router, raw, (s) => setMsg({ ok: true, text: s }));
      setMsg({ ok: true, text: t('Confirm the swap in your wallet…') });
      const dl = Math.floor(Date.now() / 1000) + 600;
      const txid = await lp.callRouterSwap(router, arg(fromC.address), arg(toC.address), fromC.address === 'TRX' ? 0n : raw, withSlippage(quote.out, slip), address!, dl, fromC.address === 'TRX' ? Number(raw) : 0);
      setLastTx(txid);
      setMsg({ ok: true, text: t('Sent — confirming on TRON (~3–10 s)…') });
      await lp.waitTx(txid);
      setMsg({ ok: true, text: t('Swapped ✓') });
      setAmount('');
      refreshBal();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally { setBusy(false); }
  };

  const picker = (value: string, onPick: (a: string) => void, exclude: string, label: string) => (
    <div className="coin-pick swap-pick" role="radiogroup" aria-label={label}>
      {coins.filter((c) => c.address !== exclude).map((c) => (
        <button key={c.address} type="button" role="radio" aria-checked={value === c.address} aria-label={`${label} ${c.symbol}`}
          className={'coin-opt' + (value === c.address ? ' on' : '')} onClick={() => onPick(c.address)}>
          <TokenLogo tok={c} size={16} /> {c.symbol}
        </button>
      ))}
    </div>
  );

  return (
    <div className="shell" style={{ maxWidth: 560 }}>
      <h1 style={{ font: '700 30px var(--font-display)', letterSpacing: '0.04em', textTransform: 'uppercase', margin: '28px 0 4px' }}>
        <span className="brand">{t('Swap')}</span>
      </h1>
      <p className="muted" style={{ marginTop: 0 }}>{t('Swap TRON coins in one transaction, routed through SunSwap.')}</p>
      <Panel title={t('Swap')}>
        <div className="field">
          <label>{t('From')}</label>
          {picker(fromC.address, (a) => { setFrom(a); if (a === toC.address) setTo(fromC.address); setAmount(''); }, '', t('From'))}
          <div className="amount-box" style={{ marginTop: 8 }}>
            <input inputMode="decimal" placeholder="0.0" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} aria-label="Amount" />
            <span>{fromC.symbol}</span>
          </div>
          <div className="row" style={{ justifyContent: 'space-between', fontSize: 12, marginTop: 4 }}>
            <span className="muted">{t('Balance')}</span>
            <button className="link mono" disabled={bal === null} onClick={() => bal !== null && setAmount(assetAmount(fromC.address === 'TRX' && bal > 2_000_000n ? bal - 2_000_000n : bal, fromC.decimals, 6).replace(/,/g, ''))}>
              {bal === null ? '—' : `${assetAmount(bal, fromC.decimals)} ${fromC.symbol}`}
            </button>
          </div>
        </div>
        <div style={{ textAlign: 'center', margin: '4px 0 10px' }}>
          <button className="btn btn-sm" onClick={flip} aria-label={t('Switch')}>⇅</button>
        </div>
        <div className="field">
          <label>{t('To')}</label>
          {picker(toC.address, setTo, fromC.address, t('To'))}
          <div className="swap-out mono">{quote ? `≈ ${assetAmount(quote.out, toC.decimals, 6)} ${toC.symbol}` : '—'}</div>
        </div>
        <div className="row" style={{ justifyContent: 'space-between', fontSize: 12, margin: '8px 0' }}>
          <span className="muted">{t('Max slippage')}</span>
          <div className="row" style={{ gap: 4 }}>
            {SLIPPAGES.map((s) => <button key={s} className={'btn btn-sm' + (slip === s ? ' btn-red' : '')} onClick={() => setSlip(s)}>{s * 100}%</button>)}
          </div>
        </div>
        <div className="swap-facts mono">
          {feeBps !== null && <div>{t('Pandex fee')}: {feeBps / 100}%{quote && quote.fee > 0n ? ` (${assetAmount(quote.fee, fromC.decimals, 6)} ${fromC.symbol})` : ''}</div>}
          {route && <div className="dim">{t('Route')}: {route}</div>}
          {netFee !== null && <div className={netFee >= 15 ? 'net-fee high' : 'net-fee'} style={{ margin: 0 }}>{t('Network fee')} ≈ {netFee.toFixed(1)} TRX{trxUsd ? ` (~$${(netFee * trxUsd).toFixed(2)})` : ''}</div>}
        </div>
        <button className="btn btn-red btn-block" disabled={!connected || busy || !quote || !router} onClick={submit}>
          {!connected ? t('Connect wallet') : busy ? t('Confirm in wallet…') : t('Swap {a} for {b}', { a: sym(fromC.address), b: sym(toC.address) })}
        </button>
        {msg && <p className={msg.ok ? 'ok' : 'err'} style={{ marginBottom: 0 }}>{msg.text}</p>}
        {lastTx && <p style={{ fontSize: 11, margin: '4px 0 0' }}><a className="dim" href={tronscan(`transaction/${lastTx}`)} target="_blank" rel="noreferrer noopener">{t('Last transaction on Tronscan ↗')}</a></p>}
        <p className="dim" style={{ fontSize: 11, marginBottom: 0 }}>{t('Prices come from SunSwap pools and move with the market. SunSwap pool fees apply on top of the Pandex fee. The first time you swap a token, your wallet asks you to approve it.')}</p>
      </Panel>
    </div>
  );
}
