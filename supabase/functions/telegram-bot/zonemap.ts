// RamanFX ZoneMap engine (TypeScript): a line-for-line port of tools/stock_scanner/zonemap.py (the TradingView
// indicator RamanFX ZoneMap 3.27). Parity: src/core/telegramZoneMapParity.test.ts against
// tools/telegram_bot/parity/zonemap_fixtures.json (make_zonemap_fixtures.py). Bars oldest first, closed only.
import type { Series, Zone } from './zonecore.ts';
import type { ZvLine, ZvResult } from './zvTrend.ts';

export type ZmBar = [string, number, number, number, number];   // label, open, high, low, close
export interface ZmZone { dir: number; far: number; near: number; base: number; move: number; broken: number | null; tested: number | null; opp_n: number; base_n: number; move_x: number; stay: number; why: string[] }
export interface ZmLine { sg: number; a: number; pa: number; b: number; pb: number; slope: number; start: number; end: number | null; broken: boolean }
export interface ZmAth { k: number; a: number; b: number | null; p: number }
export interface ZmResult { zones: ZmZone[]; lines: ZmLine[]; ath: ZmAth[]; ath_run: Record<string, ZmAth> }

export const ZM = {
  stay: 3, move: 1.75, leg: 2.0, minH: 0.5, oppStay: 4, walkBig: 1.5, walkLoc: 1.0, walkCont: 2.5,
  zzR: 0.4, zzW: 100, zzSp: 10, lRmin: 0.40, lRmax: 0.90, lDrop: 0.75, lGap: 10, lSmin: 0.04, lGmax: 500, lN: 2,
  athGap: 5, athPb: 2.0,
} as const;
const HIGH_TFS = ['W1', 'MN', '1W', '1M', '3M', '6M', '12M'];
const MONTHLY_TFS = ['MN', '1M', '3M', '6M', '12M'];

function trOf(b: ZmBar[]): number[] {
  const out = [b[0][2] - b[0][3]];
  for (let i = 1; i < b.length; i++) out.push(Math.max(b[i][2], b[i - 1][4]) - Math.min(b[i][3], b[i - 1][4]));
  return out;
}
function atr14(b: ZmBar[]): number[] {
  const tr = trOf(b), out: number[] = [];
  let s = 0;
  for (let i = 0; i < b.length; i++) { s += tr[i]; if (i >= 14) s -= tr[i - 14]; out.push(s / Math.min(14, i + 1)); }
  return out;
}
export function atr100(b: ZmBar[]): number[] {
  const tr = trOf(b), c = [0];
  for (const x of tr) c.push(c[c.length - 1] + x);
  return b.map((_, i) => (c[i + 1] - c[Math.max(0, i - 99)]) / (i + 1 - Math.max(0, i - 99)));
}
const sum = (a: number[], f: number, t: number) => { let s = 0; for (let i = f; i < t; i++) s += a[i]; return s; };
const maxOf = (a: number[], f: number, t: number) => { let m = -Infinity; for (let i = f; i < t; i++) m = Math.max(m, a[i]); return m; };
const minOf = (a: number[], f: number, t: number) => { let m = Infinity; for (let i = f; i < t; i++) m = Math.min(m, a[i]); return m; };

interface Cand { mv: number; dir: number; dist: number; prox: number; xd: number; xp: number; b0: number; xb0: number; nb: number;
  brk: number | null; stay: number; mvr: number; leg: number; e: number; opp: number; line: number; ath: boolean }

