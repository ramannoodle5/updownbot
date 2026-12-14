import { cn } from '../../lib/cn';

/**
 * "{agree} / {total} indicators" with a bar: how many of the indicators point the same way.
 * `muted` (no call yet) draws the bar grey, so a strong tally never looks like a call.
 */
export function AgreementMeter({ agree, total, className, muted }: { agree: number; total: number; className?: string; muted?: boolean }) {
  const frac = total > 0 ? Math.min(1, Math.max(0, agree / total)) : 0;
  return (
    <div className={cn('w-full', className)}>
      <div className="flex items-center justify-between text-xs text-muted">
        <span>Indicators that agree</span>
        <span className={cn('tabular-nums font-semibold', muted ? 'text-muted' : 'text-text')}>{agree} / {total} indicators</span>
      </div>
      <div
        role="meter"
        aria-label="Indicators that agree"
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={agree}
        className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-2"
      >
        <div className={cn('h-full rounded-full transition-[width] duration-500', muted ? 'bg-muted/50' : 'bg-accent')} style={{ width: `${frac * 100}%` }} />
      </div>
    </div>
  );
}
