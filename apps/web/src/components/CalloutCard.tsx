import type { ReactNode } from 'react';
import { cn } from '../lib/cn';
import { Card } from './ui/Card';
import { DirectionPill, type Dir } from './ui/DirectionPill';
import { GradeBadge, type ShownGrade } from './ui/GradeBadge';
import { Icon } from './ui/Icon';

export interface CalloutCardProps {
  market: string;
  dir: Dir;
  grade: ShownGrade;
  /** Calibrated win chance, 0..1. */
  winChance: number;
  /** Worth it up to this price, 0..1. */
  worthUpTo: number;
  /** Current Polymarket price for the called side, 0..1. */
  polyNow: number;
  agree: number;
  total: number;
  reasons: string[];
  timeLeft: ReactNode;
  tag?: ReactNode;
  glow?: boolean;
  className?: string;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2.5">
      <span className="text-sm text-muted">{label}</span>
      <span className="tabular-nums text-base font-semibold text-text">{children}</span>
    </div>
  );
}

/** The callout panel as a subscriber sees it (spec §6.1). Presentational only. */
export function CalloutCard(p: CalloutCardProps) {
  const ok = p.polyNow <= p.worthUpTo;
  const agreePct = Math.round((p.agree / p.total) * 100);
  return (
    <Card glow={p.glow} className={cn('relative overflow-hidden p-5 sm:p-6', p.className)}>
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-semibold uppercase tracking-[0.16em] text-muted">{p.market}</span>
        {p.tag}
      </div>
      <div className="mt-4 flex items-center justify-between">
        <DirectionPill dir={p.dir} size="lg" />
        <GradeBadge grade={p.grade} size="lg" />
      </div>
      <div className="mt-5 divide-y divide-border/70 border-y border-border/70">
        <Row label="Win chance">{Math.round(p.winChance * 100)}%</Row>
        <Row label="Worth it up to">{Math.round(p.worthUpTo * 100)}¢</Row>
        <Row label="Polymarket now">
          <span className={ok ? 'text-accent-bright' : 'text-down'}>
            {Math.round(p.polyNow * 100)}¢ <Icon name={ok ? 'check' : 'x'} label={ok ? 'worth it' : 'too high'} className="ml-0.5 align-[-0.125em]" />
          </span>
        </Row>
        <Row label="Window closes in">{p.timeLeft}</Row>
      </div>
      <div className="mt-4">
        <div className="flex items-center justify-between text-xs text-muted">
          <span>Indicators that agree</span>
          <span className="tabular-nums text-text">{p.agree} / {p.total}</span>
        </div>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
          <div className="h-full rounded-full bg-gradient-to-r from-accent to-accent-bright" style={{ width: `${agreePct}%` }} />
        </div>
      </div>
      <ul className="mt-4 space-y-1.5 text-sm text-text/90">
        {p.reasons.slice(0, 3).map((r) => (
          <li key={r} className="flex gap-2"><Icon name="chevronRight" className="mt-0.5 text-accent-bright" />{r}</li>
        ))}
      </ul>
    </Card>
  );
}
