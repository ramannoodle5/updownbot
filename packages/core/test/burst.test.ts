import { describe, expect, it } from 'vitest';
import { BURST_LEVELS, burstExit, burstLevel, burstSignal, burstWinRate, burstZ } from '../src/burst';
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
  it('keeps the normal minute it measured with (for the exit)', () => {
    const down = bars(last.t + 1, 60, (i) => last.c * Math.exp((-0.005 * (i + 1)) / 60));
    expect(burstSignal([...quiet, ...down], { minZ: 2, sigmaMinutes: 30 })!.sigma).toBeGreaterThan(0);
  });
});

describe('burstExit (SELL)', () => {
  const sigma = 0.001;
  const flat = bars(0, 200, () => 100);
  it('fires when the last minute moved exitZ normal minutes against the call, measured with the call sigma', () => {
    const drop = bars(200, 60, (i) => 100 * Math.exp(-0.0025 * ((i + 1) / 60)));
    const b = [...flat, ...drop];
    expect(burstExit(b, { direction: 'UP', z: 3, sigma }, 2, 259)).toBe(true);
    expect(burstExit(b, { direction: 'DOWN', z: -3, sigma }, 2, 259)).toBe(false);
    expect(burstExit(b, { direction: 'UP', z: 3, sigma }, 3, 259)).toBe(false);
  });
  it('is null without the call sigma or the bars', () => {
    expect(burstExit(flat, { direction: 'UP', z: 3 }, 2, 150)).toBeNull();
    expect(burstExit([], { direction: 'UP', z: 3, sigma }, 2, 150)).toBeNull();
  });
});

describe('burst slider levels', () => {
  it('bigger bursts: fewer calls a day, higher win rate (the tested table)', () => {
    for (let i = 1; i < BURST_LEVELS.length; i++) {
      expect(BURST_LEVELS[i]!.z).toBeGreaterThan(BURST_LEVELS[i - 1]!.z);
      expect(BURST_LEVELS[i]!.callsPerDay).toBeLessThan(BURST_LEVELS[i - 1]!.callsPerDay);
    }
    expect(BURST_LEVELS[0]).toMatchObject({ z: 1, winRate: 0.741 });
    expect(BURST_LEVELS.at(-1)).toMatchObject({ z: 2.5, winRate: 0.918, callsPerDay: 7 });
  });

  it('a value takes the highest step at or below it; below 1x is the 1x step', () => {
    expect(burstLevel(1.6).z).toBe(1.5);
    expect(burstLevel(2.5).z).toBe(2.5);
    expect(burstLevel(4).z).toBe(2.5);
    expect(burstLevel(0.5).z).toBe(1);
    expect(burstWinRate(2.4)).toBe(0.868);
    expect(burstWinRate(1.04)).toBe(0.741);
  });
});
