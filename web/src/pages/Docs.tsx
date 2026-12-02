import { Link } from 'react-router-dom';
import { t } from '../lib/i18n';

/** How Pandex works, in plain words. Every text goes through t() so the page is also in Chinese. */
const SECTIONS: { id: string; title: string; steps?: string[]; body?: string[] }[] = [
  {
    id: 'create', title: 'Create your token',
    steps: [
      'Connect your TRON wallet (TronLink, TokenPocket and others) and open Create.',
      'Add a name, ticker, image, description and links. The name and ticker cannot be changed later.',
      'Choose where your creator fees go: your wallet, up to two more wallets (e.g. marketing, team), buyback & burn, and holder rewards.',
      'Optionally lock the split forever, and optionally make a first buy in the same transaction so nobody can buy ahead of you.',
      'Sign in with your wallet (a free message), then confirm the launch. Your token page opens a few seconds later.',
    ],
    body: ['Every token has a fixed supply of 1,000,000,000. 800,000,000 are sold on the bonding curve; 200,000,000 go to the SunSwap pool at graduation. There is no presale and no team allocation.'],
  },
  {
    id: 'trade', title: 'Buy and sell',
    body: [
      'Before graduation every token trades against TRX on its bonding curve: each buy raises the price, each sell lowers it. You can always sell back to the curve.',
      'Some tokens are paired with another TRON coin (for example USDT, SUN, JST, HTX or BTC) instead of TRX. Their curve and price are in that coin, and at graduation the pool is TOKEN/coin. You never need to hold the pair coin: pay with TRX or USDT and it is swapped for you.',
      'You can pay with TRX, USDT or the token\'s pair coin, and choose which of them a sale pays you in. Anything other than the curve\'s own coin is swapped on SunSwap in the same transaction (a little more in pool and network fees). The first time you pay with a token, your wallet asks you to approve it.',
      'Set a maximum slippage to protect your trade if the price moves before it confirms. Every trade costs a 1% fee plus the TRON network fee (energy and bandwidth).',
    ],
  },
  {
    id: 'graduation', title: 'Graduation to SunSwap',
    body: [
      'When all 800,000,000 curve tokens are sold, the curve closes. Anyone can then trigger graduation: the TRX raised and 200,000,000 tokens are added to a SunSwap V3 pool.',
      'That liquidity is locked forever: no one, including Pandex and the creator, can remove it. After graduation you keep trading on the token\'s Pandex page (through the locked pool) or on SunSwap, and the chart continues.',
    ],
  },
  {
    id: 'fees', title: 'Fees',
    body: [
      'Each trade costs 1%: 0.5% goes to the token (the creator fees, split the way the creator chose) and 0.5% to Pandex.',
      'Launching costs a flat launch fee, and a small graduation fee is taken from the curve when it moves to SunSwap.',
      'After graduation, the SunSwap pool earns 1% on every swap. The token side of those fees is burned; the TRX side is split between Pandex and the token’s creator fees.',
    ],
  },
  {
    id: 'creator-fees', title: 'Creator fees, burns and holder rewards',
    body: [
      'Creator fees build up on the token and are paid out by anyone pressing "Pay out fees now", or automatically by Pandex once enough has built up.',
      'Buyback & burn buys the token and sends it to a burn address. The fee manager can choose automatic burns or save them up and burn at the right moment; saved burns fire on their own after 7 days. After graduation, burns buy on SunSwap.',
      'Holder rewards are shared between wallets holding at least the minimum amount, in the coin the creator chose (TRX, USDT, SUN, BTC and others, for any pair). Holders can claim at any time; larger amounts are also sent automatically, minus a small network fee. Rewards depend on trading and can be zero; they are not income and not guaranteed.',
    ],
  },
  {
    id: 'manager', title: 'The fee manager',
    body: [
      'The creator starts as the fee manager. The manager can change the wallets and the split, but every change is shown publicly and only goes live after 24 hours.',
      'Burn + holder rewards together can never be lowered: the manager can move between them or give the community more, never take it back.',
      'The manager can hand the role to another wallet (they must accept), or lock the split forever. If the manager does nothing for 30 days, their wallet share goes to holders and burn until they return.',
    ],
  },
  {
    id: 'safety', title: 'Safety',
    body: [
      'Pandex never holds your wallet or keys. Every action is a transaction you approve in your own wallet.',
      'Tokens cannot be sent to other contracts before graduation, so nobody can create a fake pool at a fake price.',
      'During the first 90 days a safety switch can pause trading if an attack is detected. It can never move anyone’s funds, and it switches itself off for good after 90 days.',
      'Memecoins are extremely risky. Prices can go to zero. Only use money you can afford to lose. Pandex is not available in the US, UK, Canada or sanctioned regions.',
    ],
  },
];

export function Docs() {
  return (
    <div className="shell docs" style={{ maxWidth: 860 }}>
      <h1 style={{ font: '700 30px var(--font-display)', letterSpacing: '0.04em', textTransform: 'uppercase', margin: '28px 0 4px' }}>
        {t('How')} <span className="brand">{t('Pandex')}</span> {t('works')}
      </h1>
      <p className="muted" style={{ marginTop: 0 }}>{t('Everything you need to launch, trade and manage a token, in plain words.')}</p>
      <nav className="docs-toc">
        {SECTIONS.map((s, i) => <a key={s.id} href={`#/docs#${s.id}`} onClick={(e) => { e.preventDefault(); document.getElementById(s.id)?.scrollIntoView({ behavior: 'smooth' }); }}>{String(i + 1).padStart(2, '0')} · {t(s.title)}</a>)}
        <Link to="/contracts">{t('Contracts')} →</Link>
      </nav>
      {SECTIONS.map((s, i) => (
        <section key={s.id} id={s.id} className="facet docs-sec">
          <h2><span className="brand">{String(i + 1).padStart(2, '0')}</span> {t(s.title)}</h2>
          {s.steps && <ol>{s.steps.map((x) => <li key={x}>{t(x)}</li>)}</ol>}
          {s.body?.map((x) => <p key={x}>{t(x)}</p>)}
        </section>
      ))}
      <p className="dim" style={{ fontSize: 12 }}>{t('Questions? Read the')} <Link to="/terms" className="brand">{t('Terms of Use')}</Link>.</p>
    </div>
  );
}
