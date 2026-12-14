/** Wilson score interval for k successes out of n (95% by default). [NaN, NaN] when n = 0. */
export function wilson(k: number, n: number, z = 1.96): [number, number] {
  if (n <= 0) return [NaN, NaN];
  const p = k / n;
  const d = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, mid - half), Math.min(1, mid + half)];
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

/** "62.5% (55.1–69.4%)": the rate with its Wilson 95% interval; "–" without data. */
export function fmtRate(k: number, n: number): string {
  if (n <= 0) return '–';
  const [lo, hi] = wilson(k, n);
  return `${pct(k / n)} (${(lo * 100).toFixed(1)}–${pct(hi)})`;
}

/** mulberry32: small seeded PRNG so reports are reproducible. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Percentile bootstrap interval of the mean (`level` = 0.9 → 5th–95th percentile). Each value is
 * one window's result, so this is a window-level bootstrap. [NaN, NaN] without data.
 */
export function bootstrapMean(values: number[], iters = 1000, level = 0.9, seed = 1): [number, number] {
  const n = values.length;
  if (!n) return [NaN, NaN];
  const r = rng(seed);
  const means: number[] = [];
  for (let b = 0; b < iters; b++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += values[Math.floor(r() * n)]!;
    means.push(s / n);
  }
  const [lo, hi] = quantiles(means, [(1 - level) / 2, 1 - (1 - level) / 2]);
  return [lo!, hi!];
}

/** Nearest-rank quantiles (q in [0, 1]); NaN for empty input. */
export function quantiles(values: number[], qs: number[]): number[] {
  if (!values.length) return qs.map(() => NaN);
  const s = [...values].sort((a, b) => a - b);
  return qs.map((q) => s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))]!);
}