export function candidates(b: ZmBar[]): Cand[] {
  const n = b.length;
  const O = b.map(x => x[1]), H = b.map(x => x[2]), L = b.map(x => x[3]), C = b.map(x => x[4]);
  const atr = atr14(b);
  const bas = (i: number) => H[i] - L[i] <= 0 || Math.abs(C[i] - O[i]) <= 0.5 * (H[i] - L[i]);
  const cd = (i: number) => (C[i] > O[i] ? 1 : C[i] < O[i] ? -1 : 0);
  const preHi: number[] = [], preLo: number[] = [];
  let mh = -1e300, ml = 1e300;
  for (let i = 0; i < n; i++) { mh = Math.max(mh, H[i]); ml = Math.min(ml, L[i]); preHi.push(mh); preLo.push(ml); }
  const out: Cand[] = [];
  for (let o0 = 2; o0 < n; o0++) {
    let o = o0;
    const d = cd(o);
    let p = o - 1;
    const expl = H[o] - L[o] >= 1.5 * (H[p] - L[p]) && (d === 1 ? C[o] > H[p] : C[o] < L[p]);
    if (d === 0 || (bas(o) && !expl)) continue;
    let beyond = d === 1 ? C[o] > H[p] : C[o] < L[p];
    const oo = o;
    const big = (q: number) => {
      if (!(cd(q) === d && !bas(q))) return false;
      if (H[q] - L[q] >= ZM.walkBig * (atr[oo - 1] || 1)) return true;
      if (q >= 3 && Math.abs(C[q] - O[q]) >= ZM.walkLoc * ((H[q - 3] - L[q - 3]) + (H[q - 2] - L[q - 2]) + (H[q - 1] - L[q - 1])) / 3) return true;
      return q >= 1 && H[o0] - L[o0] >= ZM.walkCont * (atr[o0 - 1] || 1) && (d === 1 ? C[q] > H[q - 1] : C[q] < L[q - 1]);
    };
    if (big(p)) {
      let q = p;
      while (q > 1 && big(q) && o - q < 6) q--;
      if (big(q)) continue;
      o = q + 1; p = q;
      if (out.slice(-8).some(c => c.mv === o && c.dir === d)) continue;
      beyond = true;
    }
    const strong = cd(p) === -d || Math.abs(C[o] - O[o]) >= 1.5 * Math.abs(C[p] - O[p]) || H[o] - L[o] >= 1.5 * (H[p] - L[p]);
    if (!(beyond && (strong || o !== o0))) continue;
    const bh = H[p], bl = L[p];
    let aa = atr[o - 1] || (H[o] - L[o]);
    let tol = 0.1 * (atr[o] || (H[o] - L[o]));
    let j = p - 1, cnt = 1;
    while (cnt < 4 && j >= 0 && bas(j) && H[j] <= bh + tol && L[j] >= bl - tol) { j--; cnt++; }
    const b0 = j + 1;
    let bodyHi = Math.max(O[p], C[p]), bodyLo = Math.min(O[p], C[p]);
    let wHi: number | null = null, wLo: number | null = null;
    for (let k = b0; k <= p; k++) {
      const bt = Math.max(O[k], C[k]), bb = Math.min(O[k], C[k]);
      bodyHi = Math.max(bodyHi, bt); bodyLo = Math.min(bodyLo, bb);
      const h10 = maxOf(H, Math.max(0, k - 10), k + 1), l10 = minOf(L, Math.max(0, k - 10), k + 1);
      const hk = H[k] - bt <= 0.75 * aa || H[k] >= h10 ? H[k] : bt;
      const lk = bb - L[k] <= 0.75 * aa || L[k] <= l10 ? L[k] : bb;
      wHi = wHi == null ? hk : Math.max(wHi, hk); wLo = wLo == null ? lk : Math.min(wLo, lk);
    }
    let dist: number, prox: number;
    if (d === 1) { dist = Math.min(wLo as number, L[o]); prox = bodyHi; if (prox - dist < ZM.minH * aa) prox = Math.max(bh, H[p]); }
    else { dist = Math.max(wHi as number, H[o]); prox = bodyLo; if (dist - prox < ZM.minH * aa) prox = Math.min(bl, L[p]); }
    if ((prox - dist) * d <= 0) continue;
    const sb = (k: number) => H[k] - L[k] <= 0 || Math.abs(C[k] - O[k]) <= 0.55 * (H[k] - L[k]);
    aa = atr[o - 1] || (H[o] - L[o]); tol = 0.03 * aa;
    const q = o - 1;
    const ath = d === 1 ? (k: number) => L[k] <= preLo[k] : (k: number) => H[k] >= preHi[k];
    const wk = d === 1
      ? (k: number) => (Math.min(O[k], C[k]) - L[k] <= 1.0 * aa || ath(k) ? L[k] : Math.min(O[k], C[k]))
      : (k: number) => (H[k] - Math.max(O[k], C[k]) <= 1.0 * aa || ath(k) ? H[k] : Math.max(O[k], C[k]));
    let xd = d === 1 ? Math.min(wk(q), wk(o)) : Math.max(wk(q), wk(o));
    let xp = d === 1 ? Math.max(O[q], C[q]) : Math.min(O[q], C[q]);
    let m = 1;
    j = q - 1;
    if (sb(q)) {
      while (m < 3 && j >= 0 && sb(j)) {
        const bt = Math.max(O[j], C[j]), bb = Math.min(O[j], C[j]);
        if (bt > H[j + 1] + tol || bb < L[j + 1] - tol) break;
        xd = d === 1 ? Math.min(xd, wk(j)) : Math.max(xd, wk(j)); xp = d === 1 ? Math.max(xp, bt) : Math.min(xp, bb); m++; j--;
      }
    }
    if (Math.abs(xp - xd) < ZM.minH * aa) xp = xd + d * ZM.minH * aa;
    out.push({ mv: o, dir: d, dist, prox, xd, xp, b0, xb0: j + 1, nb: cnt, brk: null, stay: 0, mvr: 0, leg: 0, e: 0, opp: 0, line: 0, ath: false });
  }
  return out;
}

