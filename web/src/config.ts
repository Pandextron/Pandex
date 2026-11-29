const env = import.meta.env;

export const config = {
  apiUrl: (env.VITE_API_URL as string | undefined) ?? 'http://127.0.0.1:8787',
  tronNode: (env.VITE_TRON_NODE as string | undefined) ?? 'https://api.trongrid.io',
  launchpad: (env.VITE_LAUNCHPAD as string | undefined) ?? '',
  network: ((env.VITE_NETWORK as string | undefined) ?? 'Mainnet') as 'Mainnet' | 'Nile' | 'Shasta' | 'Unknown',
  walletConnectProjectId: (env.VITE_WC_PROJECT_ID as string | undefined) ?? '',
};
