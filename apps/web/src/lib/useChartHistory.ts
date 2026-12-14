'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { INTERVAL_KEY, isHistoryInterval, parseInterval, type BarsHistory, type ChartInterval } from './bars';
import { useStored, writeStored } from './useStored';

/** History is also re-read this often, so a long-open tab stays aligned with the stored minutes. */
const RELOAD_MS = 5 * 60_000;

/**
 * Stored candles (last 24 h) for 1m and up, loaded from /api/bars whenever the interval changes,
 * every 5 minutes, and as soon as the live 1s buffer (oldest bar `oldestLiveSec`) no longer reaches
 * back to the history's `through` (otherwise the current candle would miss seconds). Null for 1s/15s,
 * while loading, or when the request failed (the chart then uses the socket's own 1m bars).
 */
export function useChartHistory(interval: ChartInterval, oldestLiveSec: number | null): BarsHistory | null {
  const [state, setState] = useState<{ interval: ChartInterval; data: BarsHistory | null } | null>(null);
  const reload = useRef<() => void>(() => {});
  const data = state?.interval === interval ? state.data : null;
  const gap = data?.through != null && oldestLiveSec !== null && oldestLiveSec > data.through;

  // The live buffer no longer reaches the history: fetch it again now (the result arrives async).
  useEffect(() => {
    if (gap) reload.current();
  }, [gap]);

  useEffect(() => {
    if (!isHistoryInterval(interval)) return;
    const ctrl = new AbortController();
    const load = () =>
      fetch(`/api/bars?interval=${interval}`, { signal: ctrl.signal })
        .then((r) => (r.ok ? (r.json() as Promise<BarsHistory>) : null))
        .then(
          (d) => setState({ interval, data: d && Array.isArray(d.bars) ? d : null }),
          (err: unknown) => {
            if ((err as Error)?.name !== 'AbortError') setState({ interval, data: null });
          },
        );
    reload.current = () => void load();
    void load();
    const id = setInterval(() => void load(), RELOAD_MS);
    return () => {
      reload.current = () => {};
      ctrl.abort();
      clearInterval(id);
    };
  }, [interval]);

  return data;
}

/** The chart interval, remembered in localStorage (the server render and hydration are always 1m). */
export function useChartInterval(): [ChartInterval, (v: ChartInterval) => void] {
  const interval = useStored(INTERVAL_KEY, parseInterval);
  const set = useCallback((v: ChartInterval) => writeStored(INTERVAL_KEY, v), []);
  return [interval, set];
}
