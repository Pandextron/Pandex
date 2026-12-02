import { useEffect, useState } from 'react';
import { TronWeb } from 'tronweb';
import { api } from '../lib/api';
import { config } from '../config';
import { useQuery } from '../lib/hooks';
import { short, tronscan } from '../lib/format';
import { t } from '../lib/i18n';
import { useLaunchpad } from '../wallet/launchpad';
import { Copy } from '../components/ui';

interface Facts { feeBps: number; creatorBps: number; createFee: number; migrationFee: number; guardian: string | null; guardianExpiry: number; paused: boolean }

/** Every Pandex contract, what it does, and its live settings read straight from the chain. */
export function Contracts() {
  const cfg = useQuery((s) => api.config(s), [], 0);
  const lp = useLaunchpad();
  const [facts, setFacts] = useState<Facts | null>(null);
  // Older backends do not list contracts: fall back to the site's own launchpad setting.
  const c = cfg.data?.contracts ?? (config.launchpad ? { launchpad: config.launchpad, migrator: null, rewardsVault: null, zap: cfg.data?.zap ?? null } : undefined);

  useEffect(() => {
    const L = c?.launchpad;
    if (!L) return;
    const n = (h: string) => (h ? Number(BigInt('0x' + h)) : 0);
    Promise.all(['feeBps()', 'creatorBps()', 'createFee()', 'migrationFee()', 'guardian()', 'guardianExpiry()', 'isTradingPaused()'].map((f) => lp.read(L, f).catch(() => '')))
      .then(([fee, cr, cf, mf, g, ge, p]) => {
        const ga = g ? TronWeb.address.fromHex('41' + g.slice(-40)) : null;
        setFacts({ feeBps: n(fee), creatorBps: n(cr), createFee: n(cf) / 1e6, migrationFee: n(mf) / 1e6, guardian: ga && ga !== 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb' ? ga : null, guardianExpiry: n(ge) * 1000, paused: n(p) === 1 });
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c?.launchpad]);

  const rows: { name: string; addr?: string | null; what: string }[] = [
    { name: 'Launchpad', addr: c?.launchpad, what: 'Creates every token and runs all bonding curves: buying, selling, creator fees, burns and graduation.' },
    { name: 'Liquidity locker (migrator)', addr: c?.migrator, what: 'Moves a full curve into a SunSwap V3 pool and owns that liquidity forever. It has no function to remove liquidity. Collects pool fees and runs post-graduation buybacks.' },
    { name: 'Rewards vault', addr: c?.rewardsVault, what: 'Converts the holder-rewards share into the reward coin the creator chose (TRX, USDT, SUN, JST, HTX, BTC and others) through the trading router, and sets the automatic payout terms (fee capped at 10%).' },
    { name: 'Trading router', addr: c?.zap, what: 'Lets you pay with or receive TRX, USDT or a pair coin: it swaps on SunSwap (through TRX or USDT) and trades the token in one transaction. After graduation it trades through the locked pool. It can only sell for the wallet that calls it, and holds nothing between transactions.' },
  ];

  return (
    <div className="shell docs" style={{ maxWidth: 960 }}>
      <h1 style={{ font: '700 30px var(--font-display)', letterSpacing: '0.04em', textTransform: 'uppercase', margin: '28px 0 4px' }}>
        <span className="brand">{t('Contracts')}</span>
      </h1>
      <p className="muted" style={{ marginTop: 0 }}>{t('The smart contracts Pandex uses on TRON. Check any address on Tronscan.')}</p>

      <div className="contract-list">
        {rows.map((r) => (
          <section key={r.name} className="facet docs-sec">
            <div className="row" style={{ flexWrap: 'wrap', gap: 8 }}>
              <h2 style={{ margin: 0 }}>{t(r.name)}</h2>
              <div className="spacer" />
              {r.addr ? (
                <>
                  <Copy text={r.addr} label={<span className="mono">{short(r.addr, 8)}</span>} />
                  <a className="chip" href={tronscan(`contract/${r.addr}`)} target="_blank" rel="noreferrer noopener">Tronscan ↗</a>
                </>
              ) : <span className="dim">{t('not configured')}</span>}
            </div>
            <p>{t(r.what)}</p>
          </section>
        ))}
      </div>

      <section className="facet docs-sec">
        <h2>{t('Live settings')}</h2>
        {!facts ? <p className="muted">…</p> : (
          <dl className="kv">
            <dt>{t('Trade fee')}</dt><dd>{facts.feeBps / 100}% ({t('{c}% creator · {p}% Pandex', { c: facts.creatorBps / 100, p: (facts.feeBps - facts.creatorBps) / 100 })})</dd>
            <dt>{t('Launch fee')}</dt><dd>{facts.createFee} TRX</dd>
            <dt>{t('Graduation fee')}</dt><dd>{facts.migrationFee} TRX</dd>
            <dt>{t('Trading')}</dt><dd className={facts.paused ? 'err' : 'ok'}>{facts.paused ? t('Paused') : t('Open')}</dd>
            <dt>{t('Safety pause')}</dt><dd>{facts.guardian && facts.guardianExpiry > Date.now() ? t('available until {d}', { d: new Date(facts.guardianExpiry).toLocaleDateString() }) : t('switched off for good')}</dd>
          </dl>
        )}
        <p className="dim" style={{ fontSize: 12, margin: 0 }}>{t('The safety pause can only stop trading during an attack. It can never move funds, and it ends automatically.')}</p>
      </section>

      {cfg.data && cfg.data.rewardTokens.length > 1 && (
        <section className="facet docs-sec">
          <h2>{t('Reward tokens')}</h2>
          <dl className="kv">
            {cfg.data.rewardTokens.filter((r) => r.address !== 'TRX').map((r) => (
              <span key={r.address} style={{ display: 'contents' }}><dt>{r.symbol}</dt><dd><a href={tronscan(`token20/${r.address}`)} target="_blank" rel="noreferrer noopener" className="mono">{short(r.address, 8)} ↗</a></dd></span>
            ))}
          </dl>
        </section>
      )}
    </div>
  );
}
