// Parity: the bot's TypeScript ZoneMap engine (zonemap.ts) against the Python (tools/stock_scanner/zonemap.py) on real
// and synthetic candles (tools/telegram_bot/parity/zonemap_fixtures.json, make_zonemap_fixtures.py).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Series, type ZBar } from '../../supabase/functions/telegram-bot/zonecore';
import { analyse, linesZoneMap, seriesBars, zonesZoneMap, type ZmBar } from '../../supabase/functions/telegram-bot/zonemap';

const fx = JSON.parse(readFileSync('tools/telegram_bot/parity/zonemap_fixtures.json', 'utf8'));

describe('ZoneMap zones and trend lines: TypeScript = Python', () => {
  for (const c of fx.cases) {
    it(c.key, () => {
      const r = analyse(c.bars as ZmBar[], c.tf);
      expect(r.zones).toEqual(c.res.zones);
      expect(r.lines.length).toBe(c.res.lines.length);
      r.lines.forEach((L, i) => {
        const P = c.res.lines[i];
        expect({ ...L, slope: 0, pb: 0 }).toEqual({ ...P, slope: 0, pb: 0 });
        expect(L.slope).toBeCloseTo(P.slope, 12);
        expect(L.pb).toBeCloseTo(P.pb, 10);
      });
      expect(r.ath).toEqual(c.res.ath);
      expect(r.ath_run).toEqual(c.res.ath_run);
    });
  }

  it('covers zones (standing and broken), live and broken lines, all-time high / low lines', () => {
    const all = fx.cases.map((c: { res: unknown }) => c.res) as { zones: { broken: number | null }[]; lines: { broken: boolean; end: number | null }[]; ath: unknown[] }[];
    expect(all.reduce((n, r) => n + r.zones.length, 0)).toBeGreaterThan(200);
    expect(all.some(r => r.zones.some(z => z.broken == null)) && all.some(r => r.zones.some(z => z.broken != null))).toBe(true);
    expect(all.some(r => r.lines.some(l => l.broken)) && all.some(r => r.lines.some(l => l.end == null))).toBe(true);
    expect(all.reduce((n, r) => n + r.ath.length, 0)).toBeGreaterThan(20);
  });

  it('the chart adapters map ZoneMap onto the Series shifts', () => {
    const c = fx.cases.find((x: { key: string }) => x.key.startsWith('synth'));
    const bars: ZBar[] = (c.bars as ZmBar[]).map(([d, o, h, l, cl]) => ({ d, o, h, l, c: cl }));
    const S = new Series(bars, null, c.tf);
    expect(seriesBars(S)).toEqual(c.bars);
    const zs = zonesZoneMap(S);
    expect(zs.length).toBe(c.res.zones.length);
    const N = S.n - 1;
    zs.forEach((z, i) => {
      const p = c.res.zones[i];
      expect([z.dir, z.prox, z.dist, z.legBar, z.removed]).toEqual([p.dir, p.near, p.far, N - p.move, p.broken != null]);
      expect(z.baseStart).toBe(c.bars[p.base][0]);
    });
    const r = linesZoneMap(S);
    for (const [t, d] of [[r.up, 1], [r.dn, -1]] as const) {
      if (!t) continue;
      expect(t.dir).toBe(d);
      expect(t.a).toBeGreaterThan(t.b);
    }
  });
});
