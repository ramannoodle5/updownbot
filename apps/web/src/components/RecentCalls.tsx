import Link from 'next/link';
import type { PublicCall } from '../lib/queries/public';
import { cn } from '../lib/cn';
import { EMPTY_RECORD } from '../lib/copy';
import { marketLabel } from '../lib/format';
import { Icon } from './ui/Icon';

/** A row of the latest settled calls as small chips linking to each call. */
export function RecentCalls({ calls }: { calls: PublicCall[] }) {
  if (!calls.length) {
    return <p className="text-sm text-muted">{EMPTY_RECORD}</p>;
  }
  return (
    <ul className="flex flex-wrap gap-2">
      {calls.map((c) => {
        const win = c.outcome === 'WIN';
        const loss = c.outcome === 'LOSS';
        return (
          <li key={c.id}>
            <Link
              href={`/results/${c.id}`}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium tabular-nums transition-colors',
                win && 'border-accent/35 bg-transparent text-accent-bright hover:bg-surface-2',
                loss && 'border-down/40 bg-down/10 text-down hover:bg-down/20',
                !win && !loss && 'border-border bg-surface-2 text-muted',
              )}
              title={`${marketLabel(c.kind)} ${c.direction} ${c.grade}: ${c.outcome}`}
            >
              <Icon name={c.direction === 'UP' ? 'arrowUp' : 'arrowDown'} label={c.direction} />
              {c.grade}
              <span className="inline-flex items-center gap-0.5">{win ? <><Icon name="check" />won</> : loss ? <><Icon name="x" />lost</> : 'void'}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
