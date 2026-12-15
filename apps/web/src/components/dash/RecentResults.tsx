import type { MarketKind } from '@dexup/core';
import { EMPTY_RECORD } from '../../lib/copy';
import type { ResultSummary } from '../../../../engine/src/bus.ts';
import { cn } from '../../lib/cn';
import { RESULTS_PER_MARKET } from '../../lib/live';
import { Icon, type IconName } from '../ui/Icon';

const ICON: Record<ResultSummary['outcome'], { name: IconName; label: string; cls: string }> = {
  WIN: { name: 'check', label: 'won', cls: 'border-accent/40 bg-accent/15 text-accent-bright' },
  LOSS: { name: 'x', label: 'lost', cls: 'border-down/40 bg-down/10 text-down' },
  VOID: { name: 'minus', label: 'void', cls: 'border-border bg-surface-2 text-muted' },
};

/** The last 25 settled calls for this market, newest first. */
export function RecentResults({ results, kind }: { results: ResultSummary[]; kind: MarketKind }) {
  const last = results.filter((r) => r.kind === kind).slice(0, RESULTS_PER_MARKET);
  return (
    <div>
      <p className="text-xs font-medium uppercase tracking-wider text-muted">Recent</p>
      {last.length === 0 ? (
        <p className="mt-2 text-sm text-muted">{EMPTY_RECORD}</p>
      ) : (
        <ul aria-label="Recent results" className="mt-2 flex flex-wrap gap-1.5">
          {last.map((r) => {
            const i = ICON[r.outcome];
            return (
              <li
                key={r.id}
                data-outcome={r.outcome}
                title={`${r.grade} ${r.direction} · ${i.label}`}
                className={cn('inline-flex size-6 items-center justify-center rounded-md border', i.cls)}
              >
                <Icon name={i.name} label={`${r.grade} ${r.direction} ${i.label}`} className="size-3.5" />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
