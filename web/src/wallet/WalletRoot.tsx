import { useMemo, type ReactNode } from 'react';
import { WalletProvider } from '@tronweb3/tronwallet-adapter-react-hooks';
import { WalletModalProvider } from '@tronweb3/tronwallet-adapter-react-ui';
import '@tronweb3/tronwallet-adapter-react-ui/style.css';
import {
  TronLinkAdapter,
  OkxWalletAdapter,
  BitKeepAdapter,
  TokenPocketAdapter,
  TrustAdapter,
  BinanceWalletAdapter,
  ImTokenAdapter,
  LedgerAdapter,
  WalletConnectAdapter,
} from '@tronweb3/tronwallet-adapters';
import type { Adapter, WalletError } from '@tronweb3/tronwallet-abstract-adapter';
import { config } from '../config';

/** All supported TRON wallets behind one interface (official TronWallet Adapter). */
export function WalletRoot({ children }: { children: ReactNode }) {
  const adapters = useMemo(() => {
    const list: Adapter[] = [
      new TronLinkAdapter(),
      new OkxWalletAdapter(),
      new BitKeepAdapter(), // Bitget Wallet
      new TokenPocketAdapter(),
      new TrustAdapter(),
      new BinanceWalletAdapter(),
      new ImTokenAdapter(),
      // Ledger ships its own copy of the abstract adapter types; runtime interface is identical.
      new LedgerAdapter({ accountNumber: 1 }) as unknown as Adapter,
    ];
    if (config.walletConnectProjectId) {
      list.push(
        new WalletConnectAdapter({
          network: config.network === 'Unknown' ? 'Nile' : config.network,
          options: {
            projectId: config.walletConnectProjectId,
            metadata: { name: 'Pandex', description: 'Pandex launchpad on TRON', url: window.location.origin, icons: [window.location.origin + '/pandex.png'] },
          },
        }),
      );
    }
    return list;
  }, []);

  const onError = (e: WalletError) => {
    console.warn('[wallet]', e.name, e.message);
  };

  return (
    <WalletProvider adapters={adapters} onError={onError} autoConnect disableAutoConnectOnLoad={false}>
      <WalletModalProvider>{children}</WalletModalProvider>
    </WalletProvider>
  );
}
