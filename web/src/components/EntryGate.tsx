import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { t } from '../lib/i18n';

const KEY = 'pandex.terms.v1';
const BASE = import.meta.env.BASE_URL;

function accepted(): boolean {
  try { return localStorage.getItem(KEY) === 'yes'; } catch { return false; }
}

/**
 * First-visit gate: the visitor confirms they are not in a restricted region and accepts the Terms.
 * Read-only browsing of the Terms page is always allowed.
 */
export function EntryGate({ children }: { children: ReactNode }) {
  const [ok, setOk] = useState(accepted);
  const [a, setA] = useState(false);
  const [b, setB] = useState(false);
  const onTerms = typeof window !== 'undefined' && window.location.hash.startsWith('#/terms');
  if (ok || onTerms) return <>{children}</>;
  return (
    <>
      {children}
      <div role="dialog" aria-modal="true" style={{ position: 'fixed', inset: 0, zIndex: 100, background: 'rgba(5,5,6,0.88)', backdropFilter: 'blur(6px)', display: 'grid', placeItems: 'center', padding: 16 }}>
        <div className="facet panel" style={{ maxWidth: 460, width: '100%', padding: 24 }}>
          <img src={`${BASE}panda-head-128.png`} alt="" style={{ width: 56, marginBottom: 10, filter: 'drop-shadow(0 0 12px var(--red-glow))' }} />
          <h2 style={{ font: '700 22px var(--font-display)', letterSpacing: '0.08em', margin: '0 0 6px' }}>{t('BEFORE YOU ENTER')}</h2>
          <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>{t('Pandex is a non-custodial interface for speculative memecoins on TRON. Tokens can go to zero.')}</p>
          <label className="row" style={{ alignItems: 'flex-start', gap: 10, fontSize: 13, margin: '14px 0', cursor: 'pointer' }}>
            <input type="checkbox" checked={a} onChange={(e) => setA(e.target.checked)} style={{ accentColor: 'var(--red)', marginTop: 3 }} />
            <span>{t('I am not a resident of, located in, or accessing from the United States, the United Kingdom, Canada, or a sanctioned country or region.')}</span>
          </label>
          <label className="row" style={{ alignItems: 'flex-start', gap: 10, fontSize: 13, margin: '14px 0', cursor: 'pointer' }}>
            <input type="checkbox" checked={b} onChange={(e) => setB(e.target.checked)} style={{ accentColor: 'var(--red)', marginTop: 3 }} />
            <span>{t('I have read and accept the')} <Link to="/terms" className="brand">{t('Terms of Use')}</Link>{t(', including that holder rewards are discretionary, not guaranteed, and not income or a return on investment.')}</span>
          </label>
          <button className="btn btn-red btn-block" disabled={!a || !b} onClick={() => { try { localStorage.setItem(KEY, 'yes'); } catch { /* session only */ } setOk(true); }}>
            {t('Enter Pandex')}
          </button>
        </div>
      </div>
    </>
  );
}
