// The owner's zones and trend lines (2026-12-02), ported line by line from tools/stock_scanner/ownerzones.py (detect,
// strong) and tools/stock_scanner/linechart.py (pivots, line, history): the rules BotView draws and the new-area alerts
// use. The bot's chart pictures and arrival reading run on these.
//   zones   the whole pause before the move (bodies near edge, wicks far edge), known when the move closes, broken by
//           the first WICK through the far edge.
//   lines   swings read off the closes (line chart), pivots on the wicks, two real pivots, kept until a candle closes
//           beyond the line.
// Parity: src/core/telegramOwnerParity.test.ts replays tools/telegram_bot/parity/owner_fixtures.json (written by
// tools/telegram_bot/parity/make_owner_fixtures.py from the Python) and requires identical zones, pivots and lines.
// Index convention as zonecore.Series: shift 0 = the phantom bar, 1 = the newest closed bar, larger = older. Pure.
import type { Series, Zone } from './zonecore.ts';
import type { ZvLine, ZvResult } from './zvTrend.ts';

export const OZ = { maxBase: 6, ratio: 1.2, maxH: 1.5, baseBig: 1.3, small: 1.0, maxLegs: 4, lookback: 200 } as const;

/** ownerzones.detect(): every zone, oldest first, removed ones included. */
export function detectOwner(S: Series, lookback: number = OZ.lookback): Zone[] {
  const atrv = (j: number) => S.atr(j) || S.atr(1);
  const pause = (j: number) => S.rng(j) > 0 && S.basing(j) && S.rng(j) <= OZ.baseBig * atrv(j);
  const bo = (x: number) => Math.min(S.O[x], S.C[x]), bc = (x: number) => Math.max(S.O[x], S.C[x]);
  const out: Zone[] = [];
  for (let L = Math.min(lookback, S.n - OZ.maxBase - 3); L > 0; L--) {
    const d = S.cdir(L);
    if (d === 0 || S.rng(L) <= 0 || pause(L)) continue;
    if (L + 1 < S.n && S.cdir(L + 1) === d && !pause(L + 1)) continue;   // not the first candle of the move
    let last = L;
    while (last - 1 >= 1 && L - (last - 1) < OZ.maxLegs && S.cdir(last - 1) === d && !pause(last - 1)) last--;
    const atr = atrv(L);
    let best: { end: number; k: number; prox: number; dist: number; lr: number } | null = null;
    for (let end = L; end >= last; end--) {                              // the shortest move clearly bigger than the pause
      let mh = -Infinity, ml = Infinity;
      for (let x = end; x <= L; x++) { mh = Math.max(mh, S.H[x]); ml = Math.min(ml, S.L[x]); }
      const lr = mh - ml;
      let k = 0, prox = 0, dist = 0;
      while (k < OZ.maxBase && L + 1 + k < S.n) {
        const b = L + 1 + k;
        if (S.rng(b) * OZ.ratio > lr) break;
        if (k > 0 && !pause(b)) {
          if (S.basing(b) || S.rng(b) > OZ.small * atr) break;           // an oversized candle: a move
          if (!S.basing(b - 1) && S.cdir(b - 1) === S.cdir(b)) break;    // two in a row the same way: a move
          let blo = Infinity, bhi = -Infinity;
          for (let x = L + 1; x < b; x++) { blo = Math.min(blo, bo(x)); bhi = Math.max(bhi, bc(x)); }
          if (bc(b) < blo || bo(b) > bhi) break;                         // its body is outside the pause's bodies
        }
        let px: number, ds: number;
        if (d > 0) {
          px = -Infinity; ds = Infinity;
          for (let x = L + 1; x <= b; x++) { px = Math.max(px, bc(x)); ds = Math.min(ds, S.L[x]); }
          ds = Math.min(ds, S.L[L]);
        } else {
          px = Infinity; ds = -Infinity;
          for (let x = L + 1; x <= b; x++) { px = Math.min(px, bo(x)); ds = Math.max(ds, S.H[x]); }
          ds = Math.max(ds, S.H[L]);
        }
        if (Math.abs(px - ds) > OZ.maxH * atr) break;
        prox = px; dist = ds; k++;
      }
      if (k > 0) { best = { end, k, prox, dist, lr }; break; }
    }
    if (!best) continue;
    const { end, k, prox, lr } = best;
    let dist = best.dist;
    const t = L + k + 1;                                                 // the candle before the pause: at a turn its wick is the extreme
    if (t < S.n && S.cdir(t) === -d) {
      const ext = d > 0 ? S.L[t] : S.H[t];
      if ((d > 0 ? ext < dist : ext > dist) && Math.abs(prox - ext) <= OZ.maxH * atr) dist = ext;
    }
    const sa = end - 1, sa1 = Math.max(sa, 1);
    let mb = -Infinity;
    for (let x = L + 1; x <= L + k; x++) mb = Math.max(mb, S.rng(x));
    const z: Zone = { tf: S.tf, dir: d, prox, dist, legBar: L, baseN: k, saBar: sa1, legRatio: lr / (mb || lr || 1), cont: L + 1 + k < S.n ? S.cdir(L + 1 + k) === d : false,
      tested: false, testedBar: -1, removed: false, removedBar: -1, baseStart: S.T[L + k], made: S.T[sa1] };
    for (let j = sa; j > 0; j--) {
      if (d > 0 ? S.L[j] < dist : S.H[j] > dist) { z.removed = true; z.removedBar = j; break; }   // a WICK through the far edge
      if (!z.tested && (d > 0 ? S.L[j] <= prox : S.H[j] >= prox)) { z.tested = true; z.testedBar = j; }
    }
    out.push(z);
  }
  return out;
}

