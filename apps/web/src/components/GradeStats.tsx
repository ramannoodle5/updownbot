import Link from 'next/link';
import type { Summary } from '../lib/stats';
import { SHOWN_GRADES } from '../lib/stats';
import { Card } from './ui/Card';
import { GradeBadge } from './ui/GradeBadge';
import { Icon } from './ui/Icon';
import { gradeBands } from '../lib/gate';

/** "70%+": the spec grade band (only A+ calls are made and shown). */
function bandLabels(): Record<'A+', string> {
  const b = gradeBands();
  return { 'A+': `${Math.round(b['A+'][0] * 100)}%+` };
}

/** One card per grade: win rate and calls, straight from the record (no ROI or P&L is shown). */
export function GradeStats({ summary, compact }: { summary: Summary; compact?: boolean }) {
  const BANDS = bandLabels();
  return (
    <div className="grid gap-4">
      {SHOWN_GRADES.map((g) => {
        const b = summary.byGrade[g];
        return (
          <Card key={g} className="p-5 sm:p-6">
            <div className="flex items-center justify-between">
              <GradeBadge grade={g} />
              <span className="text-xs text-muted">grade band {BANDS[g]}</span>
            </div>
            <div className="mt-5 flex items-baseline gap-2">
              <span className="tabular-nums text-4xl font-bold tracking-tight text-text">{b.n ? `${b.winRate.toFixed(1)}%` : '—'}</span>
              <span className="text-sm text-muted">won</span>
            </div>
            <p className="mt-3 tabular-nums text-sm text-muted">{b.n ? `${b.wins} of ${b.n} calls` : 'no calls yet'}</p>
            {!compact ? null : (
              <Link href={`/results?grade=${encodeURIComponent(g)}`} className="mt-4 inline-flex items-center gap-1 text-xs text-accent-bright hover:underline">
                See {g} calls <Icon name="arrowRight" className="size-3" />
              </Link>
            )}
          </Card>
        );
      })}
    </div>
  );
}