export function zigzag(b: ZmBar[], A: number[], minleg = 2.0): [number, number, number][] {
  const piv: [number, number, number][] = [];
  let d = 0, ei = 0, ep = 0, si = 0, sp = 0, lw = 0, hw = 0;
  const hi = (k: number) => b[k][2], lo = (k: number) => b[k][3];
  const W = ZM.zzW;
  for (let k = 1; k < b.length; k++) {
    if (d === 0) {
      if (hi(k) - lo(0) >= minleg * A[k]) { d = 1; si = 0; sp = lo(0); ei = k; ep = hi(k); piv.push([0, lo(0), -1]); continue; }
      if (hi(0) - lo(k) >= minleg * A[k]) { d = -1; si = 0; sp = hi(0); ei = k; ep = lo(k); piv.push([0, hi(0), 1]); continue; }
      continue;
    }
    if (d === 1) {
      if (hi(k) > ep) { ei = k; ep = hi(k); lw = Infinity; for (let m = Math.max(0, ei - W); m <= ei; m++) lw = Math.min(lw, lo(m)); }
      const leg = ep - (ei - si <= W ? sp : lw);
      let lastP = -1e9;
      for (let x = piv.length - 1; x >= 0; x--) if (piv[x][2] === 1) { lastP = piv[x][0]; break; }
      if (leg >= minleg * A[ei] && ep - lo(k) >= ZM.zzR * leg && ei - lastP >= ZM.zzSp) {
        piv.push([ei, ep, 1]); d = -1; si = ei; sp = ep; ei = k; ep = lo(k);
      } else if (leg >= minleg * A[ei] && ep - lo(k) >= ZM.zzR * leg && piv.length >= 2 && piv[piv.length - 2][2] === 1 && ep > piv[piv.length - 2][1]) {
        piv.pop(); piv.pop(); piv.push([ei, ep, 1]); d = -1; si = ei; sp = ep; ei = k; ep = lo(k);
      } else if (lo(k) < sp && piv.length >= 2) {
        piv.pop(); d = -1; si = piv[piv.length - 1][0]; sp = piv[piv.length - 1][1]; ei = k; ep = lo(k);
      }
    } else {
      if (lo(k) < ep) { ei = k; ep = lo(k); hw = -Infinity; for (let m = Math.max(0, ei - W); m <= ei; m++) hw = Math.max(hw, hi(m)); }
      const leg = (ei - si <= W ? sp : hw) - ep;
      let lastV = -1e9;
      for (let x = piv.length - 1; x >= 0; x--) if (piv[x][2] === -1) { lastV = piv[x][0]; break; }
      if (leg >= minleg * A[ei] && hi(k) - ep >= ZM.zzR * leg && ei - lastV >= ZM.zzSp) {
        piv.push([ei, ep, -1]); d = 1; si = ei; sp = ep; ei = k; ep = hi(k);
      } else if (leg >= minleg * A[ei] && hi(k) - ep >= ZM.zzR * leg && piv.length >= 2 && piv[piv.length - 2][2] === -1 && ep < piv[piv.length - 2][1]) {
        piv.pop(); piv.pop(); piv.push([ei, ep, -1]); d = 1; si = ei; sp = ep; ei = k; ep = hi(k);
      } else if (hi(k) > sp && piv.length >= 2) {
        piv.pop(); d = 1; si = piv[piv.length - 1][0]; sp = piv[piv.length - 1][1]; ei = k; ep = hi(k);
      }
    }
  }
  return piv;
}

