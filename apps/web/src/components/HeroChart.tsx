import type { PublicCall } from '../lib/queries/public';
import type { MiniBar } from '../lib/queries/market';
import { sparkline } from '../lib/sparkline';
import { Icon } from './ui/Icon';

const W = 640;
const H = 240;
const PAD = 18;

/**
 * Server-rendered BTC line for the landing hero (the last hour of real 1-minute closes, the same
 * candles /api/bars serves) with settled callout markers. No data yet: an honest empty state, never
 * a made-up line. The full interactive chart lives on the dashboard.
 */
export function HeroChart({ bars, calls }: { bars: MiniBar[]; calls: PublicCall[] }) {
  const s = sparkline(bars, W, H, PAD);
  if (!s) {
    return (
      <div className="grid aspect-[640/240] w-full place-items-center px-6 text-center text-sm text-muted">
        No Bitcoin price data yet. The chart fills in once the engine has recorded its first minutes.
      </div>
    );
  }
  const series = bars;
  const t0 = series[0]!.t;
  const t1 = series[series.length - 1]!.t;
  const markers = calls
        .map((c) => ({ c, t: Math.floor(c.publishedAt.getTime() / 1000) }))
        .filter(({ t }) => t >= t0 && t <= t1)
        .map(({ c, t }) => {
          const near = series.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
          return { c, x: s.x(t), y: s.y(near.c) };
        });
  const last = series[series.length - 1]!;

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label="Bitcoin price, last hour, with settled callouts">
        <defs>
          <linearGradient id="hc-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" style={{ stopColor: 'var(--color-accent)', stopOpacity: 0.16 }} />
            <stop offset="100%" style={{ stopColor: 'var(--color-accent)', stopOpacity: 0 }} />
          </linearGradient>
          <linearGradient id="hc-line" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" style={{ stopColor: 'var(--color-accent)' }} />
            <stop offset="100%" style={{ stopColor: 'var(--color-accent-bright)' }} />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={0} x2={W} y1={H * f} y2={H * f} style={{ stroke: 'var(--color-border)' }} strokeDasharray="3 6" />
        ))}
        <path d={s.area} fill="url(#hc-fill)" />
        <path d={s.line} fill="none" stroke="url(#hc-line)" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
        {markers.map(({ c, x, y }) => {
          const up = c.direction === 'UP';
          const color = up ? 'var(--color-accent-bright)' : 'var(--color-down)';
          const my = up ? y + 16 : y - 16;
          const settled = c.outcome === 'WIN' || c.outcome === 'LOSS';
          return (
            <g key={c.id}>
              <line x1={x} x2={x} y1={y} y2={my} style={{ stroke: color }} strokeOpacity={0.5} />
              <path d={up ? `M${x},${my - 6} l6,10 h-12 Z` : `M${x},${my + 6} l6,-10 h-12 Z`} style={{ fill: color }} />
              <text x={settled ? x - 1 : x} y={up ? my + 18 : my - 10} textAnchor={settled ? 'end' : 'middle'} fontSize="11" fontWeight="700" style={{ fill: color }}>
                {c.grade}
              </text>
              {settled ? (
                <Icon
                  name={c.outcome === 'WIN' ? 'check' : 'x'}
                  label={c.outcome === 'WIN' ? 'won' : 'lost'}
                  x={x + 1} y={(up ? my + 18 : my - 10) - 9} width={10} height={10} weight={3}
                  style={{ color }}
                />
              ) : null}
            </g>
          );
        })}
        <circle cx={s.x(last.t)} cy={s.y(last.c)} r={4.5} style={{ fill: 'var(--color-accent-bright)' }} />
        <circle cx={s.x(last.t)} cy={s.y(last.c)} r={10} style={{ fill: 'var(--color-accent)' }} opacity={0.25} className="animate-pulse-dot" />
      </svg>
    </div>
  );
}
