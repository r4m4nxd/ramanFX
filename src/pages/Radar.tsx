import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Badge, Card, CardHead, Empty, Page, Segmented, cx } from '@/ui/kit';
import { Icon } from '@/ui/Icon';
import { prefetchProps } from '@/routes';
import { RadarGauge, LightDot } from '@/ui/radar/RadarGauge';
import { useRadar, useWatch } from '@/ui/radar/useRadar';
import {
  GROUP_TABS, HORIZONS, HZ_HINT, HZ_LABEL, SORTS, STATE_TEXT, awayText, currencyMeter, groupIndex, inGroup, lights, outcomeText, pct, px, stateTone,
  tally, tfWord, wall, type GroupId, type Horizon, type RMarket, type RSetup, type SortId,
} from '@/core/radar';

const when = (s: string) => { const d = new Date(s); return Number.isNaN(d.getTime()) ? s : d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }); };
type View = 'markets' | 'results';
const chip = (on: boolean) => cx('h-8 touch:h-10 px-3 rounded-full border text-[12.5px] font-medium whitespace-nowrap transition-colors', on ? 'bg-ink text-surface border-ink' : 'border-line text-ink2 hover:text-ink');

export default function Radar() {
  const { state, file, log, retry } = useRadar();
  const [sp, setSp] = useSearchParams();
  const [watch, toggle] = useWatch();
  const [q, setQ] = useState('');
  const h = (HORIZONS as readonly string[]).includes(sp.get('h') ?? '') ? (sp.get('h') as Horizon) : 'swing';
  const g = (sp.get('g') as GroupId) || 'ftmo';
  const sort = (sp.get('s') as SortId) || 'near';
  const view: View = sp.get('v') === 'results' ? 'results' : 'markets';
  const list = sp.get('l') === '1';
  const set = (k: string, v: string) => setSp(p => { const n = new URLSearchParams(p); n.set(k, v); return n; }, { replace: true });
  const markets = file?.markets ?? [];
  const rows = useMemo(() => wall(markets, h, g, sort, q, watch), [markets, h, g, sort, q, watch]);
  const watched = useMemo(() => wall(markets, h, 'watch', 'near', '', watch), [markets, h, watch]);
  const meter = useMemo(() => currencyMeter(markets, h), [markets, h]);
  const gi = useMemo(() => groupIndex(markets.filter(m => inGroup(m, g, watch)), h), [markets, g, h, watch]);

  return (
    <Page className="pb-24">
      <Card className="luxe-border">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="text-xl font-semibold tracking-tight">RamanFX Radar</h1>
              <p className="text-[13px] text-ink2 leading-relaxed max-w-[64ch] mt-1">Every market placed between its nearest buy area and sell area, from your own zone rules. Close to an area is where a setup can start; the middle is where there is none.</p>
            </div>
            <Segmented label="View" value={view} onChange={v => set('v', v)} options={[{ value: 'markets', label: 'Markets' }, { value: 'results', label: 'Results' }]} swap="page" />
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Segmented label="Time horizon" value={h} onChange={v => set('h', v)} options={HORIZONS.map(x => ({ value: x, label: HZ_LABEL[x] }))} swap="page" />
            <span className="text-[12px] text-ink3">{HZ_HINT[h]}</span>
            {file?.generated && <span className="inline-flex items-center gap-1.5 text-[12px] text-ink3"><Icon name="clock" size={13} />Updated {when(file.generated)}</span>}
          </div>
        </div>
      </Card>

      {state === 'loading' && <Card><p className="text-[13px] text-ink3">Loading the Radar…</p></Card>}
      {state === 'error' && <Card><Empty icon="info" title="The Radar has no data yet" action={<button type="button" onClick={retry} className="h-10 px-4 rounded-full border border-line text-[13px] font-semibold">Retry</button>}>It fills in after the next hourly scan.</Empty></Card>}

      {state === 'ok' && view === 'markets' && <>
        <div className="grid gap-4 md:grid-cols-3">
          <Card>
            <CardHead title="Your watchlist" sub={watch.length ? `${watched.length} of ${watch.length} on this horizon` : 'Star a market to follow it here'} />
            <div className="flex flex-col gap-1.5 mt-3">
              {watched.filter(r => r.g.state !== 'fv' && r.g.state !== 'open').slice(0, 6).map(r => (
                <Link key={r.m.sym} to={`/radar/${r.m.sym}?h=${h}`} {...prefetchProps('/radar/x')} className="flex items-center justify-between gap-2 text-[13px] hover:text-ink">
                  <span className="font-semibold">{r.m.sym}</span><Badge tone={stateTone(r.g.state)}>{STATE_TEXT[r.g.state]}</Badge>
                </Link>
              ))}
              {!!watch.length && !watched.some(r => r.g.state !== 'fv' && r.g.state !== 'open') && <p className="text-[13px] text-ink3">None of your watched markets is at an area right now.</p>}
            </div>
          </Card>
          <Card>
            <CardHead title="Currency meter" sub="0 = cheap against the others, 100 = expensive" />
            <div className="flex flex-col gap-1.5 mt-3">
              {meter.length ? meter.map(c => (
                <div key={c.ccy} className="flex items-center gap-2 text-[12px]">
                  <span className="w-9 font-semibold">{c.ccy}</span>
                  <span className="relative flex-1 h-2 rounded-full bg-raised border border-line/60"><span className={cx('absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rounded-full', c.v <= 35 ? 'bg-profit' : c.v >= 65 ? 'bg-loss' : 'bg-ink3')} style={{ left: `${c.v}%` }} /></span>
                  <span className="num w-7 text-right text-ink2">{c.v}</span>
                </div>
              )) : <p className="text-[13px] text-ink3">Not enough pairs on this horizon.</p>}
            </div>
          </Card>
          <Card>
            <CardHead title="Group index" sub={`${g === 'watch' ? 'Watchlist' : GROUP_TABS.find(t => t.id === g)?.label ?? 'All'} · where the whole group sits`} />
            {gi ? (
              <div className="mt-3">
                <div className="flex items-baseline gap-2"><span className="num text-3xl font-semibold tracking-tight">{gi.v}</span><span className="text-[12px] text-ink3">of 100 · {gi.n} markets</span></div>
                <div className="relative h-2.5 rounded-full mt-2 bg-gradient-to-r from-profit/50 via-raised to-loss/50 border border-line/60"><span className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3 h-3 rounded-full bg-ink ring-2 ring-surface" style={{ left: `${gi.v}%` }} /></div>
                <p className="text-[12px] text-ink3 mt-2">{gi.inBuy} inside a buy area · {gi.inSell} inside a sell area. Low = most of the group is down at buy areas.</p>
              </div>
            ) : <p className="text-[13px] text-ink3 mt-3">Too few markets with both areas.</p>}
          </Card>
        </div>

        <div className="flex flex-col gap-2">
          <div className="flex gap-1.5 overflow-x-auto no-scrollbar -mx-1 px-1 pb-1">
            <button type="button" className={chip(g === 'watch')} onClick={() => set('g', 'watch')}><Icon name="star" size={12} className="inline -mt-0.5 mr-1" />Watchlist</button>
            {GROUP_TABS.map(t => <button key={t.id} type="button" className={chip(g === t.id)} onClick={() => set('g', t.id)}>{t.label}</button>)}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative flex-1 min-w-[160px] max-w-xs">
              <span className="sr-only">Search markets</span>
              <Icon name="search" size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink3" />
              <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search markets" className="w-full h-9 touch:h-11 pl-8 pr-3 rounded-full bg-raised/50 border border-line text-[13px] outline-none focus:border-accent" />
            </label>
            <label className="text-[12px] text-ink3 inline-flex items-center gap-1.5">Sort
              <select value={sort} onChange={e => set('s', e.target.value)} className="h-9 touch:h-11 px-2 rounded-full bg-raised/50 border border-line text-[13px] text-ink">
                {SORTS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label>
            <Segmented size="sm" label="Layout" value={list ? 'list' : 'gauges'} onChange={v => set('l', v === 'list' ? '1' : '0')} options={[{ value: 'gauges', label: 'Gauges' }, { value: 'list', label: 'List' }]} />
            <span className="text-[12px] text-ink3 num">{rows.length} markets</span>
          </div>
        </div>

        {!rows.length && <Card><Empty icon="search" title="No markets here">{g === 'watch' ? 'Star a market on any gauge to add it to your watchlist.' : 'Try another group or horizon.'}</Empty></Card>}
        {!list && !!rows.length && (
          <div className="grid gap-3 grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
            {rows.map(r => <GaugeCard key={r.m.sym} m={r.m} h={h} all={markets} watched={watch.includes(r.m.sym)} onStar={() => toggle(r.m.sym)} />)}
          </div>
        )}
        {list && !!rows.length && (
          <Card className="p-0 overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead><tr className="text-left text-[11px] uppercase tracking-wide text-ink3 border-b border-line">
                <th className="py-2.5 pl-4 pr-2 font-semibold">Market</th><th className="px-2 font-semibold text-right">Price</th><th className="px-2 font-semibold">Where</th>
                <th className="px-2 font-semibold">Buy area</th><th className="px-2 font-semibold">Sell area</th><th className="w-10" />
              </tr></thead>
              <tbody>{rows.map(({ m, g: gg }) => {
                const p = m.hz[h]!;
                return (
                  <tr key={m.sym} className="border-b border-line/50 last:border-0 hover:bg-raised/40">
                    <td className="py-2.5 pl-4 pr-2 font-semibold"><Link to={`/radar/${m.sym}?h=${h}`} {...prefetchProps('/radar/x')}>{m.sym}</Link></td>
                    <td className="px-2 num text-right">{px(m.px, m.nd)}</td>
                    <td className="px-2"><Badge tone={stateTone(gg.state)}>{STATE_TEXT[gg.state]}</Badge></td>
                    <td className="px-2 num text-profit whitespace-nowrap">{p.d ? `${px(p.d.p, m.nd)} · ${awayText(gg.dPct)}` : <span className="text-ink3">none</span>}</td>
                    <td className="px-2 num text-loss whitespace-nowrap">{p.s ? `${px(p.s.p, m.nd)} · ${awayText(gg.sPct)}` : <span className="text-ink3">none</span>}</td>
                    <td className="pr-3"><Star on={watch.includes(m.sym)} onClick={() => toggle(m.sym)} sym={m.sym} /></td>
                  </tr>
                );
              })}</tbody>
            </table>
          </Card>
        )}
        <p className="text-[11.5px] text-ink3 px-1">Areas come from your zone rules on Pepperstone prices, refreshed every hour. Check the levels on your own chart. For learning only, not financial advice.</p>
      </>}

      {state === 'ok' && view === 'results' && <Results log={log} h={h} />}
    </Page>
  );
}

function Star({ on, onClick, sym }: { on: boolean; onClick: () => void; sym: string }) {
  return (
    <button type="button" onClick={e => { e.preventDefault(); e.stopPropagation(); onClick(); }} aria-pressed={on} aria-label={on ? `Remove ${sym} from the watchlist` : `Add ${sym} to the watchlist`}
      className={cx('w-8 h-8 touch:w-10 touch:h-10 inline-flex items-center justify-center rounded-full transition-colors', on ? 'text-warn' : 'text-ink3 hover:text-ink')}>
      <Icon name="star" size={15} fill={on ? 'currentColor' : 'none'} />
    </button>
  );
}

function GaugeCard({ m, h, all, watched, onStar }: { m: RMarket; h: Horizon; all: RMarket[]; watched: boolean; onStar: () => void }) {
  const p = m.hz[h]!;
  const side = (() => { const d = p.d ? Math.abs(m.px - p.d.p) : Infinity, s = p.s ? Math.abs(p.s.p - m.px) : Infinity; return d <= s ? 'demand' as const : 'supply' as const; })();
  const li = lights(m, h, side, all);
  const z = side === 'demand' ? p.d : p.s;
  return (
    <Link to={`/radar/${m.sym}?h=${h}`} {...prefetchProps('/radar/x')} className="card p-3 flex flex-col gap-2 min-w-0 hover:border-line2 transition-colors">
      <div className="flex items-center justify-between gap-1 -mr-1.5 -mt-1">
        <span className="font-semibold text-[13.5px] truncate">{m.sym}</span>
        <Star on={watched} onClick={onStar} sym={m.sym} />
      </div>
      <RadarGauge price={m.px} pair={p} nd={m.nd} height={196} />
      <div className="flex items-center justify-between gap-2 min-h-[16px]">
        {li ? <><LightDot v={li.market} text={li.marketText} label="Market" /><LightDot v={li.room} text={li.roomText} label="Room" /></> : <span />}
        {z && <span className="text-[10.5px] text-ink3">{tfWord(z.tf)}</span>}
      </div>
    </Link>
  );
}

function Results({ log, h }: { log: ReturnType<typeof useRadar>['log']; h: Horizon }) {
  const closed = (log?.closed ?? []).filter(s => s.hz === h), open = (log?.open ?? []).filter(s => s.hz === h);
  const parts: { title: string; list: RSetup[] }[] = [
    { title: 'All areas', list: closed }, { title: 'First visit only', list: closed.filter(s => s.fresh) }, { title: 'Strong areas only', list: closed.filter(s => s.strong) },
  ];
  const recent = [...closed].sort((a, b) => b.c.localeCompare(a.c)).slice(0, 40);
  return <>
    <Card>
      <CardHead title={`What happened after price reached an area · ${HZ_LABEL[h]}`} sub={log?.since ? `Counted live since ${log.since}. Nothing is back-filled.` : 'Counting starts with the next hourly scan.'} />
      <div className="grid gap-3 md:grid-cols-3 mt-4">
        {parts.map(pt => {
          const t = tally(pt.list);
          return (
            <div key={pt.title} className="rounded-2xl border border-line p-4">
              <div className="flex items-baseline justify-between"><span className="text-[13px] font-semibold">{pt.title}</span><span className="num text-[12px] text-ink3">{t.n} finished</span></div>
              {t.n ? <dl className="mt-3 flex flex-col gap-2 text-[13px]">
                {[['Reached target 1 (1x the risk)', t.t1, 'profit'], ['Reached target 2 (half way)', t.t2, 'profit'], ['Reached target 3 (80% of the way)', t.t3, 'profit'], ['Stopped before any target', t.stop, 'loss']].map(([k, v, tone]) => (
                  <div key={k as string} className="flex items-center justify-between gap-3"><dt className="text-ink2">{k}</dt><dd className={cx('num font-semibold', tone === 'profit' ? 'text-profit' : 'text-loss')}>{pct(v as number, t.n)}% <span className="text-ink3 font-normal">({v})</span></dd></div>
                ))}
              </dl> : <p className="text-[13px] text-ink3 mt-3">Nothing finished yet.</p>}
              {t.n > 0 && t.n < 30 && <p className="text-[11.5px] text-warn mt-3">Fewer than 30 finished: too few to trust.</p>}
            </div>
          );
        })}
      </div>
      <p className="text-[12px] text-ink3 mt-4 leading-relaxed max-w-[80ch]">How it is counted: entry at the near edge of the area, stop at the far edge, checked on closed hourly candles. If one candle touches both the stop and a target, it counts as stopped. A setup that neither stops nor finishes is closed by time and left out of the rates. This is a record of the areas, not of your trades.</p>
    </Card>
    <SetupTable title={`Open now · ${open.length}`} list={open} />
    <SetupTable title="Latest finished" list={recent} />
  </>;
}

export function SetupTable({ title, list, sym = true }: { title: string; list: RSetup[]; sym?: boolean }) {
  if (!list.length) return null;
  return (
    <Card className="p-0 overflow-x-auto">
      <h2 className="text-[15px] font-semibold px-4 pt-4 pb-2">{title}</h2>
      <table className="w-full text-[13px]">
        <thead><tr className="text-left text-[11px] uppercase tracking-wide text-ink3 border-b border-line">
          {sym && <th className="py-2 pl-4 pr-2 font-semibold">Market</th>}<th className={cx('px-2 font-semibold', !sym && 'pl-4')}>Area</th><th className="px-2 font-semibold text-right">Entry</th><th className="px-2 font-semibold text-right">Stop</th><th className="px-2 font-semibold">Reached</th><th className="px-2 pr-4 font-semibold">Result</th>
        </tr></thead>
        <tbody>{list.map(s => (
          <tr key={s.id} className="border-b border-line/50 last:border-0">
            {sym && <td className="py-2 pl-4 pr-2 font-semibold"><Link to={`/radar/${s.sym}?h=${s.hz}`}>{s.sym}</Link></td>}
            <td className={cx('px-2 whitespace-nowrap', !sym && 'pl-4 py-2')}><span className={s.side === 'demand' ? 'text-profit' : 'text-loss'}>{s.side === 'demand' ? 'Buy' : 'Sell'}</span> · {tfWord(s.tf)}{s.fresh ? ' · first visit' : ''}</td>
            <td className="px-2 num text-right">{s.e}</td><td className="px-2 num text-right">{s.x}</td>
            <td className="px-2 text-ink3 whitespace-nowrap">{s.o.replace('T', ' ')}</td>
            <td className={cx('px-2 pr-4 whitespace-nowrap', s.r === 'stop' && !s.hit ? 'text-loss' : s.hit ? 'text-profit' : 'text-ink2')}>{outcomeText(s)}</td>
          </tr>
        ))}</tbody>
      </table>
    </Card>
  );
}
