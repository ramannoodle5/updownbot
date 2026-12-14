import type { PublicCall } from '../lib/queries/public';
import type { MiniBar } from '../lib/queries/market';
import { sparkline } from '../lib/sparkline';

const W = 640;
const H = 240;
const PAD = 18;

/** A calm deterministic series for when no market data is available yet. */
function sampleBars(): MiniBar[] {
  const out: MiniBar[] = [];
  let c = 100_000;
  for (let i = 0; i < 60; i++) {
    c += Math.sin(i / 4.2) * 38 + Math.cos(i / 2.3) * 17 + (i > 38 ? 22 : -4);
    out.push({ t: i * 60, c });
  }
  return out;
}

/**
 * Server-rendered BTC line for the landing hero (last hour of 1-minute closes) with delayed
 * callout markers. The full interactive chart lives on the dashboard.
 */
export function HeroChart({ bars, calls }: { bars: MiniBar[]; calls: PublicCall[] }) {
  const sample = bars.length < 2;
  const series = sample ? sampleBars() : bars;
  const s = sparkline(series, W, H, PAD)!;
  const t0 = series[0]!.t;
  const t1 = series[series.length - 1]!.t;
  const markers = sample
    ? []
    : calls
        .map((c) => ({ c, t: Math.floor(c.publishedAt.getTime() / 1000) }))
        .filter(({ t }) => t >= t0 && t <= t1)
        .map(({ c, t }) => {
          const near = series.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
          return { c, x: s.x(t), y: s.y(near.c) };
        });
  const last = series[series.length - 1]!;

  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={sample ? 'Sample Bitcoin price line' : 'Bitcoin price, last hour, with delayed callouts'}>
        <defs>
          <linearGradient id="hc-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#8B5CF6" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#8B5CF6" stopOpacity="0" />
          </linearGradient>
          <linearGradient id="hc-line" x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor="#6D4BD8" />
            <stop offset="100%" stopColor="#A78BFA" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} x1={0} x2={W} y1={H * f} y2={H * f} stroke="rgba(255,255,255,0.07)" strokeDasharray="3 6" />
        ))}
        <path d={s.area} fill="url(#hc-fill)" />
        <path d={s.line} fill="none" stroke="url(#hc-line)" strokeWidth={2.5} strokeLinejoin="round" strokeLinecap="round" />
        {markers.map(({ c, x, y }) => {
          const up = c.direction === 'UP';
          const color = up ? '#A78BFA' : '#F43F5E';
          const my = up ? y + 16 : y - 16;
          return (
            <g key={c.id}>
              <line x1={x} x2={x} y1={y} y2={my} stroke={color} strokeOpacity={0.5} />
              <path d={up ? `M${x},${my - 6} l6,10 h-12 Z` : `M${x},${my + 6} l6,-10 h-12 Z`} fill={color} />
              <text x={x} y={up ? my + 18 : my - 10} textAnchor="middle" fontSize="11" fontWeight="700" fill={color}>
                {c.grade}{c.outcome === 'WIN' ? ' ✓' : c.outcome === 'LOSS' ? ' ✗' : ''}
              </text>
            </g>
          );
        })}
        <circle cx={s.x(last.t)} cy={s.y(last.c)} r={4.5} fill="#A78BFA" />
        <circle cx={s.x(last.t)} cy={s.y(last.c)} r={10} fill="#8B5CF6" opacity={0.25} className="animate-pulse-dot" />
      </svg>
      {sample ? (
        <span className="absolute right-3 top-3 rounded-full border border-border bg-bg/80 px-2 py-0.5 text-[10px] font-medium uppercase tracking-wider text-muted">
          Sample
        </span>
      ) : null}
    </div>
  );
}
