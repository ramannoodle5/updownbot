import { cn } from '../../lib/cn';
import { Icon } from './Icon';

export type Dir = 'UP' | 'DOWN';

/** Direction with a shape and a word, so it is never told by color alone. */
export function DirectionPill({ dir, size = 'md', className }: { dir: Dir; size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const up = dir === 'UP';
  return (
    <span
      data-dir={dir}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border font-semibold tracking-wide',
        size === 'sm' && 'px-2 py-0.5 text-xs',
        size === 'md' && 'px-3 py-1 text-sm',
        size === 'lg' && 'px-4 py-1.5 text-lg',
        up ? 'border-accent/50 bg-accent/10 text-accent-bright' : 'border-down/50 bg-down/10 text-down',
        className,
      )}
    >
      <Icon name={up ? 'arrowUp' : 'arrowDown'} weight={3} />
      <span>{dir}</span>
    </span>
  );
}
