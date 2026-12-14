import { INDICATORS, type Group } from '@dexup/core';
import { Icon } from '../ui/Icon';

const GROUPS: { group: Group; label: string }[] = [
  { group: 'flow', label: 'Order flow' },
  { group: 'trend', label: 'Trend' },
  { group: 'momentum', label: 'Momentum' },
  { group: 'vol', label: 'Volatility' },
];

function Vote({ label, v }: { label: string; v: number }) {
  const x = Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0));
  const up = x >= 0;
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_7rem] items-center gap-3 py-1 text-xs">
      <span className="truncate text-muted" title={label}>{label}</span>
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={-1}
        aria-valuemax={1}
        aria-valuenow={Math.round(x * 100) / 100}
        className="relative h-1.5 rounded-full bg-surface-2"
      >
        <span className="absolute inset-y-[-2px] left-1/2 w-px bg-border" aria-hidden="true" />
        <span
          className={up ? 'absolute inset-y-0 left-1/2 rounded-r-full bg-accent' : 'absolute inset-y-0 right-1/2 rounded-l-full bg-down'}
          style={{ width: `${Math.abs(x) * 50}%` }}
        />
      </div>
    </li>
  );
}

/** Pro: every indicator's vote at publish time, grouped, from −1 (down) to +1 (up). */
export function IndicatorDrawer({ votes }: { votes: Record<string, number> }) {
  return (
    <details className="group rounded-2xl border border-border bg-surface/90 p-4 sm:p-5">
      <summary className="flex cursor-pointer list-none items-center justify-between text-sm font-semibold text-text">
        <span>All {INDICATORS.length} indicators</span>
        <span className="text-xs font-normal text-muted">
          <span className="inline-flex items-center gap-0.5 text-down"><Icon name="chevronLeft" />down</span> · <span className="inline-flex items-center gap-0.5 text-accent-bright">up<Icon name="chevronRight" /></span>
          <Icon name="chevronRight" className="ml-2 inline-block transition-transform group-open:rotate-90" />
        </span>
      </summary>
      <div className="mt-4 grid gap-x-8 gap-y-4 sm:grid-cols-2">
        {GROUPS.map(({ group, label }) => (
          <section key={group}>
            <h3 className="text-xs font-medium uppercase tracking-wider text-muted">{label}</h3>
            <ul className="mt-1.5">
              {INDICATORS.filter((i) => i.group === group).map((i) => (
                <Vote key={i.id} label={i.label} v={votes[i.id] ?? 0} />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </details>
  );
}
