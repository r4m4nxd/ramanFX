// RamanFX Radar: every market between its nearest buy area and sell area (files written by tools/fx_scanner/fxradar.py).
// /fx/radar.json = the markets; /fx/radar_log.json = what happened after price reached an area.
// The maths here mirrors fxradar.py (state_of, targets). Parsed defensively: odd fields fall back, never throw.

export const RADAR_URL = '/fx/radar.json';
export const RADAR_LOG_URL = '/fx/radar_log.json';

export const HORIZONS = ['day', 'swing', 'pos'] as const;
export type Horizon = (typeof HORIZONS)[number];
export const HZ_LABEL: Record<Horizon, string> = { day: 'Day', swing: 'Swing', pos: 'Long swing' };
export const HZ_HINT: Record<Horizon, string> = { day: 'Hourly chart areas', swing: '4-hour and daily chart areas', pos: 'Weekly and monthly chart areas' };
export const HZ_CHART: Record<Horizon, string> = { day: 'H1', swing: 'H4', pos: 'D1' };
const TF_WORD: Record<string, string> = { H1: '1-hour', H4: '4-hour', D1: 'daily', W1: 'weekly', MN: 'monthly' };
export const tfWord = (tf: string) => TF_WORD[tf] ?? tf;

/** The middle band: 20% to 80% of the way from the buy area to the sell area. No setup while price is inside it. */
export const NEAR = 0.2, FAR = 0.8;

export type Side = 'demand' | 'supply';
/** p = near edge (entry), x = far edge (stop), t = times tested, st = strong, m = when it formed. */
export interface RZone { tf: string; p: number; x: number; t: number; st: boolean; m: string }
export interface RPair { d: RZone | null; s: RZone | null }
export interface RMarket { sym: string; px: number; nd: number; cls: string; group: string; ftmo: boolean; hz: Partial<Record<Horizon, RPair>> }
export interface RadarFile { generated: string; markets: RMarket[] }

export type RState = 'id' | 'is' | 'nd' | 'ns' | 'fv' | 'mix' | 'open';
export const STATE_TEXT: Record<RState, string> = {
  id: 'In buy area', is: 'In sell area', nd: 'Close to buy area', ns: 'Close to sell area', fv: 'Middle · no setup', mix: 'Areas overlap', open: 'No area close',
};
export const stateTone = (s: RState): 'profit' | 'loss' | 'neutral' => (s === 'id' || s === 'nd' ? 'profit' : s === 'is' || s === 'ns' ? 'loss' : 'neutral');
export const sideWord = (s: Side) => (s === 'demand' ? 'buy' : 'sell');

type J = Record<string, unknown>;
const obj = (v: unknown): J => (v && typeof v === 'object' && !Array.isArray(v) ? (v as J) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown) => (typeof v === 'string' ? v : '');

function zone(v: unknown): RZone | null {
  const o = obj(v), p = num(o.p), x = num(o.x);
  return p == null || x == null ? null : { tf: str(o.tf), p, x, t: num(o.t) ?? 0, st: !!o.st, m: str(o.m) };
}

export function parseRadar(js: unknown): RadarFile | null {
  const o = obj(js);
  if (!Array.isArray(o.markets)) return null;
  const markets = o.markets.map((v): RMarket | null => {
    const m = obj(v), px = num(m.px), sym = str(m.sym);
    if (!sym || px == null) return null;
    const hz: RMarket['hz'] = {};
    for (const h of HORIZONS) {
      const p = obj(obj(m.hz)[h]), d = zone(p.d), s = zone(p.s);
      if (d || s) hz[h] = { d, s };
    }
    return { sym, px, nd: num(m.nd) ?? 5, cls: str(m.cls), group: str(m.group).replace(/\s*\(.*\)$/, ''), ftmo: m.ftmo === true, hz };
  }).filter((m): m is RMarket => !!m && Object.keys(m.hz).length > 0);
  return { generated: str(o.generated), markets };
}

