import type { Bar } from '../types';
import { nans } from './util';

/** Parabolic SAR (Wilder). dir 1 = uptrend (SAR below price), -1 = downtrend. */
export function psar(bars: Bar[], step = 0.02, max = 0.2): { sar: number[]; dir: (1 | -1)[] } {
  const len = bars.length;
  const sar = nans(len);
  const dir: (1 | -1)[] = new Array<1 | -1>(len).fill(1);
  if (len < 2) return { sar, dir };
  let d: 1 | -1 = bars[1]!.c >= bars[0]!.c ? 1 : -1;
  let ep = d === 1 ? bars[0]!.h : bars[0]!.l;
  let s = d === 1 ? bars[0]!.l : bars[0]!.h;
  let af = step;
  sar[0] = s;
  dir[0] = d;
  for (let i = 1; i < len; i++) {
    const b = bars[i]!;
    s = s + af * (ep - s);
    if (d === 1) {
      s = Math.min(s, bars[i - 1]!.l, i > 1 ? bars[i - 2]!.l : bars[i - 1]!.l);
      if (b.l < s) {
        d = -1;
        s = ep;
        ep = b.l;
        af = step;
      } else if (b.h > ep) {
        ep = b.h;
        af = Math.min(af + step, max);
      }
    } else {
      s = Math.max(s, bars[i - 1]!.h, i > 1 ? bars[i - 2]!.h : bars[i - 1]!.h);
      if (b.h > s) {
        d = 1;
        s = ep;
        ep = b.h;
        af = step;
      } else if (b.l < ep) {
        ep = b.l;
        af = Math.min(af + step, max);
      }
    }
    sar[i] = s;
    dir[i] = d;
  }
  return { sar, dir };
}
