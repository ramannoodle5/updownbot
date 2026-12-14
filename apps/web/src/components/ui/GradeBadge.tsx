import { cn } from '../../lib/cn';

export type ShownGrade = 'A+' | 'A' | 'B';

const styles: Record<ShownGrade, string> = {
  // A+: solid violet with a glow, the strongest call.
  'A+': 'bg-accent text-white border-accent-bright glow',
  // A: solid violet.
  A: 'bg-accent text-white border-accent',
  // B: violet outline only.
  B: 'bg-transparent text-accent-bright border-accent',
};

const sizes = {
  sm: 'h-6 min-w-8 px-1.5 text-xs rounded-md',
  md: 'h-8 min-w-10 px-2 text-sm rounded-lg',
  lg: 'h-11 min-w-14 px-3 text-xl rounded-xl',
};

export function GradeBadge({ grade, size = 'md', className }: { grade: ShownGrade; size?: keyof typeof sizes; className?: string }) {
  return (
    <span
      data-grade={grade}
      aria-label={`Grade ${grade}`}
      className={cn('inline-flex items-center justify-center border font-bold tracking-tight', sizes[size], styles[grade], className)}
    >
      {grade}
    </span>
  );
}
