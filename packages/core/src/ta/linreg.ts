import { rolling } from './util';

/** Least-squares slope over the last n values (per bar). */
export function linregSlope(x: number[], n: number): number[] {
  const mx = (n - 1) / 2;
  const sxx = Array.from({ length: n }, (_, i) => (i - mx) ** 2).reduce((a, b) => a + b, 0);
  return rolling(x, n, (w) => {
    const my = w.reduce((a, b) => a + b, 0) / n;
    let sxy = 0;
    for (let i = 0; i < n; i++) sxy += (i - mx) * (w[i]! - my);
    return sxx === 0 ? 0 : sxy / sxx;
  });
}
