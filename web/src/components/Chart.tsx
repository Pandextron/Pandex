import { useEffect, useRef, useState } from 'react';
import {
  createChart, CandlestickSeries, HistogramSeries, ColorType, CrosshairMode, LineStyle,
  type IChartApi, type ISeriesApi, type UTCTimestamp, type MouseEventParams,
} from 'lightweight-charts';
import type { Candle } from '../lib/api';
import { tinyPrice } from '../lib/format';

const SUPPLY = 1e9; // fixed supply, so market cap = price × 1B
const MAX_BARS = 2000;

export type ChartMode = 'price' | 'mcap';
export type ChartUnit = 'TRX' | 'USD';

/** Compact axis label: tiny prices with subscript zeros, big numbers as K/M/B. */
function fmt(v: number, unit: ChartUnit): string {
  const p = unit === 'USD' ? '$' : '';
  const a = Math.abs(v);
  if (a >= 1e9) return p + (v / 1e9).toFixed(2) + 'B';
  if (a >= 1e6) return p + (v / 1e6).toFixed(2) + 'M';
  if (a >= 1e4) return p + (v / 1e3).toFixed(1) + 'K';
  if (a >= 1) return p + v.toFixed(2);
  return p + tinyPrice(v);
}

/**
 * Continuous candles: every bar opens at the previous close and empty buckets are filled
 * with flat bars up to now, so a quiet token reads as a line instead of scattered blocks.
 */
function shape(candles: Candle[], stepMs: number, k: number) {
  const byT = new Map<number, Candle>();
  for (const c of candles) {
    const t = Math.floor(c.t / stepMs) * stepMs;
    const m = byT.get(t);
    byT.set(t, m ? { t, o: m.o, h: Math.max(m.h, c.h), l: Math.min(m.l, c.l), c: c.c, v: m.v + c.v } : { ...c, t });
  }
  const keys = [...byT.keys()].sort((a, b) => a - b);
  if (!keys.length) return [];
  const end = Math.max(keys[keys.length - 1], Math.floor(Date.now() / stepMs) * stepMs);
  const start = Math.max(keys[0], end - (MAX_BARS - 1) * stepMs);
  // carry the last close from before the window
  let prev: number | null = null;
  for (const t of keys) { if (t < start) prev = byT.get(t)!.c; else break; }
  const out: { t: number; o: number; h: number; l: number; c: number; v: number }[] = [];
  for (let t = start; t <= end; t += stepMs) {
    const c = byT.get(t);
    if (c) {
      const o = prev ?? c.o;
      out.push({ t, o: o * k, h: Math.max(c.h, o) * k, l: Math.min(c.l, o) * k, c: c.c * k, v: c.v });
      prev = c.c;
    } else if (prev !== null) {
      out.push({ t, o: prev * k, h: prev * k, l: prev * k, c: prev * k, v: 0 });
    }
  }
  return out;
}

interface Props {
  candles: Candle[];
  stepMs: number;
  mode: ChartMode;
  unit: ChartUnit;
  trxUsd: number;
}

