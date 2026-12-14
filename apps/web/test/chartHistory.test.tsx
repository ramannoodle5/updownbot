// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useChartHistory, useChartInterval } from '../src/lib/useChartHistory';
import { INTERVAL_KEY } from '../src/lib/bars';

const T = 1_800_000_000 - (1_800_000_000 % 3600);

describe('useChartHistory', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn(async (url: string) => {
      const interval = new URL(url, 'http://x').searchParams.get('interval');
      return new Response(JSON.stringify({ interval, bars: [{ t: T, o: 1, h: 2, l: 0.5, c: 1.5, buyVol: 1, sellVol: 1 }], through: T + 60 }));
    });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('loads /api/bars for 1m and up when the interval changes; none for 1s/15s', async () => {
    const { result, rerender } = renderHook(({ i }) => useChartHistory(i, null), { initialProps: { i: '1s' as '1s' | '15s' | '5m' | '1h' } });
    expect(result.current).toBeNull();
    rerender({ i: '15s' });
    expect(fetchMock).not.toHaveBeenCalled();
    rerender({ i: '5m' });
    await waitFor(() => expect(result.current?.interval).toBe('5m'));
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/bars?interval=5m');
    rerender({ i: '1h' });
    expect(result.current).toBeNull(); // never the old interval's candles
    await waitFor(() => expect(result.current?.interval).toBe('1h'));
  });

  it('gives null (live fallback) when the request fails', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 503 }));
    const { result } = renderHook(() => useChartHistory('1m', null));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(result.current).toBeNull();
  });

  it('reloads once the live 1s buffer no longer reaches back to the history', async () => {
    const { result, rerender } = renderHook(({ oldest }) => useChartHistory('1m', oldest), { initialProps: { oldest: T } });
    await waitFor(() => expect(result.current).not.toBeNull());
    rerender({ oldest: T + 60 }); // still covers through = T + 60
    expect(fetchMock).toHaveBeenCalledTimes(1);
    rerender({ oldest: T + 61 });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });
});

describe('useChartInterval', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('starts at 1m, restores the saved choice after mount, and saves changes', async () => {
    localStorage.setItem(INTERVAL_KEY, '15m');
    const { result } = renderHook(() => useChartInterval());
    await waitFor(() => expect(result.current[0]).toBe('15m'));
    act(() => result.current[1]('1h'));
    expect(result.current[0]).toBe('1h');
    expect(localStorage.getItem(INTERVAL_KEY)).toBe('1h');
  });

  it('defaults to 1m', () => {
    const { result } = renderHook(() => useChartInterval());
    expect(result.current[0]).toBe('1m');
  });
});
