import { describe, it, expect } from 'vitest';
import { windowFor, windowLenSec } from '../src/window';

describe('windowFor', () => {
  it('5m window', () => {
    expect(windowFor('5m', 1765600000)).toEqual({
      kind: '5m', start: 1765599900, end: 1765600200, slug: 'btc-updown-5m-1765599900',
    });
  });
  it('exactly at open belongs to the new window', () => {
    expect(windowFor('5m', 1765599900).start).toBe(1765599900);
  });
  it('15m window', () => {
    expect(windowFor('15m', 1765600000)).toEqual({
      kind: '15m', start: 1765599300, end: 1765600200, slug: 'btc-updown-15m-1765599300',
    });
  });
  it('lengths', () => {
    expect(windowLenSec('5m')).toBe(300);
    expect(windowLenSec('15m')).toBe(900);
  });
});
