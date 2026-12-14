import type { Bar } from '../types';
import { typical, volOf } from './util';

/** Cumulative VWAP from the first bar given; falls back to close while cumulative volume is 0. */
export function vwap(bars: Bar[]): number[] {
  let pv = 0;
  let v = 0;
  return bars.map((b) => {
    pv += typical(b) * volOf(b);
    v += volOf(b);
    return v === 0 ? b.c : pv / v;
  });
}
