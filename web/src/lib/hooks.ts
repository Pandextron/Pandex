import { getLang } from './i18n';
import { useCallback, useEffect, useRef, useState } from 'react';
import { config } from '../config';

/** Fetch with abort + refresh; keeps the previous data while reloading. */
export function useQuery<T>(fn: (s: AbortSignal) => Promise<T>, deps: unknown[], refreshMs?: number) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    const ac = new AbortController();
    setLoading(true);
    fn(ac.signal)
      .then((d) => { if (ac.signal.aborted) return; setData(d); setError(null); })
      .catch((e) => { if (!ac.signal.aborted) setError(e instanceof Error ? e.message : String(e)); })
      .finally(() => { if (!ac.signal.aborted) setLoading(false); });
    return () => ac.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);

  useEffect(() => {
    if (!refreshMs) return;
    const id = setInterval(reload, refreshMs);
    return () => clearInterval(id);
  }, [refreshMs, reload]);

  return { data, error, loading, reload };
}

export interface LiveEvent {
  type: 'trade' | 'token_created' | 'curve_complete' | 'migrated' | 'buyback_burn';
  token: string;
  trader?: string;
  isBuy?: boolean;
  trx?: string;
  name?: string;
  symbol?: string;
  ts: number;
}

/** Live feed from the backend WebSocket with automatic reconnect. */
export function useLiveFeed(onEvent?: (e: LiveEvent) => void) {
  const [events, setEvents] = useState<LiveEvent[]>([]);
  const cb = useRef(onEvent);
  cb.current = onEvent;

  useEffect(() => {
    let ws: WebSocket | null = null;
    let stop = false;
    let retry = 1000;
    const connect = () => {
      if (stop) return;
      try {
        ws = new WebSocket(config.apiUrl.replace(/^http/, 'ws') + '/ws');
      } catch {
        return;
      }
      ws.onopen = () => { retry = 1000; };
      ws.onmessage = (m) => {
        try {
          const e = JSON.parse(String(m.data)) as LiveEvent;
          setEvents((l) => [e, ...l].slice(0, 30));
          cb.current?.(e);
        } catch { /* ignore malformed */ }
      };
      ws.onclose = () => {
        if (!stop) setTimeout(connect, (retry = Math.min(retry * 2, 15000)));
      };
    };
    connect();
    return () => { stop = true; ws?.close(); };
  }, []);

  return events;
}

/** "Red means up" (CN) or green-up (global) color convention, remembered per browser. */
export function useColorMode() {
  // Default follows the language (Chinese: red = up, otherwise green = up) until the visitor picks one.
  const [mode, setMode] = useState<'cn' | 'global'>(() => {
    try {
      const saved = localStorage.getItem('pandex.colors.v2') as 'cn' | 'global' | null;
      if (saved) return saved;
    } catch { /* storage unavailable */ }
    return getLang() === 'zh' ? 'cn' : 'global';
  });
  useEffect(() => { document.documentElement.dataset.colors = mode; }, [mode]);
  const toggle = () => {
    const next = mode === 'cn' ? 'global' : 'cn';
    try { localStorage.setItem('pandex.colors.v2', next); } catch { /* ignore */ }
    document.documentElement.dataset.colors = next; // before children re-read the CSS colors
    setMode(next);
  };
  return { mode, toggle };
}
