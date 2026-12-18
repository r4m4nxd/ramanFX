import { useEffect, useMemo, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { Badge, Card, CardHead, Empty, Page, Segmented, cx } from '@/ui/kit';
import { Icon } from '@/ui/Icon';
import { BiasCard, useBiasFiles } from '@/ui/BiasCard';
import { RadarGauge } from '@/ui/radar/RadarGauge';
import { RadarChart, type RBar } from '@/ui/radar/RadarChart';
import { useRadar, useWatch } from '@/ui/radar/useRadar';
import { SetupTable } from '@/pages/Radar';
import { fxDetailUrl, parseDetail, tvLink } from '@/core/fx';
import {
  HORIZONS, HZ_CHART, HZ_HINT, HZ_LABEL, STATE_TEXT, gauge, lights, px, rMultiple, sideWord, stateTone, targets, tfWord,
  type Horizon, type Light, type RZone, type Side,
} from '@/core/radar';

const TFS = ['H1', 'H4', 'D1', 'W1', 'MN'] as const;
const TF_LABEL: Record<string, string> = { H1: '1H', H4: '4H', D1: '1D', W1: '1W', MN: '1M' };
const STATE_HELP: Record<string, string> = {
  id: 'Price is inside the buy area. This is where a buy setup can start, after your own checks.',
  is: 'Price is inside the sell area. This is where a sell setup can start, after your own checks.',
  nd: 'Price is close to the buy area. Wait for it to reach the area.', ns: 'Price is close to the sell area. Wait for it to reach the area.',
  fv: 'Price is in the middle between the two areas. No setup here: wait for it to travel to one of them.',
  mix: 'The buy area and the sell area overlap on this horizon. No clean setup.', open: 'There is no area close to price on this horizon.',
};

export default function RadarMarket() {
  const { sym = '' } = useParams();
  const S = sym.toUpperCase();
  const { state, file, log, retry } = useRadar();
  const [sp, setSp] = useSearchParams();
  const [watch, toggle] = useWatch();
  const bias = useBiasFiles();
  const markets = file?.markets ?? [];
  const m = markets.find(x => x.sym === S) ?? null;
  const have = HORIZONS.filter(x => m?.hz[x]);
  const want = sp.get('h') as Horizon;
  const h: Horizon = have.includes(want) ? want : have.includes('swing') ? 'swing' : have[0] ?? 'swing';
  const pair = m?.hz[h] ?? null;
  const [tf, setTf] = useState<string>(HZ_CHART[h]);
  useEffect(() => setTf(HZ_CHART[h]), [h]);
  const [pick, setPick] = useState<{ side: Side; i: number } | null>(null);
  useEffect(() => setPick(null), [h, S]);
  const [bars, setBars] = useState<Record<string, RBar[]> | null>(null);
  useEffect(() => {
    if (!m) return;
    let live = true;
    setBars(null);
    fetch(fxDetailUrl(m.cls), { cache: 'no-cache' }).then(r => (r.ok ? r.json() : null)).then(js => { if (live) setBars(parseDetail(js, m.sym)?.bars ?? {}); }).catch(() => { if (live) setBars({}); });
    return () => { live = false; };
  }, [m?.sym, m?.cls]);                                    // eslint-disable-line react-hooks/exhaustive-deps

  const g = m && pair ? gauge(m.px, pair) : null;
  const lines = useMemo(() => {
    if (!pick || !pair) return [];
    const z = pick.side === 'demand' ? pair.d : pair.s, opp = pick.side === 'demand' ? pair.s : pair.d;
    if (!z) return [];
    const t = targets(pick.side, z, opp)[pick.i];
    return [{ k: 'stop', v: z.x, tone: 'loss' as const }, ...(t != null ? [{ k: `t${pick.i + 1}`, v: t, tone: 'profit' as const }] : [])];
  }, [pick, pair]);
  const history = [...(log?.open ?? []), ...(log?.closed ?? [])].filter(s => s.sym === S).sort((a, b) => b.o.localeCompare(a.o)).slice(0, 30);

  if (state === 'loading') return <Page><Card><p className="text-[13px] text-ink3">Loading…</p></Card></Page>;
  if (!m || !pair || !g) return (
    <Page><Card><Empty icon="info" title={state === 'error' ? 'The Radar has no data yet' : `${S} is not on the Radar`} action={state === 'error' ? <button type="button" onClick={retry} className="h-10 px-4 rounded-full border border-line text-[13px] font-semibold">Retry</button> : <Link to="/radar" className="h-10 px-4 inline-flex items-center rounded-full border border-line text-[13px] font-semibold">Back to the Radar</Link>}>{state === 'error' ? 'It fills in after the next hourly scan.' : 'It has no standing areas in the latest scan.'}</Empty></Card></Page>
  );
  const chartBars = bars?.[tf] ?? [];

  return (
    <Page className="pb-24">
      <Card className="luxe-border">
        <Link to={`/radar?h=${h}`} className="inline-flex items-center gap-1 text-[12.5px] text-ink3 hover:text-ink"><Icon name="chevronLeft" size={14} />Radar</Link>
        <div className="flex flex-wrap items-center justify-between gap-3 mt-2">
          <div className="flex items-center gap-3 min-w-0">
            <h1 className="text-2xl font-semibold tracking-tight">{m.sym}</h1>
            <span className="num text-2xl tracking-tight">{px(m.px, m.nd)}</span>
            <button type="button" onClick={() => toggle(m.sym)} aria-pressed={watch.includes(m.sym)} className={cx('h-9 touch:h-11 px-3 inline-flex items-center gap-1.5 rounded-full border text-[12.5px] font-semibold', watch.includes(m.sym) ? 'border-warn/50 text-warn' : 'border-line text-ink2 hover:text-ink')}>
              <Icon name="star" size={14} fill={watch.includes(m.sym) ? 'currentColor' : 'none'} />{watch.includes(m.sym) ? 'Watching' : 'Watch'}
            </button>
          </div>
          <Segmented label="Time horizon" value={h} onChange={v => setSp({ h: v }, { replace: true })} options={have.map(x => ({ value: x, label: HZ_LABEL[x] }))} swap="page" />
        </div>
        <div className={cx('mt-3 rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center gap-x-3 gap-y-1', stateTone(g.state) === 'profit' ? 'border-profit/40 bg-profit/[0.07]' : stateTone(g.state) === 'loss' ? 'border-loss/40 bg-loss/[0.07]' : 'border-line bg-raised/40')}>
          <Badge tone={stateTone(g.state)}>{STATE_TEXT[g.state]}</Badge>
          <span className="text-[13px] text-ink2">{STATE_HELP[g.state]}</span>
        </div>
      </Card>

      <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_150px] items-stretch">
        <Card>
          <CardHead title="Chart" sub={`${HZ_HINT[h]} · ${m.ftmo ? 'on your FTMO list' : 'not on your FTMO list'}`}
            right={<Segmented size="sm" label="Chart timeframe" value={tf} onChange={setTf} options={TFS.map(t => ({ value: t, label: TF_LABEL[t] }))} />} />
          {bars == null ? <div className="h-[340px] flex items-center justify-center text-[13px] text-ink3">Loading candles…</div>
            : chartBars.length ? <RadarChart bars={chartBars} pair={pair} price={m.px} nd={m.nd} lines={lines} label={`${m.sym} ${TF_LABEL[tf]} candles with the buy area, the sell area and the middle band`} />
            : <div className="h-[340px] flex items-center justify-center text-[13px] text-ink3">No candles for this timeframe.</div>}
          <div className="flex flex-wrap gap-x-4 gap-y-1 mt-3 text-[12px]">
            <a href={tvLink(m.sym)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent font-medium"><Icon name="link" size={13} />Open in TradingView</a>
            <Link to="/scanner/fx" className="text-ink3 hover:text-ink">Forex scan</Link>
          </div>
        </Card>
        <Card className="p-3 flex">
          <RadarGauge price={m.px} pair={pair} nd={m.nd} height={420} className="my-auto" />
        </Card>
      </div>
      <div className="grid gap-4 md:grid-cols-2 items-start">
        <div className="contents">
          <AreaCard side="supply" z={pair.s} opp={pair.d} nd={m.nd} pick={pick} setPick={setPick} li={lights(m, h, 'supply', markets)} />
          <AreaCard side="demand" z={pair.d} opp={pair.s} nd={m.nd} pick={pick} setPick={setPick} li={lights(m, h, 'demand', markets)} />
        </div>
      </div>

      <SetupTable title={`${m.sym} · what happened at its areas`} list={history} sym={false} />
      {!history.length && <Card><p className="text-[13px] text-ink3">No visit to an area recorded for {m.sym} yet. The Radar counts from {log?.since || 'its first scan'} onward.</p></Card>}
      <BiasCard sym={m.sym} cot={bias.cot} season={bias.season} />
      <p className="text-[11.5px] text-ink3 px-1">Levels come from Pepperstone prices and your zone rules. Check them on your own chart before any trade. For learning only, not financial advice.</p>
    </Page>
  );
}

const LIGHT: Record<Light, string> = { ok: 'bg-profit', no: 'bg-loss', wait: 'bg-line2' };

function AreaCard({ side, z, opp, nd, pick, setPick, li }: { side: Side; z: RZone | null; opp: RZone | null; nd: number; pick: { side: Side; i: number } | null; setPick: (p: { side: Side; i: number } | null) => void; li: ReturnType<typeof lights> }) {
  const buy = side === 'demand';
  if (!z) return <Card><h2 className="text-[15px] font-semibold">{buy ? 'Buy area' : 'Sell area'}</h2><p className="text-[13px] text-ink3 mt-2">No standing {sideWord(side)} area on this horizon.</p></Card>;
  const t = targets(side, z, opp);
  const row = (k: string, v: string, cls = '') => <div className="flex items-center justify-between gap-3 rounded-xl bg-raised/50 border border-line/60 px-3 py-2"><span className="text-[11px] uppercase tracking-wide text-ink3 font-semibold">{k}</span><span className={cx('num text-[15px] font-semibold', cls)}>{v}</span></div>;
  return (
    <Card className={cx('border', buy ? 'border-profit/30' : 'border-loss/30')}>
      <div className="flex items-center justify-between gap-2">
        <h2 className={cx('text-[15px] font-semibold inline-flex items-center gap-1.5', buy ? 'text-profit' : 'text-loss')}><Icon name={buy ? 'arrowUp' : 'arrowDown'} size={15} />{buy ? 'Buy area' : 'Sell area'}</h2>
        <div className="flex gap-1.5"><Badge>{tfWord(z.tf)}</Badge>{z.st && <Badge tone="accent">strong</Badge>}</div>
      </div>
      <div className="flex flex-col gap-2 mt-3">
        {buy ? <>{row('Entry edge', px(z.p, nd))}{row('Stop edge', px(z.x, nd), 'text-loss')}</> : <>{row('Stop edge', px(z.x, nd), 'text-loss')}{row('Entry edge', px(z.p, nd))}</>}
      </div>
      <p className="text-[12px] text-ink3 mt-2">{z.t === 0 ? 'Not visited yet (first visit)' : `Visited ${z.t} time${z.t === 1 ? '' : 's'} already`}{z.m ? ` · formed ${z.m.slice(0, 10)}` : ''}</p>
      <div className="mt-3">
        <div className="text-[11px] uppercase tracking-wide text-ink3 font-semibold mb-1.5">Targets · tap to show on the chart</div>
        <div className="grid grid-cols-3 gap-1.5">
          {t.map((v, i) => {
            const on = pick?.side === side && pick.i === i, r = rMultiple(z, v);
            return (
              <button key={i} type="button" disabled={v == null} onClick={() => setPick(on ? null : { side, i })} aria-pressed={on}
                className={cx('rounded-xl border px-1.5 py-2 text-center transition-colors disabled:opacity-40', on ? 'border-accent bg-accent/10' : 'border-line hover:border-line2')}>
                <div className="text-[11px] text-ink3 font-semibold">Target {i + 1}</div>
                <div className="num text-[12.5px] font-semibold mt-0.5">{px(v, nd)}</div>
                <div className="num text-[10.5px] text-ink3">{r != null ? `${r.toFixed(1)}x risk` : 'n/a'}</div>
              </button>
            );
          })}
        </div>
        {t[1] != null && (rMultiple(z, t[1]) ?? 9) < 1 && <p className="text-[11.5px] text-warn mt-2">Tight: the {sideWord(buy ? 'supply' : 'demand')} area is closer than 1x the risk, so targets 2 and 3 come before target 1.</p>}
        <p className="text-[11.5px] text-ink3 mt-2">1 = same size as the risk · 2 = half way to the {sideWord(buy ? 'supply' : 'demand')} area · 3 = 80% of the way.</p>
      </div>
      {li && (
        <ul className="mt-3 flex flex-col gap-1.5 text-[12px] text-ink2">
          <li className="flex items-start gap-2"><span className={cx('mt-1 w-2 h-2 rounded-full shrink-0', LIGHT[li.market])} /><span><b className="font-semibold text-ink">Market.</b> {li.marketText}</span></li>
          <li className="flex items-start gap-2"><span className={cx('mt-1 w-2 h-2 rounded-full shrink-0', LIGHT[li.room])} /><span><b className="font-semibold text-ink">Room.</b> {li.roomText}</span></li>
        </ul>
      )}
    </Card>
  );
}
