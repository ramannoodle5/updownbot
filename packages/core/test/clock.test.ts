import { describe, expect, it } from 'vitest';
import { ExchangeClock } from '../src/clock';

describe('ExchangeClock', () => {
  it('estimates the offset as the median of per-second minimum (receive − exchange) deltas', () => {
    const c = new ExchangeClock({ graceMs: 750 });
    for (let s = 0; s < 40; s++) {
      const local = 1_000_000 + s * 1000;
      c.observe(local + 100, local - 1600 + 100 - 80); // latency 80 ms, clock 1600 ms ahead
      c.observe(local + 400, local - 1600 + 400 - 300); // a slower trade the same second
    }
    expect(c.offsetMs(1_000_000 + 40 * 1000)).toBe(1680);
  });

  it('forgets samples older than the window', () => {
    const c = new ExchangeClock({ windowSec: 30 });
    for (let s = 0; s < 30; s++) c.observe(s * 1000, s * 1000 - 5000);
    for (let s = 30; s < 60; s++) c.observe(s * 1000, s * 1000 + 2000);
    expect(c.offsetMs(60_000)).toBe(-2000);
    expect(new ExchangeClock().offsetMs(0)).toBe(0); // no samples yet
  });

  it('closes second S only once corrected time reaches (S+1)·1000 + grace', () => {
    const c = new ExchangeClock({ graceMs: 750 });
    for (let s = 0; s < 10; s++) c.observe(s * 1000, s * 1000 - 1600); // local 1.6 s ahead, no latency
    // corrected = local − 1600; seconds < floor((corrected − 750) / 1000) are closable
    expect(c.closableSec(10_000 + 1600 + 749)).toBe(9);
    expect(c.closableSec(10_000 + 1600 + 750)).toBe(10);
    const behind = new ExchangeClock({ graceMs: 750 });
    for (let s = 0; s < 10; s++) behind.observe(s * 1000, s * 1000 + 1600); // local 1.6 s behind
    expect(behind.closableSec(10_000 - 1600 + 750)).toBe(10);
  });
});
