import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useWallet } from '@tronweb3/tronwallet-adapter-react-hooks';
import type { Token } from '../lib/api';
import { useLaunchpad, type AdminState } from '../wallet/launchpad';
import { short } from '../lib/format';
import { Panel } from './ui';
import { FeeSplit, splitParts } from './FeeSplit';
import { t } from '../lib/i18n';

export const trxStr = (sun: bigint | number, decimals = 6) => (Number(sun) / 10 ** decimals).toLocaleString('en-US', { maximumFractionDigits: 4 });

export function until(ms: number) {
  const s = Math.max(0, Math.round((ms - Date.now()) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.ceil(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.ceil(s / 86400)} days`;
}

/** Shared loader for the token page panel and the manage page. */
export function useFeeState(token: string, deps: unknown[] = []) {
  const lp = useLaunchpad();
  const [pot, setPot] = useState<bigint | null>(null);
  const [st, setSt] = useState<AdminState | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    lp.creatorPot(token).then(setPot).catch(() => setPot(null));
    lp.adminState(token).then(setSt).catch(() => setSt(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, tick, ...deps]);
  return { pot, st, reload: () => setTick((n) => n + 1) };
}

/** Run a wallet action with progress text. */
export function useAction(onDone: () => void) {
  const lp = useLaunchpad();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const run = async (label: string, fn: () => Promise<string>) => {
    setBusy(true); setMsg(null);
    try {
      const id = await fn();
      setMsg({ ok: true, text: t('{label}: sent, confirming…', { label }) });
      await lp.waitTx(id);
      setMsg({ ok: true, text: `${label} ✓` });
      onDone();
    } catch (e) {
      setMsg({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  };
  return { busy, msg, run };
}

/** Token page side panel: where creator fees go and what is waiting. Admin tools live on /t/:address/manage. */
export function FeePanel({ token: tk, onChanged }: { token: Token; onChanged: () => void }) {
  const { address, connected } = useWallet();
  const lp = useLaunchpad();
  const { pot, st, reload } = useFeeState(tk.address, [tk.trades]);
  const { busy, msg, run } = useAction(() => { reload(); onChanged(); });

  const cfg = tk.feeConfig;
  if (!cfg) return null;
  const dec = tk.quote?.decimals ?? 6;
  const u = tk.quote?.symbol ?? 'TRX';
  const isAdmin = !!address && st?.feeAdmin === address;
  const isPendingAdmin = !!address && st?.pendingAdmin === address;
  const renounced = st !== null && st.feeAdmin === null;
  const burnHeld = !!st && st.manualBurn && !st.inactive && st.burnSince > 0 && Date.now() < st.burnSince + st.burnMaxHoldMs;
  const pendingDue = !!st?.pending && Date.now() >= st.pending.effectiveAt;
  const parts = splitParts(cfg.recipients, tk.rewards?.holderBps ?? 0, cfg.burnBps, { me: address, creator: tk.creator, rewardSymbol: tk.rewards?.rewardToken?.symbol, inactive: st?.inactive, labels: tk.labels });

  return (
    <Panel title={t('Creator fees')} right={<span className="chip">{t('0.5% of every trade')}</span>}>
      <FeeSplit parts={parts} />

      {st && (
        <div className="fee-status">
          {renounced ? t('🔒 Renounced: this split can never change.')
            : st.inactive ? t('⚠ Admin inactive for 30+ days: wallet shares go to holders and burn until they return.')
            : <>{t('Managed by')} <Link to={`/u/${st.feeAdmin}`} className="mono">{short(st.feeAdmin!)}</Link>{isAdmin ? t(' (you)') : ''}</>}
        </div>
      )}

      {st?.pending && (
        <div className="notice">
          <b>{pendingDue ? t('New split ready:') : t('New split in {d}:', { d: until(st.pending.effectiveAt) })}</b>{' '}
          {splitParts(st.pending.recipients, st.pending.holderBps, st.pending.burnBps, { labels: tk.labels }).map((p) => `${p.label} ${p.pct}%`).join(' · ')}
          {pendingDue && <button className="btn btn-sm" style={{ marginLeft: 8 }} disabled={!connected || busy} onClick={() => run(t('Applied'), () => lp.adminCall('applyFeeConfig(address)', tk.address))}>{t('Apply')}</button>}
        </div>
      )}

      <dl className="kv">
        <dt>{t('Waiting to be paid out')}</dt><dd>{pot === null ? '—' : `${trxStr(pot, dec)} ${u}`}</dd>
        <dt>{t('Paid to wallets so far')}</dt><dd>{tk.creatorFeesPaidTrx.toLocaleString('en-US', { maximumFractionDigits: 2 })} TRX</dd>
        {st && st.burnVault > 0n && <><dt>{t('Saved for burning')}{burnHeld ? t(' (fires in ≤ {d})', { d: until(st.burnSince + st.burnMaxHoldMs) }) : ''}</dt><dd>{trxStr(st.burnVault, dec)} {u}</dd></>}
      </dl>

      <button className="btn btn-block" disabled={!connected || busy || !pot} title={!pot ? t('Nothing waiting yet: fees build up as people trade') : t('Anyone can press this. Pandex also does it automatically.')}
        onClick={() => run(t('Paid out'), () => lp.distributeCreatorFees(tk.address))}>{t('Pay out fees now')}</button>
      {st && st.burnVault > 0n && !burnHeld && !(tk.complete && !tk.migrated) && (
        <button className="btn btn-block" style={{ marginTop: 8 }} disabled={!connected || busy} onClick={() => run(t('Burned'), () => lp.adminCall('burnPending(address)', tk.address))}>🔥 {t('Burn saved {u} now', { u })}</button>
      )}
      {isPendingAdmin && (
        <button className="btn btn-red btn-block" style={{ marginTop: 8 }} disabled={busy} onClick={() => run(t('You now manage this token'), () => lp.adminCall('acceptFeeAdmin(address)', tk.address))}>
          {t("Accept: become this token's fee manager")}
        </button>
      )}
      {isAdmin && <Link className="btn btn-red btn-block" style={{ marginTop: 8 }} to={`/t/${tk.address}/manage`}>{t('Manage fees & burns →')}</Link>}
      {msg && <p className={msg.ok ? 'ok' : 'err'}>{msg.text}</p>}
    </Panel>
  );
}