function fractals(b: ZmBar[], n: number = ZM.lN): [number[], number[]] {
  const pk: number[] = [], vl: number[] = [];
  for (let c = n; c < b.length - n; c++) {
    let p = true, v = true;
    for (let k = c - n; k < c; k++) { if (!(b[c][2] > b[k][2])) p = false; if (!(b[c][3] < b[k][3])) v = false; }
    for (let k = c + 1; k <= c + n; k++) { if (!(b[c][2] >= b[k][2])) p = false; if (!(b[c][3] <= b[k][3])) v = false; }
    if (p) pk.push(c);
    if (v) vl.push(c);
  }
  return [pk, vl];
}

function pause(b: ZmBar[], sg: number, q: number, zzs: Set<number>): boolean {
  let a0: number | null = null;
  for (const k of zzs) if (k < q - 1 && (a0 == null || k > a0)) a0 = k;
  if (a0 == null || q - a0 > 300) return false;
  const argBest = (f: number, t: number, key: (m: number) => number) => {
    let bi: number | null = null, bv = -Infinity;
    for (let m = f; m < t; m++) { const v = key(m); if (bi == null || v > bv) { bi = m; bv = v; } }
    return bi;
  };
  if (sg === -1) {
    const a1 = argBest(a0, q, k => b[k][2]) as number;
    const mv = b[a1][2] - b[a0][3];
    const k = argBest(a0 + 1, a1 + 1, m => b[m][4] - b[m][1]);
    return k != null && b[k][4] - b[k][1] >= 0.5 * mv && 0.5 * mv > 0 && b[q][3] >= b[k][1];
  }
  const a1 = argBest(a0, q, k => -b[k][3]) as number;
  const mv = b[a0][2] - b[a1][3];
  const k = argBest(a0 + 1, a1 + 1, m => b[m][1] - b[m][4]);
  return k != null && b[k][1] - b[k][4] >= 0.5 * mv && 0.5 * mv > 0 && b[q][2] <= b[k][1];
}

interface LineCand { p2: number; sg: number; ai: number; ap: number; bj: number; bp: number; start: number; v1: number }

