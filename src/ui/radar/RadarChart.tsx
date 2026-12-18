import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { NEAR, FAR, px as fmt, type RPair } from '@/core/radar';

export type RBar = [string, number, number, number, number];
const GUT = 64, PT = 10, PB = 20;

/** Candles with the buy area, the sell area, the quiet middle band and (when a side is chosen) its stop and targets.
 * Areas far outside the candles are pulled to the edge of the view so the candles stay readable. */
export function RadarChart({ bars, pair, price, nd, lines = [], height = 340, label }: { bars: RBar[]; pair: RPair; price: number; nd: number; lines?: { k: string; v: number; tone: 'profit' | 'loss' | 'ink' }[]; height?: number; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const clip = useId().replace(/:/g, '');
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const set = () => setW(Math.round(el.clientWidth));
    set();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const g = useMemo(() => {
    if (!bars.length || !w) return null;
    const bl = Math.min(...bars.map(b => b[3]), price), bh = Math.max(...bars.map(b => b[2]), price);
    const span = bh - bl || bh * 0.02 || 1;
    const { d, s } = pair;
    // each area is shown whole when it is within 1.5x the candles' range of them; else only its near edge is pulled in
    let lo = bl, hi = bh;
    if (d) lo = Math.min(lo, Math.max(Math.min(d.x, d.p), bl - span * 1.5));
    if (s) hi = Math.max(hi, Math.min(Math.max(s.x, s.p), bh + span * 1.5));
    for (const l of lines) { if (l.v > bl - span * 1.5 && l.v < bh + span * 1.5) { lo = Math.min(lo, l.v); hi = Math.max(hi, l.v); } }
    const pad = (hi - lo) * 0.05;
    lo -= pad; hi += pad;
    const pw = w - GUT, y = (v: number) => PT + ((hi - v) / (hi - lo)) * (height - PT - PB);
    const step = pw / bars.length, bw = Math.max(1, Math.min(9, step * 0.64));
    return { lo, hi, pw, y, step, bw };
  }, [bars, w, pair, price, lines, height]);
  const { d, s } = pair;
  const gap = d && s ? s.p - d.p : 0;
  const ticks = (t: string) => (t.length > 10 && !t.endsWith('T00:00') ? `${t.slice(5, 10)} ${t.slice(11, 16)}` : t.slice(0, 10));
  return (
    <div ref={ref} style={{ height }} className="w-full">
      {g && (
        <svg width={w} height={height} role="img" aria-label={label} className="block">
          <defs><clipPath id={clip}><rect x={0} y={0} width={g.pw} height={height - PB} /></clipPath></defs>
          <g clipPath={`url(#${clip})`}>
            {gap > 0 && d && <rect x={0} width={g.pw} y={g.y(d.p + FAR * gap)} height={Math.max(0, g.y(d.p + NEAR * gap) - g.y(d.p + FAR * gap))} fill="rgb(var(--ink) / 0.045)" stroke="rgb(var(--line2))" strokeDasharray="4 4" />}
            {s && <rect x={0} width={g.pw} y={g.y(Math.max(s.p, s.x))} height={Math.max(2, g.y(Math.min(s.p, s.x)) - g.y(Math.max(s.p, s.x)))} fill="rgb(var(--loss) / 0.16)" stroke="rgb(var(--loss) / 0.5)" />}
            {d && <rect x={0} width={g.pw} y={g.y(Math.max(d.p, d.x))} height={Math.max(2, g.y(Math.min(d.p, d.x)) - g.y(Math.max(d.p, d.x)))} fill="rgb(var(--profit) / 0.16)" stroke="rgb(var(--profit) / 0.5)" />}
            {gap > 0 && d && <text x={8} y={g.y(d.p + 0.5 * gap) + 4} fontSize={10.5} fill="rgb(var(--ink3))">Middle · no setup</text>}
            {s && <text x={8} y={g.y(Math.min(s.p, s.x)) - 5} fontSize={10.5} fontWeight={600} fill="rgb(var(--loss))">Sell area</text>}
            {d && <text x={8} y={g.y(Math.max(d.p, d.x)) + 13} fontSize={10.5} fontWeight={600} fill="rgb(var(--profit))">Buy area</text>}
            {lines.map(l => <line key={l.k} x1={0} x2={g.pw} y1={g.y(l.v)} y2={g.y(l.v)} stroke={`rgb(var(--${l.tone}))`} strokeDasharray="5 4" strokeWidth={1.2} />)}
            {bars.map((b, i) => {
              const up = b[4] >= b[1], x = i * g.step + g.step / 2, c = up ? 'rgb(var(--profit))' : 'rgb(var(--loss))';
              const top = g.y(Math.max(b[1], b[4])), bot = g.y(Math.min(b[1], b[4]));
              return <g key={b[0]}><line x1={x} x2={x} y1={g.y(b[2])} y2={g.y(b[3])} stroke={c} strokeWidth={1} /><rect x={x - g.bw / 2} y={top} width={g.bw} height={Math.max(1, bot - top)} fill={c} /></g>;
            })}
            <line x1={0} x2={g.pw} y1={g.y(price)} y2={g.y(price)} stroke="rgb(var(--ink2))" strokeWidth={0.8} strokeDasharray="2 3" />
          </g>
          {[...(s ? [{ k: 's', v: s.p, tone: 'loss' }] : []), ...(d ? [{ k: 'd', v: d.p, tone: 'profit' }] : []), ...lines, { k: 'px', v: price, tone: 'ink' }]
            .filter(l => l.v <= g.hi && l.v >= g.lo).map(l => (
              <g key={`lab-${l.k}`}>
                <rect x={g.pw + 3} y={g.y(l.v) - 8} width={GUT - 5} height={16} rx={4} fill={l.k === 'px' ? 'rgb(var(--ink))' : `rgb(var(--${l.tone}) / 0.14)`} />
                <text x={g.pw + GUT / 2 + 1} y={g.y(l.v) + 3.5} fontSize={10} textAnchor="middle" className="num" fill={l.k === 'px' ? 'rgb(var(--surface))' : `rgb(var(--${l.tone}))`}>{fmt(l.v, nd)}</text>
              </g>
            ))}
          {[0, Math.floor(bars.length / 2), bars.length - 1].filter((v, i, a) => a.indexOf(v) === i).map(i => (
            <text key={i} x={Math.min(g.pw - 30, Math.max(30, i * g.step + g.step / 2))} y={height - 5} fontSize={10} textAnchor="middle" fill="rgb(var(--ink3))">{ticks(bars[i][0])}</text>
          ))}
        </svg>
      )}
    </div>
  );
}
