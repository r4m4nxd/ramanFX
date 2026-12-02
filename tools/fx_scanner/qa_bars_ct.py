"""Long-history bar sets from the PEPPERSTONE feed (cTrader), the candles the owner's charts and the live scan use:
    python tools/fx_scanner/qa_bars_ct.py --out qa/bars --syms EURUSD,AUDUSD --tfs MN,W1,D1
Writes <out>/<SYM>_PEP/<TF>.json {"sym","tf","source","generated","bars":[[label,o,h,l,c],...]} (closed candles, oldest
first, the scanner's labels). qa_bars.py reads OANDA, whose candles differ by a few tenths of a pip: enough to move a
zone rule's thresholds, so rules learned from the owner's drawings are checked on these (qa-bars.yml, feed=pepperstone).
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
for _p in (HERE, os.path.join(os.path.dirname(HERE), 'stock_scanner')):
    if _p not in sys.path:
        sys.path.insert(0, _p)

KEEP = {'MN': 320, 'W1': 700, 'D1': 1500, 'H4': 1500, 'H1': 1500, 'M15': 1500}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--out', default='qa/bars')
    ap.add_argument('--syms', default='EURUSD')
    ap.add_argument('--tfs', default='MN,W1,D1')
    a = ap.parse_args(argv)
    import sources.ctrader_feed as CTF
    bad = 0
    for sym in [s.strip().upper() for s in a.syms.split(',') if s.strip()]:
        for tf in [t.strip().upper() for t in a.tfs.split(',') if t.strip()]:
            try:
                rows = CTF._history(CTF.symbol_id(sym), tf, None, KEEP.get(tf, 1500), time.time(), sym)
            except Exception as e:  # noqa: BLE001
                print(f'{sym} {tf}: {type(e).__name__}: {str(e)[:120]}')
                bad += 1
                continue
            d = os.path.join(a.out, f'{sym}_PEP')
            os.makedirs(d, exist_ok=True)
            with open(os.path.join(d, f'{tf}.json'), 'w') as f:
                json.dump({'sym': sym, 'tf': tf, 'source': 'Pepperstone (cTrader)', 'generated': dt.datetime.now(dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'),
                           'bars': [r[:5] for r in rows[-KEEP.get(tf, 1500):]]}, f, separators=(',', ':'))
            print(f'{sym} {tf}: {len(rows)} bars, {rows[0][0] if rows else ""} -> {rows[-1][0] if rows else ""}')
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
