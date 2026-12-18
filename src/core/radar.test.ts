import { describe, expect, it } from 'vitest';
import { currencyMeter, gauge, groupIndex, lights, outcomeText, parseLog, parseRadar, stateOf, tally, targets, wall, type RMarket, type RZone } from './radar';

const z = (tf: string, p: number, x: number, t = 0): RZone => ({ tf, p, x, t, st: true, m: '2026-01-01T00:00' });
const mk = (sym: string, px: number, d: RZone | null, s: RZone | null, extra: Partial<RMarket> = {}): RMarket => ({ sym, px, nd: 2, cls: 'major', group: 'FX MAJORS', ftmo: true, hz: { swing: { d, s } }, ...extra });

describe('radar maths (mirrors tools/fx_scanner/fxradar.py)', () => {
  const d = z('H4', 100, 98), s = z('H4', 120, 122);
  it('places price between the two areas', () => {
    expect([99, 103, 110, 117, 121].map(p => stateOf(p, d, s))).toEqual(['id', 'nd', 'fv', 'ns', 'is']);
    expect(stateOf(101, d, null)).toBe('nd');
    expect(stateOf(110, d, null)).toBe('open');
    expect(stateOf(100, z('H4', 101, 99), z('H4', 100, 102))).toBe('mix');
  });
  it('gauge: position, % away and the middle band', () => {
    const g = gauge(110, { d, s });
    expect(g.pos).toBe(0.5);
    expect(g.fair).toEqual([104, 116]);
    expect(g.dPct).toBeCloseTo(9.09, 2);
    expect(gauge(99, { d, s }).near).toBe(0);
    expect(gauge(110, { d, s: null }).pos).toBeNull();
  });
  it('targets: 1x the risk, half way, 80% of the way', () => {
    expect(targets('demand', d, s)).toEqual([102, 110, 116]);
    expect(targets('supply', s, d)).toEqual([118, 110, 104]);
    expect(targets('demand', d, null)).toEqual([102, null, null]);
  });
});

describe('radar wider picture', () => {
  const lowHigh = (sym: string, pos: number) => mk(sym, 100 + pos * 20, z('H4', 100, 99), z('H4', 120, 121));
  const all = [lowHigh('EURUSD', 0.1), lowHigh('EURGBP', 0.1), lowHigh('EURJPY', 0.2), lowHigh('USDJPY', 0.9), lowHigh('USDCAD', 0.8), lowHigh('GBPUSD', 0.5)];
  it('currency meter: cheap first, each pair counted for both of its currencies', () => {
    const m = currencyMeter(all, 'swing');
    expect(m[0].ccy).toBe('EUR');
    expect(m.find(c => c.ccy === 'USD')!.v).toBeGreaterThan(60);
  });
  it('lights: a buy with a cheap first currency agrees; room needs 3x the risk', () => {
    const li = lights(all[0], 'swing', 'demand', all)!;
    expect(li.market).toBe('ok');
    expect(li.room).toBe('ok');
    expect(lights(all[0], 'swing', 'supply', all)!.market).toBe('no');
    expect(lights(mk('EURUSD', 100.5, z('H4', 100, 90), z('H4', 110, 112)), 'swing', 'demand', all)!.room).toBe('no');
  });
  it('group index and the wall', () => {
    expect(groupIndex(all, 'swing')!.n).toBe(6);
    expect(groupIndex(all.slice(0, 2), 'swing')).toBeNull();
    expect(wall(all, 'swing', 'ftmo', 'near').map(r => r.m.sym)[0]).toBe('USDJPY');
    expect(wall(all, 'swing', 'watch', 'near', '', ['USDJPY']).map(r => r.m.sym)).toEqual(['USDJPY']);
    expect(wall(all, 'day', 'all', 'near')).toEqual([]);
    expect(wall(all, 'swing', 'all', 'az', 'gbp').length).toBe(2);
  });
});

describe('radar files', () => {
  it('parses defensively', () => {
    expect(parseRadar(null)).toBeNull();
    const f = parseRadar({ generated: 'x', markets: [{ sym: 'A', px: 1, hz: { swing: { d: { tf: 'H4', p: 1, x: 0.9 }, s: null } } }, { sym: 'B' }, 7] })!;
    expect(f.markets.map(m => m.sym)).toEqual(['A']);
    expect(f.markets[0].hz.swing!.d!.t).toBe(0);
  });
  it('results: rates leave out timed-out setups', () => {
    const base = { sym: 'A', hz: 'swing', side: 'demand', tf: 'H4', e: 1, x: 0.9, t: [1.1, 1.2, 1.3], o: 't', n: 3 };
    const log = parseLog({ since: '2026-12-18', open: [{ ...base, id: 'o', hit: 1 }], closed: [{ ...base, id: 'a', hit: 0, r: 'stop' }, { ...base, id: 'b', hit: 2, r: 'stop' }, { ...base, id: 'c', hit: 3, r: 'target' }, { ...base, id: 'd', hit: 1, r: 'time' }] })!;
    expect(tally(log.closed)).toEqual({ n: 3, t1: 2, t2: 2, t3: 1, stop: 1 });
    expect(log.closed.map(outcomeText)).toEqual(['Stopped', 'Reached target 2, then stopped', 'Reached all 3 targets', 'Timed out after target 1']);
    expect(outcomeText(log.open[0])).toBe('Open · target 1 reached');
  });
});