export function lineCandidates(b: ZmBar[], tf = ''): LineCand[] {
  const mon = MONTHLY_TFS.includes(tf);
  const leg2 = mon ? 2.5 : 3.0, smax = mon ? 0.35 : 0.25;
  const AT = atr100(b);
  const [pk, vl] = fractals(b);
  const out: LineCand[] = [];
  const zzp = zigzag(b, AT, HIGH_TFS.includes(tf) ? 1.5 : 2.0);
  for (const [sg, piv, opp] of [[1, pk, vl], [-1, vl, pk]] as [number, number[], number[]][]) {
    const H = sg === 1 ? (k: number) => b[k][2] : (k: number) => -b[k][3];
    const Lo = sg === 1 ? (k: number) => b[k][3] : (k: number) => -b[k][2];
    const Cl = sg === 1 ? (k: number) => b[k][4] : (k: number) => -b[k][4];
    const zzs = new Set(zzp.filter(z => z[2] === sg).map(z => z[0]));
    const zzo = new Set(zzp.filter(z => z[2] === -sg).map(z => z[0]));
    const near = (s: Set<number>, x: number) => s.has(x - 1) || s.has(x) || s.has(x + 1);
    for (const v of opp) {
      const vlv = Lo(v);
      let j: number | null = null, p2: number | null = null, best: number | null = null;
      for (let k = v + 1; k < Math.min(b.length, v + 600); k++) {
        if (Lo(k) < vlv) { j = k; break; }
        if (best == null || H(k) > best) { best = H(k); p2 = k; }
      }
      if (j == null || p2 == null || p2 - v < 1) continue;
      const J = j, P2 = p2;
      let run = -1e18;
      let chosen: [number, number, number, number] | null = null;
      const cands: [number, number, number, number][] = [];
      const earlier = piv.filter(q => q < v).reverse();
      for (let q of earlier) {
        if (H(q) <= run) continue;
        run = H(q);
        const p2s = new Set(out.filter(L => L.sg === sg).map(L => L.p2));
        if (!near(zzs, q)) {
          if (!p2s.has(q) || !near(zzo, v)) continue;
          if (pause(b, sg, q, zzs)) continue;
        }
        if (v - q > 300) break;
        const leg = H(q) - vlv;
        if (leg <= 0 || H(P2) >= H(q)) continue;
        const r = (H(P2) - vlv) / leg;
        if (r < ZM.lRmin) break;
        if (r > ZM.lRmax) continue;
        if (leg < leg2 * AT[P2] || H(q) - H(P2) < ZM.lDrop * AT[P2]) continue;
        if (minOf(Array.from({ length: P2 - q + 1 }, (_, i) => Lo(q + i)), 0, P2 - q + 1) < vlv) continue;
        let fixed = false;
        const tang = (k1: number) => { let bi = v + 1, bv = -Infinity; for (let k = v + 1; k < J; k++) { const s = (H(k) - H(k1)) / (k - k1); if (k === v + 1 || s > bv) { bi = k; bv = s; } } return bi; };
        const pokes = (k1: number, s2: number) => { for (let k = P2 + 1; k < J; k++) if (H(k) > H(k1) + s2 * (k - k1) + 1e-9) return true; return false; };
        const closes = (k1: number, s2: number) => { for (let k = P2 + 1; k <= J; k++) if (Cl(k) > H(k1) + s2 * (k - k1) + 1e-9) return true; return false; };
        let t2 = tang(q);
        let s2 = (H(P2) - H(q)) / (P2 - q);
        if (!pokes(q, s2)) t2 = P2;
        if (!closes(q, s2)) { t2 = P2; fixed = true; }
        if (H(q) - H(t2) < ZM.lDrop * AT[P2]) continue;
        let sl = (H(t2) - H(q)) / (t2 - q);
        const cuts = (k1: number, s: number, to: number) => { for (let k = k1 + 1; k < to; k++) if (H(k) > H(k1) + s * (k - k1) + 1e-9) return true; return false; };
        if (cuts(q, sl, t2)) {
          const q0 = q;
          let found: number | null = null;
          const ks = Array.from({ length: Math.max(0, v - q0 - 1) }, (_, i) => q0 + 1 + i);
          ks.sort((x, y) => (H(y) - H(x)) || (x - y));
          for (const k1 of ks) {
            t2 = tang(k1);
            s2 = (H(P2) - H(k1)) / (P2 - k1);
            if (!pokes(k1, s2)) t2 = P2;
            if (!closes(k1, s2)) { t2 = P2; fixed = true; }
            const s1 = (H(t2) - H(k1)) / (t2 - k1);
            if (!cuts(k1, s1, t2)) { found = k1; sl = s1; break; }
          }
          if (found == null) continue;
          q = found;
          if (H(q) - H(t2) < ZM.lDrop * AT[P2]) continue;
        }
        let bj = t2, bad = false;
        for (let k = t2 + 1; k <= J; k++) {
          if (Cl(k) > H(q) + sl * (k - q)) { bad = true; break; }
          if (H(k) > H(q) + sl * (k - q) && !fixed) { sl = (H(k) - H(q)) / (k - q); bj = k; }
        }
        if (bad || sl >= 0) continue;
        if (t2 - q < ZM.lGap || t2 - q > ZM.lGmax || Math.abs(sl) > smax * AT[P2] || Math.abs(sl) < ZM.lSmin * AT[P2]) continue;
        if (pause(b, sg, q, zzs)) continue;
        chosen = [q, sl, bj, t2]; cands.push(chosen);
        break;
      }
      if (cands.length) {
        const p2s = new Set(out.filter(L => L.sg === sg).map(L => L.p2));
        const ch = cands.filter(c => p2s.has(c[0]));
        if (ch.length) chosen = ch[0];
      }
      if (chosen) {
        const [q, sl, bj, t2] = chosen;
        const ap = sg === 1 ? b[q][2] : b[q][3];
        out.push({ p2: t2, sg, ai: q, ap, bj, bp: ap + (sg === 1 ? sl : -sl) * (bj - q), start: J, v1: v });
      }
    }
  }
  return out.map((L, i) => ({ L, i })).sort((x, y) => x.L.start - y.L.start || x.i - y.i).map(x => x.L);
}

interface RunLine extends LineCand { sl: number; end: number | null; brk: boolean }

