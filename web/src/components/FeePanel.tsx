import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useWallet } from '@tronweb3/tronwallet-adapter-react-hooks';
import type { Token } from '../lib/api';
import { useLaunchpad, type AdminState, type FeeRouting } from '../wallet/launchpad';
import { short } from '../lib/format';
import { Panel } from './ui';

const COLORS = ['#ff2338', '#ff6b7a', '#ffa3ad'];
const trxStr = (sun: bigint | number) => (Number(sun) / 1e6).toLocaleString('en-US', { maximumFractionDigits: 4 });

function until(ms: number) {
  const s = Math.max(0, Math.round((ms - Date.now()) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.ceil(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.ceil(s / 86400)} days`;
}

/**
 * Creator fees: where the creator share goes, what is waiting, the burn vault, and the fee admin's status.
 * The fee admin (creator by default) also gets the management controls here.
 */
export function FeePanel({ token: t, onChanged }: { token: Token; onChanged: () => void }) {
  const { address, connected } = useWallet();
  const lp = useLaunchpad();
  const [pot, setPot] = useState<bigint | null>(null);
  const [st, setSt] = useState<AdminState | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [manage, setManage] = useState(false);
  const [tick, setTick] = useState(0);

  const refresh = () => {
    lp.creatorPot(t.address).then(setPot).catch(() => setPot(null));
    lp.adminState(t.address).then(setSt).catch(() => setSt(null));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(refresh, [t.address, t.trades, tick]);

  const run = async (label: string, fn: () => Promise<string>) => {
    setBusy(true); setMsg(null);
    try {
      const id = await fn();
      setMsg({ ok: true, text: `${label}: sent, confirming…` });
      await lp.waitTx(id);
      setMsg({ ok: true, text: `${label} ✓` });
      setTick((n) => n + 1);
      onChanged();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };

  const cfg = t.feeConfig;
  if (!cfg) return null;
  const holderBps = t.rewards?.holderBps ?? 0;
  const isAdmin = !!address && st?.feeAdmin === address;
  const isPendingAdmin = !!address && st?.pendingAdmin === address;
  const renounced = st !== null && st.feeAdmin === null;
  const burnHeld = !!st && st.manualBurn && !st.inactive && st.burnSince > 0 && Date.now() < st.burnSince + st.burnMaxHoldMs;
  const pendingDue = !!st?.pending && Date.now() >= st.pending.effectiveAt;

  return (
    <Panel title="Creator fees" right={
      st === null ? null : renounced ? <span className="chip">🔒 RENOUNCED</span>
        : st.inactive ? <span className="chip chip-red" title="Wallet share goes to holders and burn until the admin is active again">ADMIN INACTIVE</span>
        : <Link className="chip" to={`/u/${st.feeAdmin}`}>admin {short(st.feeAdmin!)}</Link>
    }>
      <div className="split-bar" style={{ marginBottom: 10 }}>
        {cfg.recipients.map((r, i) => <i key={r.address} style={{ width: r.bps / 100 + '%', background: COLORS[i] }} />)}
        {holderBps > 0 && <i style={{ width: holderBps / 100 + '%', background: '#ffd24a' }} />}
        {cfg.burnBps > 0 && <i style={{ width: cfg.burnBps / 100 + '%', background: '#5c5c68' }} />}
      </div>
      {cfg.recipients.map((r) => (
        <div key={r.address} className="row mono" style={{ justifyContent: 'space-between', fontSize: 12 }}>
          <Link to={`/u/${r.address}`} style={st?.inactive ? { textDecoration: 'line-through' } : undefined}>{short(r.address)}</Link><span>{r.bps / 100}%</span>
        </div>
      ))}
      {holderBps > 0 && <div className="row mono" style={{ justifyContent: 'space-between', fontSize: 12 }}><span>💎 holders ({t.rewards?.rewardToken?.symbol ?? 'TRX'})</span><span>{holderBps / 100}%</span></div>}
      {cfg.burnBps > 0 && <div className="row mono" style={{ justifyContent: 'space-between', fontSize: 12 }}><span>🔥 buyback & burn</span><span>{cfg.burnBps / 100}%</span></div>}
      {st?.inactive && <p className="dim" style={{ fontSize: 11, margin: '6px 0 0' }}>The fee admin has been inactive for {Math.round(st.inactivityMs / 86_400_000) || '30'} days, so the wallet share now goes to holders and burn.</p>}

      {st?.pending && (
        <div className="facet" style={{ padding: 10, marginTop: 10, borderColor: 'var(--red-deep)' }}>
          <div style={{ fontSize: 12, marginBottom: 4 }}><b>Routing change scheduled</b> · {pendingDue ? 'ready to apply' : `takes effect in ${until(st.pending.effectiveAt)}`}</div>
          {st.pending.recipients.map((r) => <div key={r.address} className="row mono" style={{ justifyContent: 'space-between', fontSize: 11 }}><span>{short(r.address)}</span><span>{r.bps / 100}%</span></div>)}
          {st.pending.holderBps > 0 && <div className="row mono" style={{ justifyContent: 'space-between', fontSize: 11 }}><span>💎 holders</span><span>{st.pending.holderBps / 100}%</span></div>}
          {st.pending.burnBps > 0 && <div className="row mono" style={{ justifyContent: 'space-between', fontSize: 11 }}><span>🔥 burn</span><span>{st.pending.burnBps / 100}%</span></div>}
          {pendingDue && <button className="btn btn-sm btn-block" style={{ marginTop: 8 }} disabled={!connected || busy} onClick={() => run('Applied', () => lp.adminCall('applyFeeConfig(address)', t.address))}>Apply now</button>}
        </div>
      )}

      <div className="row mono dim" style={{ justifyContent: 'space-between', fontSize: 12, marginTop: 8 }}>
        <span>Paid out</span><span>{t.creatorFeesPaidTrx.toLocaleString('en-US', { maximumFractionDigits: 2 })} TRX</span>
      </div>
      <div className="row mono" style={{ justifyContent: 'space-between', fontSize: 12 }}>
        <span className="dim">Waiting to be distributed</span><span>{pot === null ? '—' : `${trxStr(pot)} TRX`}</span>
      </div>
      {st && st.burnVault > 0n && (
        <div className="row mono" style={{ justifyContent: 'space-between', fontSize: 12 }}>
          <span className="dim">🔥 Burn vault{burnHeld ? ` · held (max ${until(st.burnSince + st.burnMaxHoldMs)})` : ''}</span><span>{trxStr(st.burnVault)} TRX</span>
        </div>
      )}
      <div className="row" style={{ gap: 6, marginTop: 10 }}>
        <button className="btn btn-sm" style={{ flex: 1 }} disabled={!connected || busy || !pot} title={!pot ? 'Nothing accrued yet — fees build up as people trade' : 'Anyone can do this. Pandex does it automatically once enough has built up.'}
          onClick={() => run('Distributed', () => lp.distributeCreatorFees(t.address))}>Distribute fees</button>
        {st && st.burnVault > 0n && !burnHeld && !(t.complete && !t.migrated) && (
          <button className="btn btn-sm" style={{ flex: 1 }} disabled={!connected || busy} onClick={() => run('Burned', () => lp.adminCall('burnPending(address)', t.address))}>Fire burn</button>
        )}
      </div>

      {isPendingAdmin && (
        <button className="btn btn-red btn-sm btn-block" style={{ marginTop: 10 }} disabled={busy} onClick={() => run('You are now the fee admin', () => lp.adminCall('acceptFeeAdmin(address)', t.address))}>
          Accept fee admin role
        </button>
      )}
      {isAdmin && st && (
        <>
          <button className="btn btn-sm btn-block" style={{ marginTop: 10 }} onClick={() => setManage((m) => !m)}>{manage ? 'Close admin tools' : '⚙ Manage (you are the fee admin)'}</button>
          {manage && <AdminTools token={t} st={st} busy={busy} run={run} />}
        </>
      )}
      {msg && <p className={msg.ok ? 'ok' : 'err'} style={{ fontSize: 12, marginBottom: 0 }}>{msg.text}</p>}
    </Panel>
  );
}

function AdminTools({ token: t, st, busy, run }: { token: Token; st: AdminState; busy: boolean; run: (label: string, fn: () => Promise<string>) => void }) {
  const lp = useLaunchpad();
  const cfg = t.feeConfig!;
  const curHolder = t.rewards?.holderBps ?? 0;
  const [rows, setRows] = useState(cfg.recipients.map((r) => ({ address: r.address, pct: String(r.bps / 100) })));
  const [burnPct, setBurnPct] = useState(String(cfg.burnBps / 100));
  const [holderPct, setHolderPct] = useState(String(curHolder / 100));
  const [handover, setHandover] = useState('');
  const [confirmRenounce, setConfirmRenounce] = useState(false);

  const routing = (): FeeRouting => ({
    recipients: rows.filter((r) => r.address.trim()).map((r) => ({ address: r.address.trim(), bps: Math.round(Number(r.pct) * 100) })),
    burnBps: Math.round(Number(burnPct) * 100),
    holderBps: Math.round(Number(holderPct) * 100),
  });
  const total = rows.reduce((s, r) => s + (Number(r.pct) || 0), 0) + (Number(burnPct) || 0) + (Number(holderPct) || 0);
  const days = Math.max(1, Math.round(st.inactivityMs / 86_400_000));

  return (
    <div style={{ display: 'grid', gap: 14, marginTop: 12 }}>
      <section>
        <div className="label" style={{ marginBottom: 6 }}>Fee routing</div>
        {rows.map((r, i) => (
          <div key={i} className="row" style={{ gap: 6, marginBottom: 6 }}>
            <input className="input mono" style={{ flex: 1, fontSize: 11 }} placeholder="Wallet (T…)" value={r.address} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, address: e.target.value } : x)))} />
            <input className="input mono" style={{ width: 60, fontSize: 11 }} inputMode="decimal" value={r.pct} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, pct: e.target.value } : x)))} aria-label={`Wallet ${i + 1} %`} />
            <button className="btn btn-sm" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remove wallet">✕</button>
          </div>
        ))}
        {rows.length < 3 && <button className="btn btn-sm" onClick={() => setRows([...rows, { address: '', pct: '0' }])}>+ Add wallet (marketing, team…)</button>}
        <div className="row" style={{ gap: 6, marginTop: 6 }}>
          <span className="dim" style={{ flex: 1, fontSize: 12 }}>🔥 Buyback & burn %</span>
          <input className="input mono" style={{ width: 60, fontSize: 11 }} inputMode="decimal" value={burnPct} onChange={(e) => setBurnPct(e.target.value)} aria-label="Burn %" />
        </div>
        {t.rewards && (
          <div className="row" style={{ gap: 6, marginTop: 6 }}>
            <span className="dim" style={{ flex: 1, fontSize: 12 }}>💎 Holders % (can only go up, now {curHolder / 100}%)</span>
            <input className="input mono" style={{ width: 60, fontSize: 11 }} inputMode="decimal" value={holderPct} onChange={(e) => setHolderPct(e.target.value)} aria-label="Holders %" />
          </div>
        )}
        <div className={total === 100 ? 'dim' : 'err'} style={{ fontSize: 11, margin: '6px 0' }}>Total {total}% (must be 100%). Changes go live after a 24-hour public waiting period.</div>
        <div className="row" style={{ gap: 6 }}>
          <button className="btn btn-red btn-sm" style={{ flex: 1 }} disabled={busy || total !== 100} onClick={() => run('Change scheduled', () => lp.proposeFeeConfig(t.address, routing()))}>Schedule change</button>
          {st.pending && <button className="btn btn-sm" disabled={busy} onClick={() => run('Change cancelled', () => lp.adminCall('cancelFeeConfig(address)', t.address))}>Cancel scheduled</button>}
        </div>
      </section>

      <section>
        <div className="label" style={{ marginBottom: 6 }}>Burns</div>
        <label className="row" style={{ gap: 8, fontSize: 12, cursor: 'pointer' }}>
          <input type="checkbox" checked={st.manualBurn} disabled={busy} onChange={(e) => run(e.target.checked ? 'Burns on hold' : 'Burns automatic', () => lp.adminCall('setBurnMode(address,bool)', t.address, [{ type: 'bool', value: e.target.checked }]))} />
          Hold burns and fire them myself (e.g. during momentum). Held burns fire automatically after {Math.max(1, Math.round(st.burnMaxHoldMs / 86_400_000))} days.
        </label>
        <button className="btn btn-sm btn-block" style={{ marginTop: 6 }} disabled={busy || st.burnVault === 0n || (t.complete && !t.migrated)} onClick={() => run('Burned', () => lp.adminCall('burnNow(address,uint256)', t.address, [{ type: 'uint256', value: 0 }]))}>
          🔥 Burn now ({trxStr(st.burnVault)} TRX)
        </button>
      </section>

      <section>
        <div className="label" style={{ marginBottom: 6 }}>Role</div>
        <div className="dim" style={{ fontSize: 11, marginBottom: 6 }}>Last active {new Date(st.lastActive).toLocaleDateString()}. If you do nothing for {days} days, your wallet share goes to holders and burn until you're back.</div>
        <button className="btn btn-sm btn-block" disabled={busy} onClick={() => run("Marked active", () => lp.adminCall('ping(address)', t.address))}>I'm still here</button>
        <div className="row" style={{ gap: 6, marginTop: 6 }}>
          <input className="input mono" style={{ flex: 1, fontSize: 11 }} placeholder="Hand over to wallet (T…)" value={handover} onChange={(e) => setHandover(e.target.value)} />
          <button className="btn btn-sm" disabled={busy || !handover.trim()} onClick={() => run('Handover offered', () => lp.adminCall('transferFeeAdmin(address,address)', t.address, [{ type: 'address', value: handover.trim() }]))}>Offer</button>
        </div>
        {st.pendingAdmin && <div className="dim" style={{ fontSize: 11, marginTop: 4 }}>Offered to {short(st.pendingAdmin)}, waiting for them to accept on this page.</div>}
        {!confirmRenounce
          ? <button className="btn btn-sm btn-block" style={{ marginTop: 6 }} disabled={busy} onClick={() => setConfirmRenounce(true)}>Renounce (freeze routing forever)</button>
          : <button className="btn btn-red btn-sm btn-block" style={{ marginTop: 6 }} disabled={busy} onClick={() => run('Renounced', () => lp.adminCall('renounceFeeAdmin(address)', t.address))}>Yes, renounce for good</button>}
      </section>
    </div>
  );
}
