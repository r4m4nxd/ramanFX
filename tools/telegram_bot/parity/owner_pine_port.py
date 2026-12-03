"""Replays the Pine block RFX_OWNER_PINE (the owner's zones and line-chart trend lines; source
public/tools/RamanFX_BotView.pine, copied verbatim into the other TradingView tools) on real candles and compares every
zone, pivot and line with the Python (tools/telegram_bot/parity/owner_fixtures.json, written by make_owner_fixtures.py
from ownerzones.py + linechart.py). TradingView cannot run here, so the Pine text is translated line by line by
pine_port.translate and executed.

    python3 tools/telegram_bot/parity/owner_pine_port.py [file.pine]      # exit 1 on a mismatch
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
sys.path.insert(0, str(HERE.parents[1] / 'stock_scanner'))
import pine_port as PP  # noqa: E402
import arrival as A  # noqa: E402
import zones as Z  # noqa: E402

DEFAULT = HERE.parents[2] / 'public' / 'tools' / 'RamanFX_BotView.pine'
B, E = '// ==== RFX_OWNER_PINE BEGIN ====', '// ==== RFX_OWNER_PINE END ===='


def load(path: Path):
    text = path.read_text()
    code = PP.translate(text[text.index(B):text.index(E)])
    ns = {'array_new': PP.array_new, 'array_from': PP.array_from, 'PArr': PP.PArr}
    exec(compile(code, str(path) + ' [owner pine->py]', 'exec'), ns)
    return ns


def close(a, b, path='$'):
    if isinstance(a, bool) or isinstance(b, bool) or a is None or b is None or isinstance(a, str):
        assert a == b, f'{path}: {a!r} != {b!r}'
    elif isinstance(a, (int, float)):
        assert abs(a - b) <= 1e-9 * max(1.0, abs(a)), f'{path}: {a} != {b}'
    elif isinstance(a, list):
        assert len(a) == len(b), f'{path}: length {len(a)} != {len(b)}'
        for i, (x, y) in enumerate(zip(a, b)):
            close(x, y, f'{path}[{i}]')
    else:
        assert sorted(a) == sorted(b), f'{path}: keys {sorted(a)} != {sorted(b)}'
        for k in a:
            close(a[k], b[k], f'{path}.{k}')


def run_case(ns, c):
    S = A.series_of([Z.Bar(*r) for r in c['bars']], c['tf'])
    n = S.n
    O, H, L, C = (PP.PArr(x) for x in (S.O, S.H, S.L, S.C))
    At = PP.PArr([S.atr(j) for j in range(n)])
    zs = ns['owZones'](O, H, L, C, At, n, 200)
    zones = [{'dir': z.dir, 'prox': z.prox, 'dist': z.dist, 'legBar': z.legBar, 'baseN': z.baseN, 'saBar': z.saBar, 'legRatio': z.legRatio, 'cont': z.cont,
              'tested': z.tested, 'testedBar': z.testedBar, 'removed': z.removed, 'removedBar': z.removedBar, 'strong': ns['owStrong'](zs, z)} for z in zs]
    piv = ns['owPivots'](H, L, C, At, n, 2.0)
    ln = lambda t: {'dir': t.dir, 'a': t.a, 'b': t.b, 'pa': t.pa, 'pb': t.pb, 'brokenAt': t.brokenAt, 'mom': t.mom} if t.ok else None   # noqa: E731
    got = {'zones': zones, 'pivots': [{'bar': p.bar, 'p': p.p, 't': p.t, 'real': p.real} for p in piv],
           'up': ln(ns['owLine'](H, L, C, At, n, piv, 1, 0, 1)), 'dn': ln(ns['owLine'](H, L, C, At, n, piv, -1, 0, 1)),
           'upH': [ln(t) for t in ns['owHistory'](H, L, C, At, n, piv, 1, 3)], 'dnH': [ln(t) for t in ns['owHistory'](H, L, C, At, n, piv, -1, 3)]}
    want = {'zones': [{k: v for k, v in z.items() if k not in ('baseStart', 'made')} for z in c['zones']],
            'pivots': [{k: v for k, v in p.items() if k != 'conf'} for p in c['pivots']], 'up': c['up'], 'dn': c['dn'], 'upH': c['upH'], 'dnH': c['dnH']}
    close(got, want)
    return len(zones)


def run(path: Path) -> int:
    ns = load(path)
    fx = json.loads((HERE / 'owner_fixtures.json').read_text())
    bad = 0
    for c in fx['cases']:
        try:
            msg = f'ok ({run_case(ns, c)} zones)'
        except AssertionError as e:
            bad += 1
            msg = f'MISMATCH {e}'
        print(f"{c['key']:<22} {msg}")
    print(f"{len(fx['cases']) - bad}/{len(fx['cases'])} cases match the Pine block")
    return bad


if __name__ == '__main__':
    sys.exit(1 if run(Path(sys.argv[1]) if len(sys.argv) > 1 else DEFAULT) else 0)