export function runLines(b: ZmBar[], R: LineCand[]): [RunLine[], RunLine[]] {
  const segs: RunLine[] = [];
  let act: RunLine[] = [];
  let ri = 0;
  for (let t = 0; t < b.length; t++) {
    const x = b[t];
    for (const L of [...act]) {
      const sg = L.sg, v = L.ap + L.sl * (t - L.ai);
      if (sg === 1 ? x[3] - v > 0 : v - x[2] > 0) { L.end = t; L.brk = true; segs.push(L); act = act.filter(y => y !== L); }
    }
    while (ri < R.length && R[ri].start <= t) {
      const p: RunLine = { ...R[ri], sl: 0, end: null, brk: false };
      ri++;
      const sg = p.sg;
      p.sl = (p.bp - p.ap) / (p.bj - p.ai);
      if (act.some(L => L.ai === p.ai && L.bj === p.bj)) continue;
      if ([...segs, ...act].some(L => L.sg === sg && p.ai < L.ai && L.ai < p.bj)) continue;
      if ([...segs, ...act].some(L => L.sg === sg && L.ai === p.ai)) continue;
      for (const L of [...act]) {
        if (L.sg !== sg) continue;
        let e = t;
        if (L.p2 === p.ai || Math.abs(L.bj - p.ai) <= 1) e = Math.max(p.ai, L.ai + 1);
        else if (L.sl !== p.sl) {
          const xc = (p.ap - L.ap + L.sl * L.ai - p.sl * p.ai) / (L.sl - p.sl);
          if (Math.max(L.ai, p.ai) < xc && xc < t) e = Math.max(Math.trunc(xc), L.ai + 1);
        }
        L.end = e; segs.push(L); act = act.filter(y => y !== L);
      }
      for (const L of segs) {
        if (L.sg === sg && (L.p2 === p.ai || Math.abs(L.bj - p.ai) <= 1) && L.end != null && L.end > p.ai) L.end = Math.max(p.ai, L.ai + 1);
      }
      act.push(p);
    }
  }
  return [segs, act];
}

