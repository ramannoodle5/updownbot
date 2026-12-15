import { describe, expect, it } from 'vitest';
import { signalScale } from '../src/components/chart/tradeTags';

describe('signalScale: the BUY/SELL signals follow the zoom but stay small', () => {
  it('a little bigger zoomed in (wider candles), a little smaller zoomed out, within 0.9x to 1.2x', () => {
    expect(signalScale(30)).toBeGreaterThan(signalScale(8));
    expect(signalScale(3)).toBeLessThanOrEqual(signalScale(8));
    expect(signalScale(0.5)).toBe(0.9);
    expect(signalScale(200)).toBe(1.2);
  });
});
