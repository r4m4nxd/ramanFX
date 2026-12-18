import { useEffect, useState } from 'react';
import { RADAR_LOG_URL, RADAR_URL, loadWatch, parseLog, parseRadar, saveWatch, type RadarFile, type RadarLog } from '@/core/radar';

export type RadarLoad = { state: 'loading' | 'error' | 'ok'; file: RadarFile | null; log: RadarLog | null; retry: () => void };

/** The Radar files, read once per visit (the scan rewrites them every hour). */
export function useRadar(): RadarLoad {
  const [s, setS] = useState<{ state: RadarLoad['state']; file: RadarFile | null; log: RadarLog | null }>({ state: 'loading', file: null, log: null });
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    const get = (u: string) => fetch(u, { cache: 'no-cache' }).then(r => (r.ok ? r.json() : null)).catch(() => null);
    Promise.all([get(RADAR_URL), get(RADAR_LOG_URL)]).then(([a, b]) => {
      if (!live) return;
      const file = parseRadar(a);
      setS({ state: file ? 'ok' : 'error', file, log: parseLog(b) });
    });
    return () => { live = false; };
  }, [n]);
  return { ...s, retry: () => { setS(x => ({ ...x, state: 'loading' })); setN(x => x + 1); } };
}

/** The Radar watchlist of this browser. */
export function useWatch(): [string[], (sym: string) => void] {
  const [w, setW] = useState<string[]>(loadWatch);
  const toggle = (sym: string) => setW(cur => { const next = cur.includes(sym) ? cur.filter(x => x !== sym) : [...cur, sym]; saveWatch(next); return next; });
  return [w, toggle];
}
