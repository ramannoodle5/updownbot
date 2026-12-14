export interface Point {
  t: number;
  c: number;
}

const r = (v: number) => Math.round(v * 100) / 100;

/** SVG paths for a price series in a w×h box with `pad` px of inner padding. Null below 2 points. */
export function sparkline(points: readonly Point[], w: number, h: number, pad: number) {
  if (points.length < 2) return null;
  const t0 = points[0]!.t;
  const t1 = points[points.length - 1]!.t;
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of points) {
    lo = Math.min(lo, p.c);
    hi = Math.max(hi, p.c);
  }
  const span = hi - lo || Math.abs(hi) * 1e-6 || 1;
  const x = (t: number) => r(pad + ((t - t0) / (t1 - t0 || 1)) * (w - 2 * pad));
  const y = (c: number) => r(pad + (1 - (c - lo) / span) * (h - 2 * pad));
  const line = points.map((p, i) => `${i ? 'L' : 'M'}${x(p.t)},${y(p.c)}`).join(' ');
  const area = `${line} L${x(t1)},${h} L${x(t0)},${h} Z`;
  return { line, area, x, y, lo, hi };
}
