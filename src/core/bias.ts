// The bigger picture behind a symbol (owner 2026-12-07): weekly futures positioning (COT, public/fx/cot.json, written
// by tools/cot/cot.py from the CFTC report) and seasonality (public/fx/season.json for forex / metals / CFDs, the stock
// shard's `season` for stocks; tools/stock_scanner/season.py). Same mapping and wording as the alerts
// (tools/fx_scanner/fxbias.py). Pure.
export const COT_URL = '/fx/cot.json';
export const SEASON_URL = '/fx/season.json';
export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export interface CotGroup { net: number; chg: number; i26: number | null; i156: number | null }
export interface CotMarket { date: string; name: string; oi: number; weeks: number; comm: CotGroup; spec: CotGroup; small: CotGroup }
export interface CotFile { generated: string; markets: Record<string, CotMarket> }
/** 12 rows, January first: [avg % 10y, years up, years, avg % 20y, years up, years]. */
export type SeasonRows = number[][];
export interface SeasonFile { generated: string; symbols: Record<string, SeasonRows> }

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const group = (v: unknown): CotGroup | null => {
  const o = v as Record<string, unknown> | null;
  const net = num(o?.net);
  return net == null ? null : { net, chg: num(o?.chg) ?? 0, i26: num(o?.i26), i156: num(o?.i156) };
};
export function parseCot(js: unknown): CotFile | null {
  const o = js as { generated?: unknown; markets?: Record<string, Record<string, unknown>> } | null;
  if (!o || typeof o !== 'object' || !o.markets || typeof o.markets !== 'object') return null;
  const markets: Record<string, CotMarket> = {};
  for (const [k, m] of Object.entries(o.markets)) {
    const comm = group(m?.comm), spec = group(m?.spec), small = group(m?.small);
    if (!comm || !spec || !small) continue;
    markets[k] = { date: String(m.date ?? ''), name: String(m.name ?? k), oi: num(m.oi) ?? 0, weeks: num(m.weeks) ?? 0, comm, spec, small };
  }
  return { generated: String(o.generated ?? ''), markets };
}
export const seasonRows = (v: unknown): SeasonRows | null =>
  (Array.isArray(v) && v.length === 12 && v.every(r => Array.isArray(r) && r.length >= 6 && r.every(x => typeof x === 'number')) ? (v as SeasonRows) : null);
export function parseSeason(js: unknown): SeasonFile | null {
  const o = js as { generated?: unknown; symbols?: Record<string, unknown> } | null;
  if (!o || typeof o !== 'object' || !o.symbols || typeof o.symbols !== 'object') return null;
  const symbols: Record<string, SeasonRows> = {};
  for (const [k, v] of Object.entries(o.symbols)) { const r = seasonRows(v); if (r) symbols[k] = r; }
  return { generated: String(o.generated ?? ''), symbols };
}

