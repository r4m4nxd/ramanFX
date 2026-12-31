"""ZoneMap alerts for the FX scan (owner 2026-12-31): the shared events and cards (stock_scanner/zmalerts.py) on the
watchlist markets, H1 .. MN, after every hourly scan; 'heading to' measured in typical 1H candles over the last 3
hours. State: public/fx/zonemap_alerts.json (data branch). The first run only seeds the state. Never raises into the
scan.
"""
from __future__ import annotations

import os
import sys
from typing import Dict, List, Optional

HERE = os.path.dirname(os.path.abspath(__file__))
STOCK = os.path.join(os.path.dirname(HERE), 'stock_scanner')
for _p in (HERE, STOCK):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import fxcfg as C  # noqa: E402
import zmalerts as ZA  # noqa: E402
from zmalerts import item_card, item_line, message as _message, fresh, NEAR  # noqa: E402,F401

STATE = os.path.join(C.OUT_DIR, 'zonemap_alerts.json')
TFS = ('H1', 'H4', 'D1', 'W1', 'MN')
RECENT = {'H1': 3, 'H4': 2, 'D1': 2, 'W1': 1, 'MN': 1}   # the event's candle is one of the newest closed ones
ATH_TFS = ('D1', 'W1', 'MN')
ZONE_NEW = ZA.ZONE_NEW


def events_of(sym: str, an, zm: Dict, nd: int) -> List[Dict]:
    return ZA.events_of(sym, zm, nd, TFS, RECENT, ATH_TFS, ZONE_NEW)


def _hour_pace(zm: Dict) -> Optional[tuple]:
    """(a typical 1H candle (ATR 14 of H1; H4 / 4 without H1 bars), the close now, the close 3 hours ago)."""
    if 'H1' in zm and len(zm['H1'][0]) > 20:
        return ZA.pace_of(zm['H1'][0], 1, 3)
    if 'H4' in zm and len(zm['H4'][0]) > 20:
        return ZA.pace_of(zm['H4'][0], 4, 1)
    return None


def approaching(sym: str, an, zm: Dict, nd: int) -> List[Dict]:
    return ZA.approaching(sym, an.price, zm, nd, TFS, ATH_TFS, _hour_pace(zm), '1H', '3 hours')


def message(items: List[Dict]) -> str:
    return _message(items, 'Pepperstone', C.LOCAL_TZ)


def current(res: Dict) -> List[Dict]:
    """Every recent ZoneMap event of the watchlist markets (the scan's own analyses: no extra requests)."""
    import fxscan as X
    out = []
    for sym, an in (res.get('analyses') or {}).items():
        inst = getattr(an, 'inst', {}) or {}
        if not (inst.get('wl') or inst.get('source') == 'ctrader'):
            continue
        try:
            zm = X.zm_analysis(an)
            out += events_of(sym, an, zm, an.nd) + approaching(sym, an, zm, an.nd)
        except Exception:  # noqa: BLE001
            continue
    return ZA.ordered(out, TFS)


def run(res: Dict, prefs: Optional[Dict], send, notify: bool = True, write: bool = True, log=print, path: str = STATE) -> int:
    try:
        return ZA.run_alerts(current(res), prefs, send, path, 'ZoneMap alerts', 'Pepperstone', C.LOCAL_TZ, notify, write, log)
    except Exception as e:  # noqa: BLE001
        log(f'ZoneMap alerts: skipped ({type(e).__name__}: {str(e)[:120]})')
        return 0
