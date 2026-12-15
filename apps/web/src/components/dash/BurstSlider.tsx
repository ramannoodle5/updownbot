'use client';

import { BURST_LEVELS } from '@dexup/core';
import { BURST_MAX, BURST_MIN, BURST_STEP, burstText, levelFor } from '../../lib/burst';
import { cn } from '../../lib/cn';

const pct = (x: number) => `${Math.round(x * 100)}%`;
const signed = (x: number) => `${x >= 0 ? '+' : '−'}${Math.round(Math.abs(x) * 100)}%`;

/**
 * The 5m burst slider, right under the chart: lower means more calls that win less often, higher
 * means fewer calls that win more. Shows what the setting did on past windows.
 */
export function BurstSlider({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const level = levelFor(value);
  return (
    <div data-testid="burst-slider" className="mt-3 rounded-xl border border-border bg-bg/60 px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <label htmlFor="burst-range" className="text-sm font-semibold text-text">
          Burst size <span className="font-normal text-muted">· how hard Bitcoin must move at 0:30 for a call</span>
        </label>
        <span className="text-sm tabular-nums text-text" data-testid="burst-value">at least {burstText(value)}</span>
      </div>
      <input
        id="burst-range"
        type="range"
        min={BURST_MIN}
        max={BURST_MAX}
        step={BURST_STEP}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        aria-valuetext={`at least ${burstText(value)}: about ${Math.round(level.callsPerDay)} calls a day, ${pct(level.winRate)} won`}
        className="mt-2 w-full cursor-pointer accent-[var(--color-accent)]"
      />
      <div className="flex justify-between text-[11px] tabular-nums text-muted" aria-hidden="true">
        {BURST_LEVELS.map((l) => (
          <span key={l.z} className={cn(l.z === level.z && 'font-semibold text-text')}>{burstText(l.z)}</span>
        ))}
      </div>
      <dl data-testid="burst-stats" className="mt-3 grid grid-cols-3 gap-2 text-center">
        <div>
          <dt className="text-[11px] uppercase tracking-wider text-muted">Calls a day</dt>
          <dd className="text-lg font-semibold tabular-nums text-text">~{Math.round(level.callsPerDay)}</dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase tracking-wider text-muted">Won</dt>
          <dd className={cn('text-lg font-semibold tabular-nums', level.winRate >= 0.8 ? 'text-up' : level.winRate >= 0.75 ? 'text-text' : 'text-down')}>
            {pct(level.winRate)}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] uppercase tracking-wider text-muted">Profit per $1</dt>
          <dd className="text-lg font-semibold tabular-nums text-text">{signed(level.profit)}</dd>
        </div>
      </dl>
      <p className="mt-2 text-xs text-muted">
        Lower: more calls, lower win rate. Higher: fewer calls, higher win rate. Tested on Dec 7–13 on Polymarket’s own
        results, buying at the real price and holding to the close. Your setting also decides which calls alert you.
      </p>
    </div>
  );
}