export function PriceChart({ candles, stepMs, mode, unit, trxUsd }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const series = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const vol = useRef<ISeriesApi<'Histogram'> | null>(null);
  const colors = useRef({ up: '#ff2338', down: '#19c37d' });
  const fitted = useRef('');
  const [legend, setLegend] = useState<{ o: number; h: number; l: number; c: number; v: number } | null>(null);
  const last = useRef<typeof legend>(null);
  const unitRef = useRef(unit);
  unitRef.current = unit;

  // Create the chart once; data updates below never rebuild it (keeps zoom and avoids flicker).
  useEffect(() => {
    if (!el.current) return;
    const css = getComputedStyle(document.documentElement);
    const read = (name: string, fb: string) => {
      let v = css.getPropertyValue(name).trim();
      if (v.startsWith('var(')) v = css.getPropertyValue(v.slice(4, -1)).trim();
      return v || fb;
    };
    colors.current = { up: read('--up', '#ff2338'), down: read('--down', '#19c37d') };
    const { up, down } = colors.current;

    const c = createChart(el.current, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: '#7c7c88', fontFamily: 'JetBrains Mono, monospace', fontSize: 11,
        attributionLogo: false, // credited in the site footer instead
      },
      grid: { vertLines: { color: 'rgba(255,255,255,0.03)' }, horzLines: { color: 'rgba(255,255,255,0.04)' } },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.12, bottom: 0.22 } },
      timeScale: { borderVisible: false, timeVisible: true, secondsVisible: false, barSpacing: 9, minBarSpacing: 2, rightOffset: 4 },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: '#3a3a44', style: LineStyle.Dashed, labelBackgroundColor: '#1b1b22' },
        horzLine: { color: '#3a3a44', style: LineStyle.Dashed, labelBackgroundColor: '#1b1b22' },
      },
      localization: { priceFormatter: (v: number) => fmt(v, unitRef.current) },
      handleScale: { axisPressedMouseMove: { time: true, price: true } },
    });
    series.current = c.addSeries(CandlestickSeries, {
      upColor: up, downColor: down, borderVisible: false, wickUpColor: up, wickDownColor: down,
      priceFormat: { type: 'custom', minMove: 1e-15, formatter: (v: number) => fmt(v, unitRef.current) },
      priceLineStyle: LineStyle.Dotted,
    });
    vol.current = c.addSeries(HistogramSeries, { priceScaleId: 'vol', priceFormat: { type: 'volume' }, lastValueVisible: false, priceLineVisible: false });
    c.priceScale('vol').applyOptions({ scaleMargins: { top: 0.84, bottom: 0 } });

    c.subscribeCrosshairMove((p: MouseEventParams) => {
      const d = p.time && series.current ? p.seriesData.get(series.current) as { open: number; high: number; low: number; close: number } | undefined : undefined;
      const v = p.time && vol.current ? (p.seriesData.get(vol.current) as { value: number } | undefined)?.value ?? 0 : 0;
      setLegend(d ? { o: d.open, h: d.high, l: d.low, c: d.close, v } : last.current);
    });
    chart.current = c;
    return () => { c.remove(); chart.current = null; series.current = null; vol.current = null; };
  }, []);

  useEffect(() => {
    if (!series.current || !vol.current || !chart.current) return;
    const k = (mode === 'mcap' ? SUPPLY : 1) * (unit === 'USD' ? trxUsd : 1);
    const bars = shape(candles, stepMs, k);
    const { up, down } = colors.current;
    series.current.setData(bars.map((b) => ({ time: (b.t / 1000) as UTCTimestamp, open: b.o, high: b.h, low: b.l, close: b.c })));
    vol.current.setData(bars.map((b) => ({ time: (b.t / 1000) as UTCTimestamp, value: b.v, color: (b.c >= b.o ? up : down) + '66' })));
    const tail = bars[bars.length - 1];
    last.current = tail ? { o: tail.o, h: tail.h, l: tail.l, c: tail.c, v: tail.v } : null;
    setLegend(last.current);
    // Frame the recent action once per interval/mode; afterwards keep whatever the user zoomed to.
    const key = `${stepMs}|${mode}|${unit}`;
    if (fitted.current !== key && bars.length) {
      fitted.current = key;
      chart.current.timeScale().setVisibleLogicalRange({ from: Math.max(0, bars.length - 90), to: bars.length + 3 });
    }
  }, [candles, stepMs, mode, unit, trxUsd]);

  const chg = legend && legend.o ? (legend.c - legend.o) / legend.o : 0;
  return (
    <div className="chart-wrap">
      {legend && (
        <div className="chart-legend mono">
          <span>O <b>{fmt(legend.o, unit)}</b></span>
          <span>H <b>{fmt(legend.h, unit)}</b></span>
          <span>L <b>{fmt(legend.l, unit)}</b></span>
          <span>C <b>{fmt(legend.c, unit)}</b></span>
          <span className={chg >= 0 ? 'up' : 'down'}>{chg >= 0 ? '+' : ''}{(chg * 100).toFixed(2)}%</span>
          {legend.v > 0 && <span>Vol <b>{legend.v.toLocaleString('en-US', { maximumFractionDigits: 0 })} TRX</b></span>}
        </div>
      )}
      <div ref={el} className="chart-box" />
    </div>
  );
}
