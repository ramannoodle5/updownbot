import { describe, expect, it } from 'vitest';
import { burstSignal, burstZ } from '../src/burst';
import type { Bar } from '../src/types';

/** 1s bars from t0 for `n` seconds, close given by f(second index). */
function bars(t0: number, n: number, f: (i: number) => number): Bar[] {
  return Array.from({ length: n }, (_, i) => {
    const c = f(i);
    return { t: t0 + i, o: c, h: c, l: c, c, buyVol: 1, sellVol: 1, trades: 1, bigBuyVol: 0, bigSellVol: 0, venueDelta: {} as Bar['venueDelta'] };
  });
}
// A zig-zag where each minute moves +1 / -1 (sigma of 1-minute moves = 1 in price, ~1/100 in log terms).
const zig = (i: number) => 100 * Math.exp(((Math.floor(i / 60) % 2 === 0 ? 1 : -1) * 0.001 * (i % 60)) / 60);

describe('burstZ', () => {
  it('is null without sigma + 1 minutes of history', () => {
    expect(burstZ(bars(0, 30 * 60, () => 100), 30)).toBeNull();
    expect(burstZ([], 30)).toBeNull();
  });

  it('measures the last minute against normal 1-minute moves', () => {
    const quiet = bars(0, 32 * 60, zig);
    const z0 = burstZ(quiet, 30)!;
    expect(Math.abs(z0)).toBeLessThan(2);
    // Same history, then the last minute rises 5x a normal minute.
    const last = quiet.at(-1)!;
    const jump = bars(last.t + 1, 60, (i) => last.c * Math.exp((0.005 * (i + 1)) / 60));
    const z = burstZ([...quiet, ...jump], 30)!;
    expect(z).toBeGreaterThan(2);
  });
});

describe('burstSignal', () => {
  const quiet = bars(0, 32 * 60, zig);
  const last = quiet.at(-1)!;
  it('calls the burst direction when it clears minZ', () => {
    const down = bars(last.t + 1, 60, (i) => last.c * Math.exp((-0.005 * (i + 1)) / 60));
    const b = burstSignal([...quiet, ...down], { minZ: 2, sigmaMinutes: 30 });
    expect(b?.direction).toBe('DOWN');
    expect(b!.z).toBeLessThan(-2);
  });
  it('is null under minZ', () => {
    expect(burstSignal(quiet, { minZ: 50, sigmaMinutes: 30 })).toBeNull();
  });
});
