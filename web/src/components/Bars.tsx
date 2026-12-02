import { useEffect, useRef, useState } from 'react';

export interface BarPoint { x: number; y: number }

const compact = (v: number) => {
  const a = Math.abs(v);
  if (a >= 1e9) return (v / 1e9).toFixed(a >= 1e10 ? 0 : 1) + 'B';
  if (a >= 1e6) return (v / 1e6).toFixed(a >= 1e7 ? 0 : 1) + 'M';
  if (a >= 1e4) return (v / 1e3).toFixed(0) + 'K';
  return v.toLocaleString('en-US', { maximumFractionDigits: a < 10 ? 1 : 0 });
};

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/**
 * Single-series daily columns: thin bars with a 4px rounded top, 2px surface gap, hairline grid,
 * one value label (the peak), and a hover tooltip per column. No legend: the card title names the series.
 */
export function Bars({ data, format = compact, unit = '', height = 180 }: { data: BarPoint[]; format?: (v: number) => string; unit?: string; height?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    if (!box.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.floor(e.contentRect.width))));
    ro.observe(box.current);
    return () => ro.disconnect();
  }, []);

  const padL = 44, padR = 8, padT = 18, padB = 22;
  const iw = w - padL - padR, ih = height - padT - padB;
  const max = niceMax(Math.max(0, ...data.map((d) => d.y)));
  const slot = data.length ? iw / data.length : iw;
  const bw = Math.max(1, Math.min(24, slot - 2));
  const ticks = [0, 0.5, 1].map((f) => f * max);
  const peak = data.reduce((best, d, i) => (d.y > (data[best]?.y ?? -1) ? i : best), 0);
  const dateFmt = (ms: number) => new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const xEvery = Math.max(1, Math.ceil(data.length / Math.max(2, Math.floor(iw / 70))));

  const bar = (d: BarPoint, i: number) => {
    const h = max ? (d.y / max) * ih : 0;
    const x = padL + i * slot + (slot - bw) / 2;
    const y = padT + ih - h;
    const r = Math.min(4, h, bw / 2);
    // rounded data-end, square at the baseline
    const path = h <= 0 ? '' : `M${x},${padT + ih} V${y + r} Q${x},${y} ${x + r},${y} H${x + bw - r} Q${x + bw},${y} ${x + bw},${y + r} V${padT + ih} Z`;
    return { x, y, h, path };
  };

  return (
    <div ref={box} className="bars" style={{ position: 'relative' }}>
      <svg width={w} height={height} role="img" aria-label="Daily values">
        {ticks.map((t) => {
          const y = padT + ih - (t / max) * ih;
          return (
            <g key={t}>
              <line x1={padL} x2={w - padR} y1={y} y2={y} stroke="var(--line)" strokeWidth={1} />
              <text x={padL - 6} y={y + 4} textAnchor="end" className="axis">{compact(t)}</text>
            </g>
          );
        })}
        {data.map((d, i) => {
          const b = bar(d, i);
          return (
            <g key={d.x}>
              {b.path && <path d={b.path} fill={hover === null || hover === i ? 'var(--red)' : 'var(--red-deep)'} />}
              {i === peak && d.y > 0 && <text x={b.x + bw / 2} y={b.y - 5} textAnchor="middle" className="axis strong">{format(d.y)}</text>}
              {i % xEvery === 0 && <text x={padL + i * slot + slot / 2} y={height - 6} textAnchor="middle" className="axis">{dateFmt(d.x)}</text>}
              {/* hit target: the whole slot, taller than the mark */}
              <rect x={padL + i * slot} y={padT} width={slot} height={ih} fill="transparent" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} />
            </g>
          );
        })}
      </svg>
      {hover !== null && data[hover] && (
        <div className="bars-tip" style={{ left: Math.min(w - 140, Math.max(0, padL + hover * slot + slot / 2 - 70)) }}>
          <small>{dateFmt(data[hover].x)}</small>
          <b className="mono">{format(data[hover].y)}{unit ? ' ' + unit : ''}</b>
        </div>
      )}
    </div>
  );
}