export function pickZones(b: ZmBar[], segs: RunLine[]): Cand[] {
  const n = b.length, Z = candidates(b), tr = trOf(b);
  const A = b.map((_, i) => sum(tr, Math.max(0, i - 13), i + 1) / Math.min(14, i + 1));
  for (const z of Z) {
    const d = z.dir;
    z.brk = null;
    for (let m = z.mv + 1; m < n; m++) if (d === 1 ? b[m][3] < z.xd : b[m][2] > z.xd) { z.brk = m; break; }
  }
  let mh = -1e300, ml = 1e300;
  const preHi: number[] = [], preLo: number[] = [];
  for (let i = 0; i < n; i++) { mh = Math.max(mh, b[i][2]); ml = Math.min(ml, b[i][3]); preHi.push(mh); preLo.push(ml); }
  for (const z of Z) {
    const i = z.mv, d = z.dir, px = z.xp, lo = Math.min(z.xd, px), hi = Math.max(z.xd, px), hz = hi - lo;
    let ext = d === 1 ? b[i][2] : b[i][3], e = Math.min(n - 1, i + 10);
    for (let m = i; m < Math.min(n, i + 11); m++) {
      ext = d === 1 ? Math.max(ext, b[m][2]) : Math.min(ext, b[m][3]);
      const mv = Math.abs(ext - px), back = d === 1 ? ext - b[m][3] : b[m][2] - ext;
      if (m > i + 2 && mv > 0 && back >= 0.4 * mv) { e = m; break; }
    }
    let e3 = d === 1 ? -Infinity : Infinity;
    for (let m = i; m < Math.min(n, i + 3); m++) e3 = d === 1 ? Math.max(e3, b[m][2]) : Math.min(e3, b[m][3]);
    z.mvr = hz > 0 ? (e3 - px) * d / hz : 0;
    z.stay = 10;
    for (let m = i + 1; m < Math.min(n, i + 11); m++) if (d === 1 ? b[m][3] <= px : b[m][2] >= px) { z.stay = m - i; break; }
    z.leg = A[i - 1] > 0 ? Math.abs(ext - px) / A[i - 1] : 0;   // flat candles (no range): no move
    z.e = e;
  }
  const out: Cand[] = [];
  for (const z of [...Z].sort((x, y) => x.mv - y.mv)) {
    const i = z.mv, d = z.dir, e = z.e, zb = z.brk != null ? z.brk : n;
    z.opp = Z.filter(y => y.stay >= ZM.oppStay + 1 && y.dir === -d && y.brk != null && y.mv < i && i <= y.brk && y.brk <= e).length;
    const touch = (L: RunLine) => {
      if (z.xb0 < L.ai) return false;
      for (let q = z.xb0; q < i; q++) {
        const v = L.ap + L.sl * (q - L.ai);
        if (d === 1 && b[q][2] > v + 0.1 * A[q]) return false;
        if (d === -1 && b[q][3] < v - 0.1 * A[q]) return false;
      }
      return true;
    };
    z.line = segs.filter(L => L.brk && L.sg === d && L.end != null && i <= L.end && L.end <= Math.min(i + 20, zb) && touch(L)).length;
    let ex = d === 1 ? -Infinity : Infinity;
    for (let m = i; m <= e; m++) ex = d === 1 ? Math.max(ex, b[m][2]) : Math.min(ex, b[m][3]);
    z.ath = d === 1 ? ex > preHi[i - 1] : ex < preLo[i - 1];
    const ok = z.stay >= ZM.stay && z.mvr >= ZM.move && z.leg >= ZM.leg;
    if (ok && (z.opp || z.line || z.ath)) out.push(z);
  }
  const lh = (z: Cand): [number, number] => [Math.min(z.xd, z.xp), Math.max(z.xd, z.xp)];
  const keep: Cand[] = [];
  for (const z of [...out].sort((x, y) => y.mv - x.mv)) {
    const [lo, hi] = lh(z);
    let hide = false;
    for (const k of keep) {
      if (k.dir !== z.dir) continue;
      const [klo, khi] = lh(k), dm = k.mv - z.mv, ov = Math.min(hi, khi) - Math.max(lo, klo);
      if ((dm <= 3 && -ov <= Math.max(khi - klo, A[k.mv - 1])) || (dm <= 6 && ov > 0)) hide = true;
    }
    if (!hide) keep.push(z);
  }
  const fin: Cand[] = [];
  for (const z of [...keep].sort((x, y) => x.mv - y.mv)) {
    const [lo, hi] = lh(z);
    if (fin.some(k => k.dir === z.dir && (k.brk == null || k.brk > z.mv) && z.mv - k.mv > 6 && Math.min(hi, lh(k)[1]) - Math.max(lo, lh(k)[0]) >= 0.2 * (hi - lo))) continue;
    fin.push(z);
  }
  return fin;
}

export function athLines(b: ZmBar[], start = 0): [ZmAth[], Record<string, ZmAth>] {
  const A = atr14(b), H = b.map(x => x[2]), L = b.map(x => x[3]);
  const out: ZmAth[] = [], run: Record<string, ZmAth> = {};
  if (start >= b.length) return [out, run];
  for (const k of [1, -1]) {
    let ei = start, ep = k === 1 ? H[start] : L[start], ext = k === 1 ? L[start] : H[start];
    for (let i = start + 1; i < b.length; i++) {
      const v = k === 1 ? H[i] : L[i];
      if (k === 1 ? v > ep : v < ep) {
        if (i - ei >= ZM.athGap && (k === 1 ? ep - ext : ext - ep) >= ZM.athPb * A[ei]) out.push({ k, a: ei, b: i, p: ep });
        ei = i; ep = v; ext = k === 1 ? L[i] : H[i];
      } else ext = k === 1 ? Math.min(ext, L[i]) : Math.max(ext, H[i]);
    }
    if (b.length - 1 - ei >= ZM.athGap && (k === 1 ? ep - ext : ext - ep) >= ZM.athPb * A[ei]) run[String(k)] = { k, a: ei, b: null, p: ep };
  }
  return [out.map((x, i) => ({ x, i })).sort((p, q) => (p.x.b as number) - (q.x.b as number) || p.i - q.i).map(p => p.x), run];
}

