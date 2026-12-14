/**
 * Isotonic regression by pool-adjacent-violators. Returns block knots (x = mean p of the block,
 * y = hit rate of the block), x strictly increasing and y non-decreasing, ready for
 * `ModelSpec.calib` (core interpolates linearly between knots and clamps outside them).
 */
export function fitIsotonic(pRaw: number[], y: number[]): { x: number[]; y: number[] } {
  const idx = pRaw.map((_, i) => i).sort((a, b) => pRaw[a]! - pRaw[b]!);
  // Blocks: sum of p, sum of y, count. Equal p values start in one block.
  const sp: number[] = [];
  const sy: number[] = [];
  const cnt: number[] = [];
  let lastP = NaN;
  for (const i of idx) {
    const p = pRaw[i]!;
    if (p === lastP) {
      const k = cnt.length - 1;
      sp[k]! += p;
      sy[k]! += y[i]!;
      cnt[k]!++;
    } else {
      sp.push(p);
      sy.push(y[i]!);
      cnt.push(1);
      lastP = p;
    }
    // Pool while the previous block's mean exceeds the last one's.
    while (cnt.length > 1) {
      const k = cnt.length - 1;
      if (sy[k - 1]! / cnt[k - 1]! <= sy[k]! / cnt[k]!) break;
      sp[k - 1]! += sp[k]!;
      sy[k - 1]! += sy[k]!;
      cnt[k - 1]! += cnt[k]!;
      sp.pop();
      sy.pop();
      cnt.pop();
    }
  }
  return { x: sp.map((s, k) => s / cnt[k]!), y: sy.map((s, k) => s / cnt[k]!) };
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