/** ownerzones.strong(): the zone's move away removed at least one opposite zone. */
export const strongOwner = (zones: Zone[], z: Zone, within = 8) =>
  zones.some(y => y.dir === -z.dir && y.removed && z.legBar - within <= y.removedBar && y.removedBar <= z.legBar);

// ---- trend lines: linechart.py -----------------------------------------------------------------------------------------
export const LC = { k: 2.0, lookback: 300, wick: 2, topArea: 2.5, breakTol: 0.1, minRise: 1.0, minSlope: 0.015, history: 3 } as const;
export interface LcPiv { bar: number; p: number; t: number; real: boolean; conf: number }
/** A line-chart line: a ZvLine (cuts 0; brokenAt -1 = live) + mom = his momentum line (the top -> the first lower peak). */
export type LcLine = ZvLine & { brokenAt: number; mom: boolean };
const slope = (t: LcLine) => (t.pb - t.pa) / Math.max(1, t.a - t.b);
const at = (t: LcLine, j: number) => t.pb + slope(t) * (t.b - j);

/** linechart.pivots(): the line-chart swings, oldest first. */
export function lcPivots(S: Series, k: number = LC.k, lookback: number = LC.lookback): LcPiv[] {
  const C = S.C, bars = Math.min(S.n - 3, lookback);
  if (bars <= 20) return [];
  const zz: [number, number][] = [];
  let hi = bars, lo = bars, d = 0;
  for (let j = bars - 1; j > 0; j--) {
    const a = S.atr(j) || S.atr(1);
    if (C[j] > C[hi]) hi = j;
    if (C[j] < C[lo]) lo = j;
    if (d >= 0 && C[hi] - C[j] >= k * a && hi > j) { zz.push([hi, 1]); d = -1; lo = j; hi = j; }
    else if (d <= 0 && C[j] - C[lo] >= k * a && lo > j) { zz.push([lo, -1]); d = 1; hi = j; lo = j; }
  }
  const out: LcPiv[] = [];
  for (let i = 0; i < zz.length; i++) {
    const [b, t] = zz[i];
    let real = false, conf = -1;
    if (i > 0) {
      const pv = zz[i - 1][0], end = i + 2 < zz.length ? zz[i + 2][0] : 0;
      for (let q = b - 1; q > end; q--) if (t > 0 ? C[q] < C[pv] : C[q] > C[pv]) { real = true; conf = q; break; }
    }
    let wb = b;
    for (let w = Math.max(1, b - LC.wick); w <= Math.min(S.n - 1, b + LC.wick); w++) if (t > 0 ? S.H[w] > S.H[wb] : S.L[w] < S.L[wb]) wb = w;
    out.push({ bar: wb, p: t > 0 ? S.H[wb] : S.L[wb], t, real, conf });
  }
  return out;
}

