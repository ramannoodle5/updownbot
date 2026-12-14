import type { Bar } from '../types';
import { atr } from './atr';
import { nans } from './util';

export function supertrend(bars: Bar[], n = 10, mult = 3): { line: number[]; dir: (1 | -1)[] } {
  const len = bars.length;
  const line = nans(len);
  const dir: (1 | -1)[] = new Array<1 | -1>(len).fill(1);
  const a = atr(bars, n);
  let fu = NaN;
  let fl = NaN;
  for (let i = 0; i < len; i++) {
    if (Number.isNaN(a[i]!)) continue;
    const b = bars[i]!;
    const mid = (b.h + b.l) / 2;
    const bu = mid + mult * a[i]!;
    const bl = mid - mult * a[i]!;
    const prevClose = i > 0 ? bars[i - 1]!.c : b.c;
    const nfu = Number.isNaN(fu) || bu < fu || prevClose > fu ? bu : fu;
    const nfl = Number.isNaN(fl) || bl > fl || prevClose < fl ? bl : fl;
    let d = dir[i - 1] ?? 1;
    if (!Number.isNaN(fu)) {
      if (d === 1 && b.c < fl) d = -1;
      else if (d === -1 && b.c > fu) d = 1;
    }
    fu = nfu;
    fl = nfl;
    dir[i] = d;
    line[i] = d === 1 ? fl : fu;
  }
  return { line, dir };
}
