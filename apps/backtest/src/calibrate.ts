export interface IsotonicOptions {
  /** Minimum samples per block. */
  minCount?: number;
  /** Minimum distinct windows per block (needs `windows`). */
  minWindows?: number;
  /** Window id of each sample (samples of one window are strongly correlated). */
  windows?: string[];
  /** Block rate (k+1)/(n+2) instead of k/n, so no block reads exactly 0 or 1. */
  shrink?: boolean;
}

/** The settings used for model calibration (review ruling). */
export const CALIB_OPTIONS = { minCount: 200, minWindows: 20, shrink: true } as const;

interface Block {
  sp: number;
  k: number;
  n: number;
  win: Set<string>;
}

/**
 * Isotonic regression by pool-adjacent-violators. Samples sorted by p are first cut into blocks
 * of at least `minCount` samples AND `minWindows` distinct windows (ties never split); PAV then
 * pools blocks whose (optionally shrunk) rates decrease. Runs of equal y are compressed to their
 * first and last knot. Knots: x = mean p of the block (strictly increasing), y = block rate
 * (non-decreasing), ready for `ModelSpec.calib` (core interpolates between knots).
 */
export function fitIsotonic(
  pRaw: number[],
  y: number[],
  o: IsotonicOptions = {},
): { x: number[]; y: number[]; n: number[]; windows: number[] } {
  const minCount = o.minCount ?? 1;
  const minWindows = o.windows ? (o.minWindows ?? 0) : 0;
  const rate = (b: Block) => (o.shrink ? (b.k + 1) / (b.n + 2) : b.k / b.n);
  const idx = pRaw.map((_, i) => i).sort((a, b) => pRaw[a]! - pRaw[b]!);
  const big = (b: Block) => b.n >= minCount && b.win.size >= minWindows;

  // 1. Initial blocks: close a block once it is big enough and the next p differs.
  const chunks: Block[] = [];
  let cur: Block | null = null;
  for (let j = 0; j < idx.length; j++) {
    const i = idx[j]!;
    cur ??= { sp: 0, k: 0, n: 0, win: new Set() };
    cur.sp += pRaw[i]!;
    cur.k += y[i]!;
    cur.n++;
    if (o.windows) cur.win.add(o.windows[i]!);
    const next = idx[j + 1];
    if (big(cur) && (next === undefined || pRaw[next] !== pRaw[i])) {
      chunks.push(cur);
      cur = null;
    }
  }
  if (cur) {
    const last = chunks.at(-1);
    if (last) merge(last, cur);
    else chunks.push(cur);
  }

  // 2. PAV over the blocks.
  const stack: Block[] = [];
  for (const b of chunks) {
    stack.push(b);
    while (stack.length > 1 && rate(stack[stack.length - 2]!) > rate(stack[stack.length - 1]!)) {
      const top = stack.pop()!;
      merge(stack[stack.length - 1]!, top);
    }
  }

  // 3. Knots, compressing runs of equal y to their ends.
  const out = { x: [] as number[], y: [] as number[], n: [] as number[], windows: [] as number[] };
  stack.forEach((b, i) => {
    const r = rate(b);
    const prev = stack[i - 1];
    const next = stack[i + 1];
    if (prev && next && rate(prev) === r && rate(next) === r) return;
    out.x.push(b.sp / b.n);
    out.y.push(r);
    out.n.push(b.n);
    out.windows.push(b.win.size);
  });
  return out;
}

function merge(into: Block, b: Block): void {
  into.sp += b.sp;
  into.k += b.k;
  into.n += b.n;
  for (const w of b.win) into.win.add(w);
}

export interface CalibRow {
  lo: number;
  hi: number;
  n: number;
  meanP: number;
  hitRate: number;
}

/** Equal-count quantile bins of the predictions (deciles by default), each with mean p and hit rate. */
export function calibrationTable(p: number[], y: number[], bins = 10): CalibRow[] {
  const idx = p.map((_, i) => i).sort((a, b) => p[a]! - p[b]!);
  const out: CalibRow[] = [];
  for (let k = 0; k < bins; k++) {
    const part = idx.slice(Math.floor((k * idx.length) / bins), Math.floor(((k + 1) * idx.length) / bins));
    const n = part.length;
    out.push({
      lo: n ? p[part[0]!]! : NaN,
      hi: n ? p[part[n - 1]!]! : NaN,
      n,
      meanP: n ? part.reduce((s, i) => s + p[i]!, 0) / n : NaN,
      hitRate: n ? part.reduce((s, i) => s + y[i]!, 0) / n : NaN,
    });
  }
  return out;
}

/**
 * Reliability plot as text: one line per bin, predicted p (`|`) and observed hit rate (`*`) on a
 * 0–1 axis. A well calibrated model puts the `*` on the `|`.
 */
export function reliabilityAscii(rows: CalibRow[], width = 50): string {
  const col = (v: number) => Math.max(0, Math.min(width, Math.round(v * width)));
  const lines = [`pred   obs    0${' '.repeat(width - 2)}1`];
  for (const r of rows) {
    if (!r.n) continue;
    const line = Array.from({ length: width + 1 }, () => '.');
    line[col(r.meanP)] = '|';
    line[col(r.hitRate)] = line[col(r.hitRate)] === '|' ? '#' : '*';
    lines.push(`${r.meanP.toFixed(3)}  ${r.hitRate.toFixed(3)}  ${line.join('')}`);
  }
  lines.push('| = predicted p, * = observed hit rate, # = both');
  return lines.join('\n');
}
