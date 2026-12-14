import Link from 'next/link';
import type { Summary } from '../lib/stats';
import { SHOWN_GRADES } from '../lib/stats';
import { signedPct } from '../lib/format';
import { Card } from './ui/Card';
import { GradeBadge } from './ui/GradeBadge';
import { Icon } from './ui/Icon';
import { gradeBands } from '../lib/gate';

/** "70%+", "64–70%", "58–64%": the shared grade table (both markets' calls are summed here). */
function bandLabels(): Record<'A+' | 'A' | 'B', string> {
  const b = gradeBands();
  const p = (x: number) => Math.round(x * 100);
  return { 'A+': `${p(b['A+'][0])}%+`, A: `${p(b.A[0])}–${p(b.A[1])}%`, B: `${p(b.B[0])}–${p(b.B[1])}%` };
}

/** One card per grade: win rate, calls and ROI, straight from the record. */
export function GradeStats({ summary, compact }: { summary: Summary; compact?: boolean }) {
  const BANDS = bandLabels();
  return (
    <div className="grid gap-4 sm:grid-cols-3">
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
            <div className="mt-3 flex items-center justify-between text-sm">
              <span className="tabular-nums text-muted">{b.wins} of {b.n} calls</span>
              <span className={b.roiPct > 0 ? 'tabular-nums text-accent-bright' : b.roiPct < 0 ? 'tabular-nums text-down' : 'tabular-nums text-muted'}>
                {b.n ? `${signedPct(b.roiPct)} ROI` : 'no calls yet'}
              </span>
            </div>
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