/** Same rule as fxradar.state_of. */
export function stateOf(px: number, d: RZone | null, s: RZone | null): RState {
  const ind = !!d && px <= d.p, ins = !!s && px >= s.p;
  if (ind && ins) return 'mix';
  if (ind) return 'id';
  if (ins) return 'is';
  if (d && s) {
    const g = s.p - d.p;
    if (g <= 0) return 'mix';
    const pos = (px - d.p) / g;
    return pos < NEAR ? 'nd' : pos > FAR ? 'ns' : 'fv';
  }
  if (d) return px - d.p <= Math.abs(d.p - d.x) ? 'nd' : 'open';
  if (s) return s.p - px <= Math.abs(s.p - s.x) ? 'ns' : 'open';
  return 'open';
}

export interface Gauge {
  state: RState;
  /** 0 = at the buy area's edge, 1 = at the sell area's edge (clamped); null when one side is missing. */
  pos: number | null;
  /** % of price to each near edge; 0 or less = inside. */
  dPct: number | null; sPct: number | null;
  /** The middle band in price, when both areas exist with room between them. */
  fair: [number, number] | null;
  /** Smallest % to an area (0 inside): the sort key of the wall. */
  near: number;
}

export function gauge(px: number, pair: RPair): Gauge {
  const { d, s } = pair;
  const state = stateOf(px, d, s);
  const dPct = d ? ((px - d.p) / px) * 100 : null, sPct = s ? ((s.p - px) / px) * 100 : null;
  const g = d && s ? s.p - d.p : 0;
  const pos = d && s && g > 0 ? Math.max(0, Math.min(1, (px - d.p) / g)) : null;
  const fair: [number, number] | null = d && s && g > 0 ? [d.p + NEAR * g, d.p + FAR * g] : null;
  const near = Math.max(0, Math.min(dPct ?? Infinity, sPct ?? Infinity));
  return { state, pos, dPct, sPct, fair, near };
}

/** [target 1 = 1x the risk, target 2 = half way to the opposite area, target 3 = 80% of the way]. */
export function targets(side: Side, z: RZone, opp: RZone | null): [number, number | null, number | null] {
  const k = side === 'demand' ? 1 : -1, r = Math.abs(z.p - z.x), t1 = z.p + k * r;
  const g = opp ? (opp.p - z.p) * k : 0;
  return g <= 0 ? [t1, null, null] : [t1, z.p + k * 0.5 * g, z.p + k * FAR * g];
}
/** Reward for each unit of risk at a target. */
export const rMultiple = (z: RZone, t: number | null) => (t == null || z.p === z.x ? null : Math.abs(t - z.p) / Math.abs(z.p - z.x));

// ─── the bigger picture: group index, currency meter, two lights ─────────────────────────────────────────────────────

const CCY = new Set(['USD', 'EUR', 'GBP', 'JPY', 'AUD', 'NZD', 'CAD', 'CHF']);
export const pairOf = (sym: string): [string, string] | null => (sym.length === 6 && CCY.has(sym.slice(0, 3)) && CCY.has(sym.slice(3)) ? [sym.slice(0, 3), sym.slice(3)] : null);

/** 0..1 for index maths: 0 inside the buy area, 1 inside the sell area; null without both sides. */
function posOf(m: RMarket, h: Horizon): number | null {
  const p = m.hz[h];
  if (!p) return null;
  const g = gauge(m.px, p);
  return g.state === 'id' ? 0 : g.state === 'is' ? 1 : g.pos;
}

/** Each main currency, 0 = cheap against the others (its pairs sit at buy areas) .. 100 = expensive. */
export function currencyMeter(markets: RMarket[], h: Horizon): { ccy: string; v: number; n: number }[] {
  const acc = new Map<string, number[]>();
  for (const m of markets) {
    const pr = pairOf(m.sym), pos = posOf(m, h);
    if (!pr || pos == null) continue;
    acc.set(pr[0], [...(acc.get(pr[0]) ?? []), pos]);
    acc.set(pr[1], [...(acc.get(pr[1]) ?? []), 1 - pos]);
  }
  return [...acc.entries()].filter(([, v]) => v.length >= 3).map(([ccy, v]) => ({ ccy, v: Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100), n: v.length })).sort((a, b) => a.v - b.v);
}

/** Group index: the average place of a group's markets, 0 = all at buy areas .. 100 = all at sell areas. */
export function groupIndex(markets: RMarket[], h: Horizon): { v: number; n: number; inBuy: number; inSell: number } | null {
  const v = markets.map(m => posOf(m, h)).filter((x): x is number => x != null);
  if (v.length < 3) return null;
  return { v: Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100), n: v.length, inBuy: v.filter(x => x === 0).length, inSell: v.filter(x => x === 1).length };
}

