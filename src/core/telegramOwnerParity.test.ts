// Parity: the bot's TypeScript port of the owner's zones and line-chart trend lines (ownercore.ts) against the Python
// (ownerzones.py, linechart.py) on real candles (tools/telegram_bot/parity/owner_fixtures.json).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Series, type ZBar } from '../../supabase/functions/telegram-bot/zonecore';
import { detectOwner, lcHistory, lcLine, lcLines, lcPivots, strongOwner, type LcLine } from '../../supabase/functions/telegram-bot/ownercore';

type Row = [string, number, number, number, number];
const fx = JSON.parse(readFileSync('tools/telegram_bot/parity/owner_fixtures.json', 'utf8'));
const ln = (t: LcLine | null) => (t ? { dir: t.dir, a: t.a, b: t.b, pa: t.pa, pb: t.pb, brokenAt: t.brokenAt, mom: t.mom } : null);

describe("the owner's zones and trend lines: TypeScript = Python", () => {
  for (const c of fx.cases) {
    it(c.key, () => {
      const bars: ZBar[] = (c.bars as Row[]).map(([d, o, h, l, cl]) => ({ d, o, h, l, c: cl }));
      const S = new Series(bars, null, c.tf);
      const zs = detectOwner(S);
      expect(zs.map(z => { const { tf: _tf, ...r } = z; return { ...r, strong: strongOwner(zs, z) }; })).toEqual(c.zones);
      const piv = lcPivots(S);
      expect(piv).toEqual(c.pivots);
      expect(ln(lcLine(S, piv, 1))).toEqual(c.up);
      expect(ln(lcLine(S, piv, -1))).toEqual(c.dn);
      expect(lcHistory(S, piv, 1).map(ln)).toEqual(c.upH);
      expect(lcHistory(S, piv, -1).map(ln)).toEqual(c.dnH);
      const r = lcLines(S);
      expect(r.up ? r.up.brokenAt : -1).toBe(-1);
      expect(!!r.dn).toBe(!!c.dn && c.dn.brokenAt < 0);
    });
  }
  it('covers zones, removed zones and live + broken lines', () => {
    const all = fx.cases as { zones: { removed: boolean }[]; dnH: { brokenAt: number }[] }[];
    expect(all.reduce((n, c) => n + c.zones.length, 0)).toBeGreaterThan(100);
    expect(all.some(c => c.zones.some(z => z.removed)) && all.some(c => c.zones.some(z => !z.removed))).toBe(true);
    expect(all.some(c => c.dnH.some(t => t.brokenAt > 0)) && all.some(c => c.dnH.some(t => t.brokenAt < 0))).toBe(true);
  });
});