const CCY = ['EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'NZD', 'MXN', 'ZAR'];
const METAL: Record<string, string> = { XAU: 'GOLD', XAG: 'SILVER', XPT: 'PLATINUM', XPD: 'PALLADIUM', XCU: 'COPPER' };
const DIRECT: Record<string, string> = { USDX: 'USD', DXY: 'USD', COPPER: 'COPPER', SPOTCRUDE: 'CRUDE', USOIL: 'CRUDE', SPOTBRENT: 'BRENT', UKOIL: 'BRENT',
  NATGAS: 'NATGAS', HEATOIL: 'HEATOIL', US500: 'US500', NAS100: 'NAS100', US100: 'NAS100', US30: 'US30', US2000: 'US2000', JPN225: 'JPN225', JP225: 'JPN225',
  BTCUSD: 'BTC', ETHUSD: 'ETH', CORN: 'CORN', WHEAT: 'WHEAT', SOYBEANS: 'SOYBEANS', SOYBEAN: 'SOYBEANS', COFFEE: 'COFFEE', COCOA: 'COCOA', SUGAR: 'SUGAR', COTTON: 'COTTON' };
export const COT_LABEL: Record<string, string> = { EUR: 'Euro', GBP: 'British pound', JPY: 'Japanese yen', AUD: 'Australian dollar', CAD: 'Canadian dollar',
  CHF: 'Swiss franc', NZD: 'New Zealand dollar', MXN: 'Mexican peso', ZAR: 'South African rand', USD: 'US dollar index', GOLD: 'Gold', SILVER: 'Silver',
  PLATINUM: 'Platinum', PALLADIUM: 'Palladium', COPPER: 'Copper', CRUDE: 'US oil (WTI)', BRENT: 'Brent oil', NATGAS: 'Natural gas', HEATOIL: 'Heating oil',
  US500: 'S&P 500', NAS100: 'Nasdaq 100', US30: 'Dow Jones', US2000: 'Russell 2000', JPN225: 'Nikkei 225', BTC: 'Bitcoin', ETH: 'Ether', CORN: 'Corn',
  WHEAT: 'Wheat', SOYBEANS: 'Soybeans', COFFEE: 'Coffee', COCOA: 'Cocoa', SUGAR: 'Sugar', COTTON: 'Cotton' };

/** The futures markets behind a symbol: sign +1 = the symbol rises with that market, -1 = falls (the quote currency). */
export function cotLegs(sym: string): { key: string; sign: 1 | -1 }[] {
  const s = (sym || '').toUpperCase().split('.', 1)[0];
  if (DIRECT[s]) return [{ key: DIRECT[s], sign: 1 }];
  if (s.length !== 6) return [];
  const a = s.slice(0, 3), b = s.slice(3);
  const out: { key: string; sign: 1 | -1 }[] = [];
  if (METAL[a]) out.push({ key: METAL[a], sign: 1 });
  else if (CCY.includes(a)) out.push({ key: a, sign: 1 });
  else if (a !== 'USD') return [];
  if (CCY.includes(b)) out.push({ key: b, sign: -1 });
  else if (b !== 'USD') return METAL[a] ? out : [];
  return out;
}

export const cotIndex = (g: CotGroup) => g.i156 ?? g.i26;
/** At an end of its own 3-year range (the index, not the sign of the position): 'near 3-year high' / 'near 3-year low', else null. */
export const crowded = (g: CotGroup) => { const i = cotIndex(g); return i == null ? null : i >= 90 ? 'near 3-year high' : i <= 10 ? 'near 3-year low' : null; };
/** What the big funds' positions say for the SYMBOL: +1 up, -1 down, 0 mixed / unknown. */
export function cotLean(sym: string, cot: CotFile | null): number {
  const votes = cotLegs(sym).map(l => { const m = cot?.markets[l.key]; return m ? (m.spec.net >= 0 ? 1 : -1) * l.sign : 0; }).filter(v => v !== 0);
  if (!votes.length) return 0;
  return votes.every(v => v === 1) ? 1 : votes.every(v => v === -1) ? -1 : 0;
}

export interface SeasonMonth { avg: number; up: number; n: number }
/** A month's reading over the longest window with at least 5 years (20 years first); null = too little history. */
export function seasonMonth(rows: SeasonRows | null | undefined, month: number): SeasonMonth | null {
  const r = rows?.[month - 1];
  if (!r) return null;
  for (const k of [3, 0]) if (r[k + 2] >= 5) return { avg: r[k], up: r[k + 1], n: r[k + 2] };
  return null;
}
/** +1 the month usually rises (more up years and a positive average), -1 usually falls, 0 no clear lean. */
export const seasonLean = (m: SeasonMonth | null) => (!m ? 0 : m.up * 2 > m.n && m.avg > 0 ? 1 : m.up * 2 < m.n && m.avg < 0 ? -1 : 0);
export const seasonText = (m: SeasonMonth, month: number) => `${MONTH_NAMES[month - 1]}: up ${m.up} of ${m.n} years, average ${m.avg >= 0 ? '+' : ''}${m.avg.toFixed(1)}%`;
export const compact = (v: number) => { const a = Math.abs(v); return `${v < 0 ? '−' : ''}${a >= 1e6 ? `${(a / 1e6).toFixed(2)}M` : a >= 1e3 ? `${(a / 1e3).toFixed(1)}k` : String(Math.round(a))}`; };
