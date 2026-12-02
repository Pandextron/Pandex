import { useState, type ReactNode } from 'react';
import { t, getLang } from '../lib/i18n';
import { TermsZh } from './TermsZh';

const UPDATED = 'December 2, 2026';

function S({ n, title, children }: { n: number; title: string; children: ReactNode }) {
  return (
    <section style={{ marginTop: 22 }}>
      <h2 style={{ font: '600 16px var(--font-display)', letterSpacing: '0.06em', textTransform: 'uppercase', margin: '0 0 8px' }}>
        <span className="brand">{n}.</span> {title}
      </h2>
      <div className="muted" style={{ lineHeight: 1.65 }}>{children}</div>
    </section>
  );
}

/**
 * Terms of Use. Plain-language, written for Pandex. Review with counsel before mainnet.
 */
export function Terms() {
  const [english, setEnglish] = useState(false);
  if (getLang() === 'zh' && !english) return <TermsZh updated={UPDATED} onEnglish={() => setEnglish(true)} />;
  return (
    <div className="shell" style={{ maxWidth: 820 }}>
      <h1 style={{ font: '700 30px var(--font-display)', letterSpacing: '0.04em', textTransform: 'uppercase', margin: '28px 0 4px' }}>
        Terms of <span className="brand">Use</span>
      </h1>
      {getLang() === 'zh' && (
        <p className="notice" style={{ fontSize: 14 }}>{t('These Terms are provided in English. The English version is the binding version.')}</p>
      )}
      <p className="dim mono" style={{ marginTop: 0 }}>Last updated {UPDATED}</p>

      <S n={1} title="What Pandex is">
        Pandex is a non-custodial software interface for creating and trading tokens on the TRON blockchain through
        public smart contracts. Pandex does not hold your keys, your TRX or your tokens. You sign every transaction in
        your own wallet. Pandex is not a broker, dealer, exchange, bank, investment adviser or registered offering of
        any kind, and does not issue, sponsor or endorse any token created through the interface.
      </S>

      <S n={2} title="Not advice, no offer">
        Nothing on Pandex is investment, financial, legal or tax advice, or an offer or solicitation to buy or sell any
        security, derivative or other financial product. Tokens launched here are created by their creators, not by Pandex.
        Do your own research.
      </S>

      <S n={3} title="Tokens can go to zero">
        Memecoins are speculative and can lose all value, never complete their bonding curve, have no buyers, or be
        abandoned. Prices move fast. You can lose everything you spend, including network fees. Past market caps,
        volumes or reward amounts say nothing about the future.
      </S>

      <S n={4} title="Holder rewards">
        Some tokens are created with a "holder rewards" setting. This is an automated, on-chain routing of a share of
        that token's creator fees to wallets holding at least a minimum balance, which holders may claim. Holder rewards:
        <ul>
          <li>are <b>discretionary features chosen by the token's creator</b>, not obligations of Pandex or anyone else;</li>
          <li>depend entirely on trading activity and may be zero, small, delayed, or stop at any time;</li>
          <li>are <b>not interest, yield, dividends, profit sharing or a return on investment</b>, and create no ownership,
            membership, debt or other claim against Pandex, the creator, the token, or any person;</li>
          <li>may be paid in TRX or another token converted through third-party pools, at market prices that may be unfavourable;</li>
          <li>cost a network fee to claim, which may exceed the amount claimable; amounts above a published minimum may also be
            sent automatically by anyone running the payout, minus a small fee that covers the network cost.</li>
        </ul>
        Do not buy any token in the expectation of rewards. Creators may not describe rewards as income, yield, returns,
        dividends or guaranteed in any way; doing so violates these Terms and may lead to the token being hidden from the interface.
      </S>

      <S n={5} title="Pairing is pricing, not ownership">
        A token's name, ticker, image or the asset it is priced against does not give you ownership of, or any right in,
        any company, stock, commodity, person or brand. Tokens referencing third parties are not affiliated with or endorsed by them.
      </S>

      <S n={6} title="Who may use Pandex">
        You must be at least 18 and legally able to accept these Terms. You may not use Pandex if you are a citizen or
        resident of, located in, or accessing from <b>the United States, the United Kingdom or Canada</b>; any country or
        region subject to comprehensive sanctions (including Cuba, Iran, North Korea, Syria, and the Crimea, Donetsk,
        Luhansk and Zaporizhzhia regions); or if you are on any sanctions list. You are responsible for knowing whether
        using Pandex is legal where you are. Using a VPN or other means to get around these restrictions is prohibited.
      </S>

      <S n={7} title="Prohibited use">
        No fraud, market manipulation, wash trading, impersonation, stolen artwork, illegal content, sanctions evasion,
        money laundering, or misleading claims (including promises of profit, income or rewards). Pandex may hide any token
        or content from the interface at its discretion. Pandex cannot delete, freeze or change anything on the blockchain.
      </S>

      <S n={8} title="Fees">
        Trades on the bonding curve pay a 1% fee (split between the creator's chosen routing and the protocol). Launching
        and graduation carry flat fees shown in the interface. Network (energy/bandwidth) fees are paid to the TRON network,
        not to Pandex. Fees are not refundable.
      </S>

      <S n={9} title="Smart contracts and third parties">
        Pandex relies on smart contracts, the TRON network, SunSwap, wallets, RPC providers and other third parties it does
        not control. Software can have bugs. Liquidity locked at graduation cannot be withdrawn by anyone, including Pandex.
        Transactions you sign are final. During an initial period of about 90 days after deployment, a safety function can pause
        trading, launches, graduation and burns if an attack is suspected; it cannot move, freeze or redirect anyone's funds and
        ends permanently when that period is over.
      </S>

      <S n={10} title="Fee managers">
        Each token's creator starts as its fee manager and may, through the smart contracts, change where creator fees go
        (with a public 24-hour delay), hand the role to another wallet, or lock the split forever. The combined burn and holder
        share can never be lowered. If a fee manager is inactive for 30 days, their wallet share is redirected to holders and burn
        until they act again. Fee managers act on their own behalf; Pandex does not control or supervise them. Wallet labels such as
        "Marketing" are written by fee managers and are not verified.
      </S>

      <S n={11} title="No warranty, limitation of liability">
        Pandex is provided "as is" and "as available", without warranties of any kind. To the maximum extent permitted by law,
        Pandex and its contributors are not liable for any loss, including lost funds, failed transactions, missed rewards,
        price movements, bugs, hacks or third-party failures. Where liability cannot be excluded, it is limited to USD 100.
      </S>

      <S n={12} title="Disputes">
        Any dispute must be brought individually, not as a plaintiff or class member in any class, collective or
        representative action, and will be resolved by confidential binding arbitration. You waive any right to a jury trial.
      </S>

      <S n={13} title="Changes">
        These Terms may change at any time. Continuing to use Pandex after a change means you accept it.
      </S>
    </div>
  );
}