export function analyse(b: ZmBar[], tf = '', athStart = 0): ZmResult {
  if (b.length < 30) return { zones: [], lines: [], ath: [], ath_run: {} };
  const R = lineCandidates(b, tf);
  const [segs, act] = runLines(b, R);
  const Z = pickZones(b, segs);
  const zones: ZmZone[] = Z.map(z => {
    const d = z.dir, near = z.xp, end = z.brk != null ? z.brk : b.length;
    let tested: number | null = null;
    for (let k = z.mv + 1; k < end; k++) if (d === 1 ? b[k][3] <= near : b[k][2] >= near) { tested = k; break; }
    return { dir: d, far: z.xd, near, base: z.xb0, move: z.mv, broken: z.brk, tested, opp_n: z.opp, base_n: z.mv - z.xb0, move_x: Math.round(z.mvr * 100) / 100, stay: z.stay,
      why: ([['opp', z.opp], ['line', z.line], ['ath', z.ath]] as [string, number | boolean][]).filter(w => w[1]).map(w => w[0]) };
  });
  const lines: ZmLine[] = [...segs, ...act].map((L, i) => ({ L, i })).sort((x, y) => x.L.ai - y.L.ai || x.i - y.i)
    .map(({ L }) => ({ sg: L.sg, a: L.ai, pa: L.ap, b: L.bj, pb: L.bp, slope: L.sl, start: L.start, end: L.end, broken: L.brk }));
  const [ath, run] = athLines(b, athStart);
  return { zones, lines, ath, ath_run: run };
}

export const lineAt = (L: ZmLine, i: number) => L.pa + L.slope * (i - L.a);

// ---------- adapters for the bot's chart / arrival code (shift-indexed Series: shift 1 = newest closed candle) ----------
export function seriesBars(S: Series): ZmBar[] {
  const out: ZmBar[] = [];
  for (let i = S.n - 1; i >= 1; i--) out.push([S.T[i], S.O[i], S.H[i], S.L[i], S.C[i]]);
  return out;
}
const cache = new WeakMap<Series, ZmResult>();
export function analyseSeries(S: Series): ZmResult {
  let r = cache.get(S);
  if (!r) { r = analyse(seriesBars(S), S.tf); cache.set(S, r); }
  return r;
}

/** ZoneMap zones as the bot's Zone objects (shifts), oldest first. */
export function zonesZoneMap(S: Series): Zone[] {
  const N = S.n - 1, sh = (i: number) => N - i;
  return analyseSeries(S).zones.map(z => ({
    tf: S.tf, dir: z.dir, prox: z.near, dist: z.far, legBar: sh(z.move), baseN: z.move - z.base, saBar: Math.max(1, sh(z.move) - 1),
    legRatio: 0, cont: false, tested: z.tested != null, testedBar: z.tested != null ? sh(z.tested) : -1,
    removed: z.broken != null, removedBar: z.broken != null ? sh(z.broken) : -1, baseStart: S.T[sh(z.base)], made: S.T[Math.max(1, sh(z.move))],
  }));
}

/** ZoneMap trend lines as the bot's line result: the newest live up / down line and the newest broken one each side. */
export function linesZoneMap(S: Series): ZvResult {
  const N = S.n - 1, sh = (i: number) => N - i;
  const piv = zigzag(seriesBars(S), atr100(seriesBars(S)), HIGH_TFS.includes(S.tf) ? 1.5 : 2.0);
  const res: ZvResult = { pivots: piv.map(([i, p]) => ({ bar: sh(i), p, t: 0, conf: 0 })) as unknown as ZvResult['pivots'], up: null, dn: null, upX: null, dnX: null, why: { up: 'none', dn: 'none' }, mom: null };
  const ls = analyseSeries(S).lines;
  const zv = (L: ZmLine): ZvLine & { brokenAt: number } => ({ dir: -L.sg, a: sh(L.a), b: sh(L.b), pa: L.pa, pb: L.pb, cuts: 0, brokenAt: L.broken && L.end != null ? sh(L.end) : -1 });
  for (const d of [1, -1]) {
    const mine = ls.filter(L => -L.sg === d);
    const live = mine.filter(L => L.end == null).sort((x, y) => y.a - x.a)[0] ?? null;
    const brk = mine.filter(L => L.broken).sort((x, y) => (y.end as number) - (x.end as number))[0] ?? null;
    const why = live ? 'ok' : brk ? `broken at shift ${sh(brk.end as number)}` : 'none';
    if (d > 0) { res.up = live ? zv(live) : null; res.upX = brk ? zv(brk) : null; res.why.up = why; }
    else { res.dn = live ? zv(live) : null; res.dnX = brk ? zv(brk) : null; res.why.dn = why; }
  }
  return res;
}
