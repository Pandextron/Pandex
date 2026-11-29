import { useEffect, useRef } from 'react';
import { createChart, CandlestickSeries, HistogramSeries, ColorType, type IChartApi, type UTCTimestamp } from 'lightweight-charts';
import type { Candle } from '../lib/api';

/** TradingView Lightweight Charts with Pandex colors; respects the red-up / green-up setting. */
export function PriceChart({ candles }: { candles: Candle[] }) {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);

  useEffect(() => {
    if (!el.current) return;
    const css = getComputedStyle(document.documentElement);
    const up = css.getPropertyValue('--up').trim() || '#ff2338';
    const down = css.getPropertyValue('--down').trim() || '#19c37d';
    const resolve = (v: string) => (v.startsWith('var(') ? css.getPropertyValue(v.slice(4, -1)).trim() : v);
    const upC = resolve(up);
    const downC = resolve(down);

    const c = createChart(el.current, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: 'transparent' }, textColor: '#8d8d99', fontFamily: 'JetBrains Mono, monospace', fontSize: 11 },
      grid: { vertLines: { color: 'rgba(255,35,56,0.05)' }, horzLines: { color: 'rgba(255,35,56,0.05)' } },
      rightPriceScale: { borderColor: '#1e1e25' },
      timeScale: { borderColor: '#1e1e25', timeVisible: true, secondsVisible: false },
      crosshair: { vertLine: { color: '#5c5c68' }, horzLine: { color: '#5c5c68' } },
    });
    // Precision follows the price magnitude so the axis stays narrow (e.g. 0.000214 -> 7 decimals).
    const minPrice = Math.min(...candles.map((k) => k.l).filter((v) => v > 0), 1);
    const precision = Math.min(12, Math.max(2, Math.ceil(-Math.log10(minPrice)) + 2));
    const series = c.addSeries(CandlestickSeries, {
      upColor: upC, downColor: downC, borderUpColor: upC, borderDownColor: downC, wickUpColor: upC, wickDownColor: downC,
      priceFormat: { type: 'price', precision, minMove: 10 ** -precision },
    });
    const vol = c.addSeries(HistogramSeries, { priceScaleId: '', priceFormat: { type: 'volume' } });
    vol.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });

    // Defensive: merge same-second candles and sort, the chart library asserts strictly ascending times.
    const merged = new Map<number, Candle>();
    for (const k of candles) {
      const t = Math.floor(k.t / 1000);
      const m = merged.get(t);
      merged.set(t, m ? { t: k.t, o: m.o, h: Math.max(m.h, k.h), l: Math.min(m.l, k.l), c: k.c, v: m.v + k.v } : k);
    }
    const sorted = [...merged.entries()].sort((a, b) => a[0] - b[0]);
    series.setData(sorted.map(([t, k]) => ({ time: t as UTCTimestamp, open: k.o, high: k.h, low: k.l, close: k.c })));
    vol.setData(sorted.map(([t, k]) => ({ time: t as UTCTimestamp, value: k.v, color: k.c >= k.o ? upC + '55' : downC + '55' })));
    c.timeScale().fitContent();
    chart.current = c;
    return () => { c.remove(); chart.current = null; };
  }, [candles]);

  return <div ref={el} className="chart-box" />;
}
