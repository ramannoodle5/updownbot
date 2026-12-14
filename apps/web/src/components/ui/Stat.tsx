import type { ReactNode } from 'react';
import { cn } from '../../lib/cn';

export function Stat({ label, value, hint, className }: { label: string; value: ReactNode; hint?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <span className="text-xs font-medium uppercase tracking-wider text-muted">{label}</span>
      <span className="tabular-nums text-2xl font-semibold text-text sm:text-3xl">{value}</span>
      {hint ? <span className="text-xs text-muted">{hint}</span> : null}
    </div>
  );
}
