import { useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { WalletActionButton } from '@tronweb3/tronwallet-adapter-react-ui';
import { useColorMode, useLiveFeed } from '../lib/hooks';
import { short, trx } from '../lib/format';
import { config } from '../config';
import { LangSwitch, t } from '../lib/i18n';
import { Socials } from './Socials';

const BASE = import.meta.env.BASE_URL;

export function Header() {
  const nav = useNavigate();
  const [q, setQ] = useState('');
  useColorMode(); // applies the saved/language default; the switch itself lives on the chart
  return (
    <>
    {config.network !== 'Mainnet' && (
      <div className="testnet-bar" role="note">
        🧪 {t('Pandex is live on the TRON test network (Nile): test coins only, no real money. Mainnet is coming soon.')}{' '}
        <a href="https://x.com/pandexdotmeme" target="_blank" rel="noreferrer noopener">{t('Follow for the launch')} ↗</a>
      </div>
    )}
    <header className="header">
      <div className="header-inner">
        <Link to="/" className="brand" aria-label="Pandex home">
          <img src={`${BASE}panda-head-128.png`} alt="" />
          <b>PANDEX</b>
        </Link>
        <nav className="nav">
          <NavLink to="/" end>{t('Board')}</NavLink>
          <NavLink to="/create">{t('Create')}</NavLink>
          <NavLink to="/swap">{t('Swap')}</NavLink>
          <NavLink to="/docs" className="nav-hide-sm">{t('Docs')}</NavLink>
        </nav>
        <form
          className="search"
          onSubmit={(e) => {
            e.preventDefault();
            const v = q.trim();
            if (/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(v)) nav(`/t/${v}`);
            else nav(`/?q=${encodeURIComponent(v)}`);
          }}
        >
          <span className="dim">⌕</span>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('Search name, ticker or contract')} aria-label="Search tokens" />
        </form>
        <div className="spacer" />
        {config.network !== 'Mainnet' && <span className="chip chip-red nav-hide-sm">{config.network === 'Unknown' ? 'LOCAL' : config.network.toUpperCase()}</span>}
        <span className="nav-hide-sm"><Socials size={17} /></span>
        <LangSwitch />
        <WalletActionButton />
      </div>
      <LiveTicker />
    </header>
    </>
  );
}

function LiveTicker() {
  const events = useLiveFeed();
  const items = events.filter((e) => e.type === 'trade' || e.type === 'token_created').slice(0, 12);
  if (!items.length) return null;
  return (
    <div className="ticker-bar">
      <div className="ticker-track">
        {items.map((e, i) =>
          e.type === 'trade' ? (
            <Link key={i} to={`/t/${e.token}`}>
              <b className={e.isBuy ? 'up' : 'down'}>{e.isBuy ? t('BUY') : t('SELL')}</b> {short(e.trader ?? '')} · {trx(e.trx ?? '0')} TRX
            </Link>
          ) : (
            <Link key={i} to={`/t/${e.token}`}>
              <b className="brand">{t('NEW')}</b> ${e.symbol} · {e.name}
            </Link>
          ),
        )}
      </div>
    </div>
  );
}

export function Footer() {
  return (
    <footer className="footer">
      <div className="footer-inner">
        <div className="footer-top">
          <span className="footer-brand">PANDEX · <span className="brand">{t('RED MEANS UP')}</span></span>
          <nav className="footer-links">
            <Link to="/docs">{t('Docs')}</Link>
            <Link to="/contracts">{t('Contracts')}</Link>
            <Link to="/terms">{t('Terms of Use')}</Link>
          </nav>
          <Socials size={18} />
        </div>
        <div className="footer-note">
          {t('Non-custodial interface on TRON. Tokens can go to zero. Pairing is pricing, not ownership.')}{' '}
          {t('Holder rewards are discretionary and not income. Not available in the US, UK, Canada or sanctioned regions.')}
        </div>
        <div>{t('Charts by')} <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer noopener">TradingView</a></div>
      </div>
    </footer>
  );
}
