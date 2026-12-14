import type { HTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

/** Deep-purple surface. `glow` is reserved for key live elements. */
export function Card({ glow, className, ...rest }: HTMLAttributes<HTMLDivElement> & { glow?: boolean }) {
  return (
    <div
      className={cn(
        'rounded-2xl border border-border bg-surface/90',
        glow && 'glow border-accent/60',
        className,
      )}
      {...rest}
    />
  );
}