export type Light = 'ok' | 'no' | 'wait';
export interface Lights { market: Light; marketText: string; room: Light; roomText: string }

/** Two checks on a trade from one side of a market. Market: does the wider picture agree (the currency meter for a
 * currency pair, else the market's own group). Room: is the opposite area at least 3x the risk away. */
export function lights(m: RMarket, h: Horizon, side: Side, all: RMarket[]): Lights | null {
  const p = m.hz[h], z = p && (side === 'demand' ? p.d : p.s), opp = p && (side === 'demand' ? p.s : p.d);
  if (!p || !z) return null;
  const buy = side === 'demand', pr = pairOf(m.sym);
  let market: Light = 'wait', marketText = 'Not enough markets to judge';
  if (pr) {
    const cm = currencyMeter(all, h), a = cm.find(c => c.ccy === pr[0]), b = cm.find(c => c.ccy === pr[1]);
    if (a && b) {
      const edge = (b.v - a.v) * (buy ? 1 : -1);            // buy wants a cheap first currency and an expensive second one
      market = edge >= 15 ? 'ok' : edge <= -15 ? 'no' : 'wait';
      marketText = `${pr[0]} ${a.v} · ${pr[1]} ${b.v} on the currency meter: ${market === 'ok' ? 'agrees with a ' + sideWord(side) : market === 'no' ? 'against a ' + sideWord(side) : 'no clear lean'}`;
    }
  } else {
    const gi = groupIndex(all.filter(x => x.group === m.group && x.sym !== m.sym), h);
    if (gi) {
      market = (buy ? gi.v <= 40 : gi.v >= 60) ? 'ok' : (buy ? gi.v >= 60 : gi.v <= 40) ? 'no' : 'wait';
      marketText = `Its group sits at ${gi.v} of 100 (${gi.n} markets): ${market === 'ok' ? 'agrees with a ' + sideWord(side) : market === 'no' ? 'against a ' + sideWord(side) : 'no clear lean'}`;
    }
  }
  const r = Math.abs(z.p - z.x), g = opp ? (opp.p - z.p) * (buy ? 1 : -1) : null;
  const x = g != null && r > 0 ? g / r : null;
  const room: Light = x == null ? 'wait' : x >= 3 ? 'ok' : x < 2 ? 'no' : 'wait';
  const roomText = x == null ? 'No opposite area to measure against' : `Opposite area is ${x.toFixed(1)}x the risk away${room === 'ok' ? '' : room === 'no' ? ': too tight' : ': tight'}`;
  return { market, marketText, room, roomText };
}

// ─── wall: groups, sort, search ──────────────────────────────────────────────────────────────────────────────────────

export const GROUP_TABS = [
  { id: 'ftmo', label: 'My FTMO list' }, { id: 'all', label: 'All' }, { id: 'fx', label: 'Forex' }, { id: 'metal', label: 'Metals' },
  { id: 'index', label: 'Indices' }, { id: 'commodity', label: 'Commodities' }, { id: 'crypto', label: 'Crypto' },
] as const;
export type GroupId = (typeof GROUP_TABS)[number]['id'] | 'watch';

export function inGroup(m: RMarket, g: GroupId, watch: string[] = []): boolean {
  switch (g) {
    case 'all': return true;
    case 'ftmo': return m.ftmo;
    case 'watch': return watch.includes(m.sym);
    case 'fx': return m.cls === 'major' || m.cls === 'cross' || m.cls === 'exotic';
    case 'metal': return m.group === 'METALS';
    case 'index': return m.group === 'INDICES' || m.group === 'FX INDEX';
    case 'commodity': return m.group === 'COMMODITIES' || m.group === 'ENERGY';
    case 'crypto': return m.cls === 'crypto';
  }
}

export type SortId = 'near' | 'az' | 'buy' | 'sell';
export const SORTS: { value: SortId; label: string }[] = [{ value: 'near', label: 'Closest to an area' }, { value: 'buy', label: 'Buy side first' }, { value: 'sell', label: 'Sell side first' }, { value: 'az', label: 'A to Z' }];

