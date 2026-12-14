import { describe, expect, it } from 'vitest';
import { sparkline } from '../src/lib/sparkline';

describe('sparkline', () => {
  it('maps time to x and price to y (higher price → smaller y) inside the padding', () => {
    const s = sparkline([{ t: 0, c: 100 }, { t: 60, c: 110 }, { t: 120, c: 105 }], 200, 100, 10)!;
    expect(s.x(0)).toBe(10);
    expect(s.x(120)).toBe(190);
    expect(s.y(110)).toBe(10);
    expect(s.y(100)).toBe(90);
    expect(s.line).toBe('M10,90 L100,10 L190,50');
    expect(s.area.startsWith('M10,90 L100,10 L190,50 L190,100 L10,100 Z')).toBe(true);
  });

  it('flat or tiny series do not divide by zero; empty gives null', () => {
    const s = sparkline([{ t: 0, c: 5 }, { t: 60, c: 5 }], 100, 50, 0)!;
    expect(Number.isFinite(s.y(5))).toBe(true);
    expect(sparkline([{ t: 0, c: 5 }], 100, 50, 0)).toBeNull();
    expect(sparkline([], 100, 50, 0)).toBeNull();
  });
});
