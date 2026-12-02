import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useWallet } from '@tronweb3/tronwallet-adapter-react-hooks';
import { api } from '../lib/api';
import { useQuery } from '../lib/hooks';
import { short } from '../lib/format';
import { useLaunchpad } from '../wallet/launchpad';
import { useSession } from '../wallet/session';
import { Empty, TokenImage } from '../components/ui';
import { FeeSplit, splitParts } from '../components/FeeSplit';
import { trxStr, until, useAction, useFeeState } from '../components/FeePanel';
import { t } from '../lib/i18n';

/** Fee manager page: where fees go, burns, and the manager role. Only the token's fee manager can act here. */
export function Manage() {
  const { address: token = '' } = useParams();
  const { address } = useWallet();
  const lp = useLaunchpad();
  const tok = useQuery((s) => api.token(token, s), [token], 30_000);
  const { pot, st, reload } = useFeeState(token);
  const { busy, msg, run } = useAction(() => { reload(); tok.reload(); });
  const { session, signIn } = useSession();
  const [labelMsg, setLabelMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const tk = tok.data && 'address' in tok.data ? tok.data : null;
  const cfg = tk?.feeConfig;
  const curHolder = tk?.rewards?.holderBps ?? 0;

  const [rows, setRows] = useState<{ address: string; pct: string; label?: string }[]>([]);
  const [burnPct, setBurnPct] = useState('0');
  const [holderPct, setHolderPct] = useState('0');
  const [handover, setHandover] = useState('');
  const [renounceText, setRenounceText] = useState('');
  useEffect(() => {
    if (!cfg) return;
    setRows(cfg.recipients.map((r) => ({ address: r.address, pct: String(r.bps / 100), label: tok.data?.labels?.[r.address] ?? '' })));
    setBurnPct(String(cfg.burnBps / 100));
    setHolderPct(String(curHolder / 100));
  }, [cfg, curHolder]);

  if (!tk || !cfg) return <div className="shell"><div className="facet" style={{ height: 300, marginTop: 20, opacity: 0.4 }} /></div>;
  const isAdmin = !!address && st?.feeAdmin === address;
  if (st && !isAdmin) {
    return (
      <div className="shell">
        <Empty title={t("Only this token's fee manager can open this page")}>
          {st.feeAdmin ? <>{t('Manager:')} <span className="mono">{short(st.feeAdmin)}</span>. {t('Connect that wallet.')}</> : t('The manager role was renounced.')}<br />
          <Link to={`/t/${token}`} className="brand">{t('← Back to {s}', { s: '$' + tk.symbol })}</Link>
        </Empty>
      </div>
    );
  }

  const pct = (v: string) => Math.round((Number(v) || 0) * 100);
  const draft = { recipients: rows.filter((r) => r.address.trim()).map((r) => ({ address: r.address.trim(), bps: pct(r.pct) })), burnBps: pct(burnPct), holderBps: pct(holderPct) };
  const total = rows.reduce((s, r) => s + (Number(r.pct) || 0), 0) + (Number(burnPct) || 0) + (Number(holderPct) || 0);
  const changed = JSON.stringify(draft) !== JSON.stringify({ recipients: cfg.recipients, burnBps: cfg.burnBps, holderBps: curHolder });
  const days = st ? Math.max(1, Math.round(st.inactivityMs / 86_400_000)) : 30;
  const holdDays = st ? Math.max(1, Math.round(st.burnMaxHoldMs / 86_400_000)) : 7;
  const graduating = tk.complete && !tk.migrated;
  const dec = tk.quote?.decimals ?? 6;
  const u = tk.quote?.symbol ?? 'TRX';

  return (
    <div className="shell manage">
      <div className="row" style={{ gap: 14, margin: '8px 0 18px' }}>
        <TokenImage src={tk.image} alt={tk.name} size="lg" />
        <div>
          <Link to={`/t/${token}`} className="dim" style={{ fontSize: 13 }}>{t('← Back to token')}</Link>
          <h1 style={{ margin: '2px 0 0' }}>{t('Manage {s}', { s: '$' + tk.symbol })}</h1>
          <div className="muted" style={{ fontSize: 14 }}>{t('You are the fee manager. Your token gets 0.5% of every trade; you decide where it goes.')}</div>
        </div>
      </div>
      {msg && <p className={msg.ok ? 'ok' : 'err'} style={{ fontSize: 14 }}>{msg.text}</p>}

      <div className="manage-grid">
        {/* ---------------- where fees go */}
        <section className="facet card-m">
          <h2>1 · {t('Where fees go')}</h2>
          <p className="help">{t('Now:')}</p>
          <FeeSplit parts={splitParts(cfg.recipients, curHolder, cfg.burnBps, { me: address, rewardSymbol: tk.rewards?.rewardToken?.symbol, labels: tk.labels })} />
          {st?.pending && (
            <div className="notice">
              <b>{Date.now() < st.pending.effectiveAt ? t('Already scheduled (live in {d}):', { d: until(st.pending.effectiveAt) }) : t('Already scheduled (ready):')}</b>{' '}
              {splitParts(st.pending.recipients, st.pending.holderBps, st.pending.burnBps).map((p) => `${p.label} ${p.pct}%`).join(' · ')}
              <button className="btn btn-sm" style={{ marginLeft: 8 }} disabled={busy} onClick={() => run(t('Cancelled'), () => lp.adminCall('cancelFeeConfig(address)', token))}>{t('Cancel it')}</button>
            </div>
          )}

          <p className="help" style={{ marginTop: 16 }}>{t('Change to:')}</p>
          {rows.map((r, i) => (
            <div key={i} className="edit-row">
              <span className="swatch" style={{ background: ['#ff2338', '#ff6b7a', '#ffa3ad'][i] }} />
              <input className="input label-in" maxLength={24} placeholder={t('Label, e.g. Marketing')} value={r.label ?? ''} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} aria-label={`Wallet ${i + 1} label`} />
              <input className="input mono" placeholder={t('Wallet address (T…)')} value={r.address} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, address: e.target.value } : x)))} />
              <input className="input mono pct-in" inputMode="decimal" value={r.pct} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, pct: e.target.value } : x)))} aria-label={`Wallet ${i + 1} %`} />
              <span>%</span>
              <button className="btn btn-sm" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Remove wallet">✕</button>
            </div>
          ))}
          {rows.length < 3 && <button className="btn btn-sm" style={{ margin: '4px 0 10px' }} onClick={() => setRows([...rows, { address: '', pct: '0', label: '' }])}>{t('+ Add a wallet (marketing, team…)')}</button>}
          <div className="row" style={{ gap: 8, margin: '0 0 10px', flexWrap: 'wrap' }}>
            <button className="btn btn-sm" disabled={busy} onClick={async () => {
              setLabelMsg(null);
              try {
                const s = session?.token ?? (await signIn());
                if (!s) throw new Error(t('Sign-in was cancelled'));
                await api.saveLabels(s, token, rows.filter((r) => r.address.trim()).map((r) => ({ address: r.address.trim(), label: (r.label ?? '').trim() })));
                setLabelMsg({ ok: true, text: t('Labels saved ✓') });
                tok.reload();
              } catch (e) { setLabelMsg({ ok: false, text: e instanceof Error ? e.message : String(e) }); }
            }}>{t('Save labels')}</button>
            <span className="dim" style={{ fontSize: 12 }}>{t('Labels show next to each wallet and change instantly (no delay, free signature). New wallets can be labelled once their change is scheduled.')}</span>
          </div>
          {labelMsg && <p className={labelMsg.ok ? 'ok' : 'err'}>{labelMsg.text}</p>}
          {tk.rewards && (
            <div className="edit-row">
              <span className="swatch" style={{ background: '#ffd24a' }} />
              <label>{t('Holder rewards')}</label>
              <input className="input mono pct-in" inputMode="decimal" value={holderPct} onChange={(e) => setHolderPct(e.target.value)} aria-label="Holders %" />
              <span>%</span>
            </div>
          )}
          <div className="edit-row">
            <span className="swatch" style={{ background: '#ff8a3d' }} />
            <label>{t('Buyback & burn')}</label>
            <input className="input mono pct-in" inputMode="decimal" value={burnPct} onChange={(e) => setBurnPct(e.target.value)} aria-label="Burn %" />
            <span>%</span>
          </div>
          <p className={total === 100 ? 'help' : 'err'} style={{ fontSize: 14 }}>{t('Total')} {total}%{total === 100 ? ' ✓' : ' ' + t('(must be 100%)')}</p>
          {(() => {
            const minCommunity = (cfg.burnBps + curHolder) / 100;
            const community = (Number(burnPct) || 0) + (Number(holderPct) || 0);
            return (
              <p className={community >= minCommunity ? 'help' : 'err'} style={{ fontSize: 14 }}>
                {t('Burn + holder rewards: {c}% (must stay at least {m}%). You can move it between burn and holders, or give more, but never take it back.', { c: community, m: minCommunity })}
              </p>
            );
          })()}
          <button className="btn btn-red btn-block" disabled={busy || total !== 100 || !changed || (Number(burnPct) || 0) + (Number(holderPct) || 0) < (cfg.burnBps + curHolder) / 100} onClick={() => run(t('Change scheduled'), () => lp.proposeFeeConfig(token, draft))}>{t('Save change')}</button>
          <p className="help">{t('To protect holders, changes are shown publicly and go live after 24 hours.')}</p>
        </section>

        {/* ---------------- burns */}
        <section className="facet card-m">
          <h2>2 · {t('Burns')}</h2>
          <p className="help">{t('When fees are paid out, the burn share buys your token and burns it. Choose when that happens:')}</p>
          <label className={'choice' + (st && !st.manualBurn ? ' on' : '')}>
            <input type="radio" name="burnmode" checked={!!st && !st.manualBurn} disabled={busy || !st} onChange={() => run(t('Burns are automatic'), () => lp.adminCall('setBurnMode(address,bool)', token, [{ type: 'bool', value: false }]))} />
            <span><b>{t('Automatic')}</b><br />{t('Burn every time fees are paid out.')}</span>
          </label>
          <label className={'choice' + (st?.manualBurn ? ' on' : '')}>
            <input type="radio" name="burnmode" checked={!!st?.manualBurn} disabled={busy || !st} onChange={() => run(t('Burns are saved up'), () => lp.adminCall('setBurnMode(address,bool)', token, [{ type: 'bool', value: true }]))} />
            <span><b>{t('Save up, burn when I choose')}</b><br />{t('Fire a bigger burn at the right moment, e.g. during momentum. Saved burns fire on their own after {d} days.', { d: holdDays })}</span>
          </label>
          <div className="big-stat">
            <small>{t('Saved for burning')}</small>
            <b className="mono">{st ? trxStr(st.burnVault, dec) : '—'} {u}</b>
            {st && st.burnVault > 0n && st.burnSince > 0 && st.manualBurn && <small>{t('fires on its own in {d}', { d: until(st.burnSince + st.burnMaxHoldMs) })}</small>}
          </div>
          <button className="btn btn-red btn-block" disabled={busy || !st || st.burnVault === 0n || graduating} onClick={() => run(t('Burned'), () => lp.adminCall('burnNow(address,uint256)', token, [{ type: 'uint256', value: 0 }]))}>
            🔥 {t('Burn {n} {u} now', { n: st ? trxStr(st.burnVault, dec) : '', u })}
          </button>
          {graduating && <p className="help">{t('The curve is full: burns continue on SunSwap after graduation.')}</p>}
          <p className="help">{t('Fees waiting to be paid out:')} {pot === null ? '—' : `${trxStr(pot, dec)} ${u}`}. <button className="link" disabled={busy || !pot} onClick={() => run(t('Paid out'), () => lp.distributeCreatorFees(token))}>{t('Pay out now')}</button></p>
        </section>

        {/* ---------------- role */}
        <section className="facet card-m">
          <h2>3 · {t('Manager role')}</h2>
          <div className="big-stat">
            <small>{t('Last active')}</small>
            <b>{st ? new Date(st.lastActive).toLocaleDateString() : '—'}</b>
          </div>
          <p className="help">{t('If you do nothing here for {d} days, your wallet share goes to holders and burn until you come back. Any action counts, or press:', { d: days })}</p>
          <button className="btn btn-block" disabled={busy} onClick={() => run(t("You're marked active"), () => lp.adminCall('ping(address)', token))}>{t("I'm still here")}</button>

          <h3>{t('Hand over to a new team')}</h3>
          <p className="help">{t('They become the manager after they accept on the token page.')}</p>
          <div className="edit-row">
            <input className="input mono" placeholder={t('New manager wallet (T…)')} value={handover} onChange={(e) => setHandover(e.target.value)} />
            <button className="btn" disabled={busy || !handover.trim()} onClick={() => run(t('Handover offered'), () => lp.adminCall('transferFeeAdmin(address,address)', token, [{ type: 'address', value: handover.trim() }]))}>{t('Offer')}</button>
          </div>
          {st?.pendingAdmin && <p className="help">{t('Offered to {a}, waiting for them to accept.', { a: short(st.pendingAdmin) })}</p>}

          <div className="danger">
            <h3>{t('Lock forever')}</h3>
            <p className="help">{t('Freeze the current split forever. Nobody, including you, can change it again. Holders often see this as a trust signal.')}</p>
            <input className="input" placeholder={t('Type RENOUNCE to confirm')} value={renounceText} onChange={(e) => setRenounceText(e.target.value)} />
            <button className="btn btn-block" style={{ marginTop: 8 }} disabled={busy || renounceText !== 'RENOUNCE'} onClick={() => run(t('Locked'), () => lp.adminCall('renounceFeeAdmin(address)', token))}>{t('Lock the split forever')}</button>
          </div>
        </section>
      </div>
    </div>
  );
}
