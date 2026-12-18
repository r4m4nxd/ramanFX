import { cx } from '@/ui/kit';
import { STATE_TEXT, awayText, gauge, px as fmt, tfWord, type RPair } from '@/core/radar';

const CAP = 20;                                     // % of the height each area takes; the track between them takes the rest

/** Where price sits between the two areas, drawn upright: sell area on top, buy area at the bottom, the quiet middle
 * band between, and the price marker placed by distance. Described in full in its aria-label. */
export function RadarGauge({ price, pair, nd, height = 220, edges = true, className }: { price: number; pair: RPair; nd: number; height?: number; edges?: boolean; className?: string }) {
  const g = gauge(price, pair), { d, s } = pair;
  const lone = (z: { p: number; x: number }) => Math.max(0.12, Math.min(0.88, Math.abs(price - z.p) / (4 * (Math.abs(z.p - z.x) || 1))));
  // marker height from the bottom, in % of the whole gauge (inside an area: on the inner half of its block)
  const y = g.state === 'id' ? CAP * 0.68 : g.state === 'is' ? 100 - CAP * 0.68
    : CAP + (100 - 2 * CAP) * (g.pos ?? (d ? lone(d) : s ? 1 - lone(s) : 0.5));
  const tone = g.state === 'id' || g.state === 'nd' ? 'profit' : g.state === 'is' || g.state === 'ns' ? 'loss' : 'ink';
  const label = `${STATE_TEXT[g.state]}. Price ${fmt(price, nd)}. ${s ? `Sell area ${tfWord(s.tf)} from ${fmt(s.p, nd)}, ${awayText(g.sPct)}` : 'No sell area above'}. ${d ? `Buy area ${tfWord(d.tf)} from ${fmt(d.p, nd)}, ${awayText(g.dPct)}` : 'No buy area below'}.`;
  const cap = (on: boolean, has: boolean, t: 'profit' | 'loss') => cx('absolute inset-x-0 flex flex-col items-center justify-center gap-0.5 border text-[10.5px] leading-none num',
    t === 'loss' ? 'top-0 rounded-t-2xl' : 'bottom-0 rounded-b-2xl',
    !has ? 'border-dashed border-line text-ink3' : on ? (t === 'loss' ? 'bg-loss text-on-status border-loss' : 'bg-profit text-on-status border-profit') : (t === 'loss' ? 'bg-loss/15 border-loss/40 text-loss' : 'bg-profit/15 border-profit/40 text-profit'));
  return (
    <div role="img" aria-label={label} className={cx('relative w-full select-none', className)} style={{ height }}>
      <div className={cap(g.state === 'is', !!s, 'loss')} style={{ height: `${CAP}%` }}>
        {!s ? <span>no sell area</span> : g.state === 'is' ? <span className="absolute top-1.5 font-semibold">inside</span> : <>{edges && <span className="font-semibold">{fmt(s.p, nd)}</span>}<span className="opacity-90">{awayText(g.sPct)}</span></>}
      </div>
      <div className="absolute inset-x-0 border-x border-line/70 bg-raised/40" style={{ top: `${CAP}%`, bottom: `${CAP}%` }}>
        {g.fair && <div className="absolute inset-x-0 border-y border-dashed border-line2 bg-ink/[0.04]" style={{ top: '20%', bottom: '20%' }} />}
      </div>
      <div className={cap(g.state === 'id', !!d, 'profit')} style={{ height: `${CAP}%` }}>
        {!d ? <span>no buy area</span> : g.state === 'id' ? <span className="absolute bottom-1.5 font-semibold">inside</span> : <><span className="opacity-90">{awayText(g.dPct)}</span>{edges && <span className="font-semibold">{fmt(d.p, nd)}</span>}</>}
      </div>
      <div className="absolute inset-x-0 flex items-center transition-[bottom] duration-300 ease-out" style={{ bottom: `${y}%`, transform: 'translateY(50%)' }}>
        <span className={cx('h-px flex-1', tone === 'profit' ? 'bg-profit' : tone === 'loss' ? 'bg-loss' : 'bg-ink3')} />
        <span className={cx('num px-2 h-6 inline-flex items-center rounded-full border text-[11.5px] font-semibold bg-surface shadow-sm', tone === 'profit' ? 'border-profit text-profit' : tone === 'loss' ? 'border-loss text-loss' : 'border-line2 text-ink')}>{fmt(price, nd)}</span>
        <span className={cx('h-px flex-1', tone === 'profit' ? 'bg-profit' : tone === 'loss' ? 'bg-loss' : 'bg-ink3')} />
      </div>
    </div>
  );
}

/** One small light with its reason on hover / focus. */
export function LightDot({ v, text, label }: { v: 'ok' | 'no' | 'wait'; text: string; label: string }) {
  return (
    <span title={`${label}: ${text}`} className="inline-flex items-center gap-1 text-[10.5px] text-ink3">
      <span className={cx('w-2 h-2 rounded-full', v === 'ok' ? 'bg-profit' : v === 'no' ? 'bg-loss' : 'bg-line2')} aria-hidden="true" />
      <span>{label}</span><span className="sr-only">: {text}</span>
    </span>
  );
}
