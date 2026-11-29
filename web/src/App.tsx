import { useState } from 'react';
import { useWallet } from '@tronweb3/tronwallet-adapter-react-hooks';
import { WalletActionButton } from '@tronweb3/tronwallet-adapter-react-ui';
import { useSession } from './wallet/session';
import { useLaunchpad, withSlippage } from './wallet/launchpad';
import { config } from './config';

/**
 * Developer panel to exercise wallet connect, sign-in and trading against the backend.
 * NOT the product UI; the real interface is designed separately.
 */
export default function App() {
  const { address, connected, wallet } = useWallet();
  const { session, signIn, signOut, busy, error } = useSession();
  const { quoteBuy, buy } = useLaunchpad();
  const [token, setToken] = useState('');
  const [amount, setAmount] = useState('10');
  const [log, setLog] = useState<string[]>([]);
  const push = (s: string) => setLog((l) => [s, ...l].slice(0, 20));

  const onBuy = async () => {
    try {
      const q = await quoteBuy(token, Number(amount));
      push(`quote: ${q.tokensOut} tokens (fee ${Number(q.fee) / 1e6} TRX)`);
      const txid = await buy(token, Number(amount), withSlippage(q.tokensOut, 0.02));
      push(`buy sent: ${txid}`);
    } catch (e) {
      push('error: ' + (e instanceof Error ? e.message : String(e)));
    }
  };

  return (
    <main className="dev">
      <header>
        <h1>PANDEX <span>dev panel</span></h1>
        <WalletActionButton />
      </header>

      <section>
        <h2>Wallet</h2>
        <p>Wallet: {wallet?.adapter.name ?? '—'} · Connected: {String(connected)}</p>
        <p className="mono">{address ?? 'not connected'}</p>
        <p>Launchpad: <span className="mono">{config.launchpad || 'not configured'}</span> · Network: {config.network}</p>
      </section>

      <section>
        <h2>Sign in (off-chain, no fee)</h2>
        {session ? (
          <p>Signed in as <span className="mono">{session.address}</span> <button onClick={signOut}>Sign out</button></p>
        ) : (
          <button disabled={!connected || busy} onClick={signIn}>{busy ? 'Waiting for wallet…' : 'Sign in with wallet'}</button>
        )}
        {error && <p className="err">{error}</p>}
      </section>

      <section>
        <h2>Test buy</h2>
        <input placeholder="Token address (T…)" value={token} onChange={(e) => setToken(e.target.value.trim())} />
        <input placeholder="TRX" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <button disabled={!connected || !token} onClick={onBuy}>Quote & buy (2% slippage)</button>
        <ul className="mono">{log.map((l, i) => <li key={i}>{l}</li>)}</ul>
      </section>
    </main>
  );
}