const past = (S: Series, t: LcLine, j: number) => {
  const tol = LC.breakTol * (S.atr(j) || S.atr(1));
  return t.dir > 0 ? S.C[j] < at(t, j) - tol : S.C[j] > at(t, j) + tol;
};
const brokenAt = (S: Series, t: LcLine) => { for (let j = t.b - 1; j > 0; j--) if (past(S, t, j)) return j; return -1; };
function clean(S: Series, t: LcLine): boolean {
  const ab = Math.max(S.atr(t.b) || S.atr(1), 1e-12);
  if (Math.abs(t.pb - t.pa) < LC.minRise * ab || Math.abs(slope(t)) < LC.minSlope * ab) return false;
  for (let j = t.a - 1; j > t.b; j--) if (past(S, t, j)) return false;
  return true;
}

/** linechart.line(): the line of side d (-1 over the peaks, +1 under the valleys): live, the last broken one, or null. */
export function lcLine(S: Series, piv: LcPiv[], d: number, start: number | null = null, end = 1): LcLine | null {
  if (start == null) {
    start = Math.min(S.n - 1, LC.lookback);
    for (let i = piv.length - 1; i >= 0; i--) if (piv[i].t === d && piv[i].real) { start = piv[i].bar; break; }
  }
  if (start - end < 3) return null;
  const X = d < 0 ? S.H : S.L;
  let top = start - 1;
  for (let j = start - 1; j >= end; j--) if (d < 0 ? X[j] > X[top] : X[j] < X[top]) top = j;
  const beyond = (a: number, b: number) => (d < 0 ? a >= b : a <= b);
  const area = LC.topArea * (S.atr(top) || S.atr(1));
  const edge = d < 0 ? X[top] - area : X[top] + area;
  let live: LcLine | null = null, last: LcLine | null = null;
  let p1: { bar: number; p: number } = { bar: top, p: X[top] }, alone = true;
  for (const p of piv) {
    if (p.t !== -d || p.bar > top || p.bar < end) continue;
    if (beyond(p.p, edge)) {                                             // still the topping area: its last peak is pivot 1
      if (!live && p.bar < p1.bar) { p1 = p; alone = false; }
      continue;
    }
    if (live) {
      if (live.brokenAt > 0 && live.brokenAt > p.bar) { last = live; live = null; }   // it broke before this peak formed
      else continue;                                                     // the line stands: this peak does not move it
    }
    if (!p.real) continue;
    const t: LcLine = { dir: d, a: p1.bar, b: p.bar, pa: p1.p, pb: p.p, cuts: 0, brokenAt: -1, mom: alone };
    if (clean(S, t)) { t.brokenAt = brokenAt(S, t); live = t; }
  }
  return live ?? last;
}

/** linechart.history(): the line of the current move and of the `moves` moves before it, newest first. */
export function lcHistory(S: Series, piv: LcPiv[], d: number, moves: number = LC.history): LcLine[] {
  const marks = piv.filter(p => p.t === d && p.real).map(p => p.bar);
  const out: LcLine[] = [];
  const cur = lcLine(S, piv, d);
  if (cur) out.push(cur);
  for (let k = 1; k <= moves; k++) {
    if (marks.length <= k) break;
    const old = lcLine(S, piv, d, marks[marks.length - k - 1], marks[marks.length - k]);
    if (old && !out.some(x => x.a === old.a && x.b === old.b)) out.push(old);
  }
  return out;
}

/** The chart / arrival reading in zvLines' shape: up / dn = the live line of each side, upX / dnX = the newest broken
 *  one (the current move's, else an earlier move's), pivots = the real swings. mom is never set: a momentum line is
 *  the side's own line with `mom` true (drawn red). */
export function lcLines(S: Series): ZvResult {
  const piv = lcPivots(S);
  const res: ZvResult = { pivots: piv.filter(p => p.real).map(p => ({ bar: p.bar, p: p.p, t: p.t, conf: p.conf })), up: null, dn: null, upX: null, dnX: null, why: { up: 'none', dn: 'none' }, mom: null };
  for (const d of [1, -1]) {
    const h = lcHistory(S, piv, d);
    const live = h.length && h[0].brokenAt < 0 ? h[0] : null;
    const brk = h.filter(t => t.brokenAt > 0).sort((x, y) => x.brokenAt - y.brokenAt)[0] ?? null;
    if (d > 0) { res.up = live; res.upX = brk; res.why.up = live ? 'ok' : brk ? `broken at shift ${brk.brokenAt}` : 'none'; }
    else { res.dn = live; res.dnX = brk; res.why.dn = live ? 'ok' : brk ? `broken at shift ${brk.brokenAt}` : 'none'; }
  }
  return res;
}
