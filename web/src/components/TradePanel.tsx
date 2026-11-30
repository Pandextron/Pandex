import { useEffect, useState } from 'react';
import { useWallet } from '@tronweb3/tronwallet-adapter-react-hooks';
import type { Token } from '../lib/api';
import { useLaunchpad, withSlippage } from '../wallet/launchpad';
import { tokens as fmtTokens, trx as fmtTrx, tronscan } from '../lib/format';
import { Panel } from './ui';

const SLIPPAGES = [0.02, 0.1, 0.2];

export function TradePanel({ token, onTraded }: { token: Token; onTraded: () => void }) {
  const { address, connected } = useWallet();
  const lp = useLaunchpad();
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [amount, setAmount] = useState('');
  const [slip, setSlip] = useState(0.02);
  const [quote, setQuote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [bal, setBal] = useState<{ trx: bigint; tok: bigint } | null>(null);
  const [lastTx, setLastTx] = useState<string | null>(null);

  const refreshBal = async () => {
    if (!address) return setBal(null);
    try {
      const [t, k] = await Promise.all([lp.trxBalance(address), lp.tokenBalance(token.address, address)]);
      setBal({ trx: t, tok: k });
    } catch { /* node unreachable */ }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { refreshBal(); }, [address, token.address]);

  const parsedTokens = (): bigint => {
    const [i, f = ''] = amount.split('.');
    return BigInt(i || '0') * 10n ** 18n + BigInt((f + '0'.repeat(18)).slice(0, 18));
  };

  // live quote
  useEffect(() => {
    setQuote(null);
    const n = Number(amount);
    if (!amount || !(n > 0) || token.complete) return;
    const id = setTimeout(async () => {
      try {
        if (side === 'buy') {
          const q = await lp.quoteBuy(token.address, n);
          setQuote(`≈ ${fmtTokens(q.tokensOut)} $${token.symbol}` + (q.refund > 0n ? ` · ${fmtTrx(q.refund)} TRX refunded (curve fills)` : ''));
        } else {
          const q = await lp.quoteSell(token.address, parsedTokens());
          setQuote(`≈ ${fmtTrx(q.trxOut, 4)} TRX`);
        }
      } catch {
        setQuote(null);
      }
    }, 250);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amount, side, token.address]);

  const submit = async () => {
    setBusy(true);
    setMsg(null);
    try {
      let txid: string;
      if (side === 'buy') {
        const q = await lp.quoteBuy(token.address, Number(amount));
        txid = await lp.buy(token.address, Number(amount), withSlippage(q.tokensOut, slip));
      } else {
        const amt = parsedTokens();
        const q = await lp.quoteSell(token.address, amt);
        txid = await lp.sell(token.address, amt, withSlippage(q.trxOut, slip));
      }
      setMsg({ ok: true, text: 'Sent — confirming on TRON (~3–10 s)…' });
      setLastTx(txid);
      await lp.waitTx(txid);
      setMsg({ ok: true, text: `${side === 'buy' ? 'Bought' : 'Sold'} ✓` });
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
      <Panel title="Trade">
        <p className="muted" style={{ marginTop: 0 }}>This token graduated. Its liquidity is locked forever in a SunSwap V3 pool.</p>
        <a className="btn btn-red btn-block" href={`https://sun.io/#/v3/swap?inputCurrency=TRX&outputCurrency=${token.address}`} target="_blank" rel="noreferrer">Trade on SunSwap ↗</a>
      </Panel>
    );
  }
  if (token.complete) {
    return (
      <Panel title="Trade">
        <p className="muted" style={{ marginTop: 0 }}>Bonding curve complete. Graduation to SunSwap V3 is in progress — anyone can trigger it.</p>
      </Panel>
    );
  }

  return (
    <Panel title="Trade">
      <div className="tabs" style={{ width: '100%', marginBottom: 14 }}>
        <button className={'tab' + (side === 'buy' ? ' on' : '')} style={{ flex: 1 }} onClick={() => { setSide('buy'); setAmount(''); }}>Buy</button>
        <button className={'tab' + (side === 'sell' ? ' on' : '')} style={{ flex: 1 }} onClick={() => { setSide('sell'); setAmount(''); }}>Sell</button>
      </div>

      <div className="amount-box">
        <input inputMode="decimal" placeholder="0.0" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} aria-label="Amount" />
        <span>{side === 'buy' ? 'TRX' : '$' + token.symbol}</span>
      </div>
      <div className="quick">
        {side === 'buy'
          ? ['100', '500', '1000', '5000'].map((v) => <button key={v} className="btn btn-sm" onClick={() => setAmount(v)}>{v} TRX</button>)
          : [25, 50, 100].map((p) => (
              <button key={p} className="btn btn-sm" disabled={!bal?.tok} onClick={() => {
                const raw = ((bal?.tok ?? 0n) * BigInt(p)) / 100n;
                setAmount((Number(raw / 10n ** 12n) / 1e6).toString());
              }}>{p}%</button>
            ))}
      </div>
      <div className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
        <span className="muted">Balance</span>
        <span className="mono">{bal ? (side === 'buy' ? `${fmtTrx(bal.trx)} TRX` : `${fmtTokens(bal.tok)} $${token.symbol}`) : '—'}</span>
      </div>
      <div className="row" style={{ justifyContent: 'space-between', fontSize: 12, margin: '8px 0 12px' }}>
        <span className="muted">Max slippage</span>
        <div className="row" style={{ gap: 4 }}>
          {SLIPPAGES.map((s) => (
            <button key={s} className={'btn btn-sm' + (slip === s ? ' btn-red' : '')} onClick={() => setSlip(s)}>{s * 100}%</button>
          ))}
        </div>
      </div>
      <div className="mono" style={{ minHeight: 20, fontSize: 13, marginBottom: 10 }}>{quote}</div>
      <button className="btn btn-red btn-block" disabled={!connected || busy || !(Number(amount) > 0)} onClick={submit}>
        {!connected ? 'Connect wallet' : busy ? 'Confirm in wallet…' : side === 'buy' ? `Buy $${token.symbol}` : `Sell $${token.symbol}`}
      </button>
      {msg && <p className={msg.ok ? 'ok' : 'err'} style={{ marginBottom: 0 }}>{msg.text}</p>}
      {lastTx && <p style={{ fontSize: 11, margin: '4px 0 0' }}><a className="dim" href={tronscan(`transaction/${lastTx}`)} target="_blank" rel="noreferrer noopener">Last transaction on Tronscan ↗</a></p>}
      <p className="dim" style={{ fontSize: 11, marginBottom: 0 }}>1% fee per trade. Network energy is mostly covered by Pandex.</p>
    </Panel>
  );
}
