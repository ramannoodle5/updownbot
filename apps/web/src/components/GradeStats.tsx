import Link from 'next/link';
import type { Summary } from '../lib/stats';
import { SHOWN_GRADES } from '../lib/stats';
import { signedPct } from '../lib/format';
import { Card } from './ui/Card';
import { GradeBadge } from './ui/GradeBadge';

const BANDS = { 'A+': '70%+', A: '64–70%', B: '58–64%' } as const;

/** One card per grade: win rate, calls and ROI, straight from the record. */
export function GradeStats({ summary, compact }: { summary: Summary; compact?: boolean }) {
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
              <Link href={`/results?grade=${encodeURIComponent(g)}`} className="mt-4 inline-block text-xs text-accent-bright hover:underline">
                See {g} calls →
              </Link>
            )}
          </Card>
        );
      })}
    </div>
  );
}
