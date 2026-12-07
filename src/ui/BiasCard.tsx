// The bigger picture behind a symbol: seasonality (each calendar month over the last 10 / 20 years) and, where a futures
// market exists, the weekly COT positioning. Data + wording: src/core/bias.ts. Context only, never a signal.
import { useEffect, useState } from 'react';
import { Badge, Card, CardHead, cx } from '@/ui/kit';
import { compact, COT_LABEL, COT_URL, cotIndex, cotLean, cotLegs, crowded, MONTHS, parseCot, parseSeason, SEASON_URL, seasonLean, seasonMonth, seasonRows, seasonText,
  type CotFile, type CotGroup, type SeasonFile, type SeasonRows } from '@/core/bias';

/** The two shared files, fetched once per page. */
export function useBiasFiles(): { cot: CotFile | null; season: SeasonFile | null } {
  const [s, setS] = useState<{ cot: CotFile | null; season: SeasonFile | null }>({ cot: null, season: null });
  useEffect(() => {
    let live = true;
    const get = (u: string) => fetch(u, { cache: 'no-cache' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    Promise.all([get(COT_URL), get(SEASON_URL)]).then(([c, se]) => { if (live) setS({ cot: parseCot(c), season: parseSeason(se) }); });
    return () => { live = false; };
  }, []);
  return s;
}

function SeasonStrip({ rows, month }: { rows: SeasonRows; month: number }) {
  const data = rows.map((_, i) => seasonMonth(rows, i + 1));
  const max = Math.max(0.1, ...data.map(d => Math.abs(d?.avg ?? 0)));
  return (
    <div className="grid grid-cols-12 gap-1" role="img" aria-label="Average change of each calendar month">
      {data.map((d, i) => {
        const h = d ? Math.max(3, Math.round((Math.abs(d.avg) / max) * (d.avg >= 0 ? 34 : 20))) : 0, now = i + 1 === month;
        return (
          <div key={i} className="flex flex-col items-center min-w-0" title={d ? seasonText(d, i + 1) : `${MONTHS[i]}: not enough history`}>
            <div className="h-[38px] w-full flex items-end justify-center">{d && d.avg >= 0 && <div className={cx('w-full max-w-[18px] rounded-t-sm', now ? 'bg-profit' : 'bg-profit/45')} style={{ height: h }} />}</div>
            <div className={cx('h-px w-full', now ? 'bg-accent' : 'bg-line')} />
            <div className="h-[22px] w-full flex items-start justify-center">{d && d.avg < 0 && <div className={cx('w-full max-w-[18px] rounded-b-sm', now ? 'bg-loss' : 'bg-loss/45')} style={{ height: h }} />}</div>
            <div className={cx('text-[10.5px] mt-1', now ? 'text-accent font-semibold' : 'text-ink3')}>{MONTHS[i]}</div>
            <div className="num text-[10px] text-ink3">{d ? <>{d.up}<span className="max-sm:hidden">/{d.n}</span></> : '–'}</div>
          </div>
        );
      })}
    </div>
  );
}

function Meter({ g }: { g: CotGroup }) {
  const i = cotIndex(g);
  return (
    <div className="h-1.5 rounded-full bg-raised relative overflow-hidden" aria-hidden="true">
      {i != null && <div className={cx('absolute inset-y-0 left-0 rounded-full', i >= 50 ? 'bg-profit' : 'bg-loss')} style={{ width: `${Math.max(3, i)}%` }} />}
    </div>
  );
}
function GroupRow({ label, hint, g }: { label: string; hint: string; g: CotGroup }) {
  const i = cotIndex(g);
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 items-center py-1.5" title={hint}>
      <div className="text-[12.5px] text-ink2 min-w-0 truncate">{label}</div>
      <div className="num text-[12.5px] text-right"><b className={g.net >= 0 ? 'text-profit' : 'text-loss'}>{g.net >= 0 ? 'long' : 'short'} {compact(Math.abs(g.net))}</b>
        <span className="text-ink3"> · {g.chg >= 0 ? '+' : ''}{compact(g.chg)} wk{i != null ? ` · ${i}/100` : ''}</span></div>
      <div className="col-span-2"><Meter g={g} /></div>
    </div>
  );
}

/** rows = the symbol's seasonality table (a stock's own, from its shard); without it the shared forex file is used. */
export function BiasCard({ sym, cot, season, rows, now = new Date() }: { sym: string; cot?: CotFile | null; season?: SeasonFile | null; rows?: unknown; now?: Date }) {
  const table = seasonRows(rows) ?? season?.symbols[sym] ?? null;
  const legs = cotLegs(sym).map(l => ({ ...l, m: cot?.markets[l.key] })).filter(l => l.m);
  if (!table && !legs.length) return null;
  const month = now.getMonth() + 1, cur = seasonMonth(table, month), sl = seasonLean(cur), cl = cotLean(sym, cot ?? null);
  const word = (v: number) => (v > 0 ? 'leans up' : v < 0 ? 'leans down' : 'no clear lean');
  return (
    <Card aria-label="Bigger picture">
      <CardHead title="Bigger picture" sub="Background for your own checks, never a signal" />
      {table && (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <div className="text-[13px]"><b>Seasonality</b><span className="text-ink2"> · {cur ? seasonText(cur, month) : 'not enough history for this month'}</span></div>
            {cur && <Badge tone={sl > 0 ? 'profit' : sl < 0 ? 'loss' : 'neutral'}>{word(sl)}</Badge>}
          </div>
          <SeasonStrip rows={table} month={month} />
          <p className="text-[11.5px] text-ink3 mt-2">Bars: the month's average change. Under each month: the years it closed higher, out of the last {cur?.n ?? 20}.</p>
        </div>
      )}
      {!!legs.length && (
        <div className={cx(table && 'mt-5 pt-4 border-t border-line')}>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
            <div className="text-[13px]"><b>Futures positioning (COT)</b><span className="text-ink2"> · week of {legs[0].m!.date}</span></div>
            <Badge tone={cl > 0 ? 'profit' : cl < 0 ? 'loss' : 'neutral'}>big funds: {sym} {word(cl)}</Badge>
          </div>
          {legs.map(l => (
            <div key={l.key} className="mt-3">
              <div className="flex items-center gap-2 text-[12px] text-ink3 mb-0.5">
                <span className="font-semibold text-ink2">{COT_LABEL[l.key] ?? l.key}</span>
                {l.sign < 0 && <span>· other side of {sym}, read upside down</span>}
                {crowded(l.m!.spec) && <Badge tone="warn" className="!h-5 !px-2 !text-[10.5px]">{crowded(l.m!.spec)}</Badge>}
              </div>
              <GroupRow label="Big funds" hint="Large speculators: hedge funds and money managers, mostly trend followers" g={l.m!.spec} />
              <GroupRow label="Commercials" hint="Producers and banks hedging real business: usually the other side of the funds" g={l.m!.comm} />
              <GroupRow label="Small traders" hint="Retail-size accounts" g={l.m!.small} />
            </div>
          ))}
          <p className="text-[11.5px] text-ink3 mt-2">Contracts net long or short, the change on the week, and where that sits in its own 3-year range (0 = most short, 100 = most long). Source: CFTC, published Fridays for the Tuesday before.</p>
        </div>
      )}
    </Card>
  );
}
