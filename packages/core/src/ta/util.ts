import type { Bar } from '../types';

export const nans = (n: number): number[] => new Array<number>(n).fill(NaN);
export const volOf = (b: Bar): number => b.buyVol + b.sellVol;
export const typical = (b: Bar): number => (b.h + b.l + b.c) / 3;

/** Rolling window helper: out[i] = f(window of n values ending at i) once n values exist. */
export function rolling(x: number[], n: number, f: (w: number[]) => number): number[] {
  const out = nans(x.length);
  if (n < 1) return out;
  for (let i = n - 1; i < x.length; i++) out[i] = f(x.slice(i - n + 1, i + 1));
  return out;
}

/** Index of the first non-NaN value, or -1. */
export const firstValid = (x: number[]): number => x.findIndex((v) => !Number.isNaN(v));

/** Wilder smoothing seeded with the SMA of the first n valid values. NaN-prefixed input allowed. */
export function wilder(x: number[], n: number): number[] {
  const out = nans(x.length);
  const start = firstValid(x);
  if (start < 0 || n < 1 || x.length - start < n) return out;
  let s = 0;
  for (let i = start; i < start + n; i++) s += x[i]!;
  let prev = s / n;
  out[start + n - 1] = prev;
  for (let i = start + n; i < x.length; i++) {
    prev = (prev * (n - 1) + x[i]!) / n;
    out[i] = prev;
  }
  return out;
}

/** True range series; first bar uses h-l. */
export function trueRange(bars: Bar[]): number[] {
  return bars.map((b, i) => {
    if (i === 0) return b.h - b.l;
    const pc = bars[i - 1]!.c;
    return Math.max(b.h - b.l, Math.abs(b.h - pc), Math.abs(b.l - pc));
  });
}

/** Rolling max/min of a bar field over n bars. */
export function rollMax(bars: Bar[], n: number, f: (b: Bar) => number): number[] {
  return rolling(bars.map(f), n, (w) => Math.max(...w));
}
export function rollMin(bars: Bar[], n: number, f: (b: Bar) => number): number[] {
  return rolling(bars.map(f), n, (w) => Math.min(...w));
}