export function wall(markets: RMarket[], h: Horizon, g: GroupId, sort: SortId, q = '', watch: string[] = []): { m: RMarket; g: Gauge }[] {
  const needle = q.trim().toUpperCase();
  const rows = markets.filter(m => m.hz[h] && inGroup(m, g, watch) && (!needle || m.sym.includes(needle))).map(m => ({ m, g: gauge(m.px, m.hz[h]!) }));
  const key = (r: { g: Gauge }) => (sort === 'buy' ? (r.g.pos ?? (r.g.dPct != null ? 0.5 : 2)) : sort === 'sell' ? -(r.g.pos ?? (r.g.sPct != null ? 0.5 : -2)) : r.g.near);
  return rows.sort((a, b) => (sort === 'az' ? 0 : key(a) - key(b)) || a.m.sym.localeCompare(b.m.sym));
}

// ─── results log ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface RSetup {
  id: string; sym: string; hz: Horizon; side: Side; tf: string; e: number; x: number; fresh: boolean; strong: boolean;
  t: (number | null)[]; hit: number; o: string; n: number; r: '' | 'stop' | 'target' | 'time'; c: string;
}
export interface RTally { n: number; t1: number; t2: number; t3: number; stop: number }
export interface RadarLog { since: string; updated: string; open: RSetup[]; closed: RSetup[] }

function setup(v: unknown): RSetup | null {
  const o = obj(v), e = num(o.e), x = num(o.x), hz = str(o.hz) as Horizon;
  if (e == null || x == null || !HORIZONS.includes(hz) || !str(o.sym)) return null;
  const r = str(o.r);
  return { id: str(o.id), sym: str(o.sym), hz, side: o.side === 'supply' ? 'supply' : 'demand', tf: str(o.tf), e, x, fresh: !!o.fresh, strong: !!o.st,
    t: arr(o.t).map(num), hit: num(o.hit) ?? 0, o: str(o.o), n: num(o.n) ?? 0, r: r === 'stop' || r === 'target' || r === 'time' ? r : '', c: str(o.c) };
}

export function parseLog(js: unknown): RadarLog | null {
  const o = obj(js);
  if (!Array.isArray(o.closed) && !Array.isArray(o.open)) return null;
  const list = (v: unknown) => arr(v).map(setup).filter((s): s is RSetup => !!s);
  return { since: str(o.since), updated: str(o.updated), open: list(o.open), closed: list(o.closed) };
}

/** Finished setups that ended at the stop or the last target (timed-out ones are left out of the rates). */
export function tally(list: RSetup[]): RTally {
  const c = list.filter(s => s.r === 'stop' || s.r === 'target');
  return { n: c.length, t1: c.filter(s => s.hit >= 1).length, t2: c.filter(s => s.hit >= 2).length, t3: c.filter(s => s.hit >= 3).length, stop: c.filter(s => s.hit === 0).length };
}
export const pct = (a: number, n: number) => (n ? Math.round((a / n) * 100) : null);
/** 'Reached target 2, then stopped' / 'Stopped' / 'Reached all 3 targets' / 'Open · target 1 reached'. */
export function outcomeText(s: RSetup): string {
  const last = s.t.filter(t => t != null).length;
  if (!s.r) return s.hit ? `Open · target ${s.hit} reached` : 'Open';
  if (s.r === 'target') return last > 1 ? `Reached all ${last} targets` : 'Reached target 1';
  if (s.r === 'time') return s.hit ? `Timed out after target ${s.hit}` : 'Timed out';
  return s.hit ? `Reached target ${s.hit}, then stopped` : 'Stopped';
}

// ─── watchlist (this browser) ────────────────────────────────────────────────────────────────────────────────────────

const WATCH_KEY = 'rfx.radar.watch';
export function loadWatch(): string[] {
  try { const v = JSON.parse(localStorage.getItem(WATCH_KEY) ?? '[]'); return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []; } catch { return []; }
}
export function saveWatch(list: string[]) { try { localStorage.setItem(WATCH_KEY, JSON.stringify(list)); } catch { /* private mode */ } }

export const px = (v: number | null | undefined, nd = 5) => (v == null ? '—' : v.toLocaleString('en-US', { minimumFractionDigits: nd, maximumFractionDigits: nd }));
export const awayText = (p: number | null) => (p == null ? 'none' : p <= 0 ? 'inside' : `${p < 10 ? p.toFixed(1) : Math.round(p)}% away`);
