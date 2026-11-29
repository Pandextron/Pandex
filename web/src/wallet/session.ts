import { useCallback, useEffect, useState } from 'react';
import { useWallet } from '@tronweb3/tronwallet-adapter-react-hooks';
import { config } from '../config';

const KEY = 'pandex.session';

interface Session {
  token: string;
  address: string;
  expiresAt: number;
}

function load(): Session | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    const s = raw ? (JSON.parse(raw) as Session) : null;
    return s && s.expiresAt > Date.now() ? s : null;
  } catch {
    return null;
  }
}

function save(s: Session | null) {
  try {
    if (s) sessionStorage.setItem(KEY, JSON.stringify(s));
    else sessionStorage.removeItem(KEY);
  } catch {
    /* storage unavailable: session stays in memory only */
  }
}

/**
 * Sign in with TRON: backend issues a one-time message, the wallet signs it (no transaction, no fee),
 * backend verifies and returns a short-lived session token. Needed only for off-chain actions
 * (uploading token metadata, reporting). Trading never needs it.
 */
export function useSession() {
  const { address, connected, signMessage } = useWallet();
  const [session, setSession] = useState<Session | null>(() => load());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Drop the session when the wallet disconnects or switches account.
  useEffect(() => {
    if (session && (!connected || session.address !== address)) {
      setSession(null);
      save(null);
    }
  }, [connected, address, session]);

  const signIn = useCallback(async (): Promise<string | null> => {
    if (!address) return null;
    setBusy(true);
    setError(null);
    try {
      const n = await post<{ nonce: string; message: string }>('/auth/nonce', { address });
      const signature = await signMessage(n.message);
      const v = await post<{ token: string; expiresIn: number }>('/auth/verify', { address, nonce: n.nonce, signature });
      const s = { token: v.token, address, expiresAt: Date.now() + v.expiresIn * 1000 };
      setSession(s);
      save(s);
      return s.token;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    } finally {
      setBusy(false);
    }
  }, [address, signMessage]);

  const signOut = useCallback(() => {
    setSession(null);
    save(null);
  }, []);

  return { session, signIn, signOut, busy, error };
}

async function post<T>(path: string, body: unknown): Promise<T> {
  const r = await fetch(config.apiUrl + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? `HTTP ${r.status}`);
  return j as T;
}
