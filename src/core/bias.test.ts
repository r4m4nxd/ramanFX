import { describe, expect, it } from 'vitest';
import { compact, cotLean, cotLegs, crowded, parseCot, parseSeason, seasonLean, seasonMonth, seasonText } from './bias';

const g = (net: number, i: number | null) => ({ net, chg: 0, i26: i, i156: i });
const cot = parseCot({ generated: 'x', markets: { EUR: { date: '2026-12-01', name: 'EURO FX', oi: 1, weeks: 156, comm: g(-9, 20), spec: g(8, 82), small: g(1, 50) },
  JPY: { date: '2026-12-01', name: 'YEN', oi: 1, weeks: 156, comm: g(5, 90), spec: g(-6, 8), small: g(1, 50) }, BAD: { spec: {} } } })!;

describe('bias: COT', () => {
  it('maps a symbol to its futures markets, the quote currency inverted (as fxbias.py)', () => {
    expect(cotLegs('EURUSD')).toEqual([{ key: 'EUR', sign: 1 }]);
    expect(cotLegs('USDJPY')).toEqual([{ key: 'JPY', sign: -1 }]);
    expect(cotLegs('XAUAUD')).toEqual([{ key: 'GOLD', sign: 1 }, { key: 'AUD', sign: -1 }]);
    expect(cotLegs('US100.cash')).toEqual([{ key: 'NAS100', sign: 1 }]);
    expect(cotLegs('USDSEK')).toEqual([]);
    expect(cotLegs('AAPL')).toEqual([]);
  });
  it('parses the file, drops broken markets, reads the lean and the crowded ends', () => {
    expect(Object.keys(cot.markets)).toEqual(['EUR', 'JPY']);
    expect(cotLean('EURUSD', cot)).toBe(1);
    expect(cotLean('USDJPY', cot)).toBe(1);       // funds short the yen = USDJPY up
    expect(cotLean('EURJPY', cot)).toBe(1);
    expect(cotLean('GBPUSD', cot)).toBe(0);
    expect(crowded(cot.markets.JPY.spec)).toBe('near 3-year low');
    expect(crowded(cot.markets.EUR.spec)).toBeNull();
    expect(parseCot(null)).toBeNull();
  });
});

describe('bias: seasonality', () => {
  const rows = Array.from({ length: 12 }, (_, i) => (i === 11 ? [1.1, 7, 10, 1.3, 14, 20] : i === 0 ? [-0.5, 3, 4, -0.5, 3, 4] : [0.2, 5, 10, -0.1, 11, 20]));
  it('reads a month over the longest window with 5+ years', () => {
    const d = seasonMonth(rows, 12)!;
    expect(d).toEqual({ avg: 1.3, up: 14, n: 20 });
    expect(seasonLean(d)).toBe(1);
    expect(seasonText(d, 12)).toBe('December: up 14 of 20 years, average +1.3%');
    expect(seasonMonth(rows, 1)).toBeNull();                 // 4 years only
    expect(seasonLean(seasonMonth(rows, 6))).toBe(0);        // more up years but a negative average
  });
  it('parses only well-formed tables', () => {
    expect(parseSeason({ symbols: { A: rows, B: [[1]] } })!.symbols).toEqual({ A: rows });
    expect(compact(85321)).toBe('85.3k');
    expect(compact(-1250000)).toBe('−1.25M');
  });
});
