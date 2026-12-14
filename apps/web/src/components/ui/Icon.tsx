import type { SVGProps } from 'react';
import { cn } from '../../lib/cn';

/**
 * DexUp's icon set, drawn like the logo chevron (components/Logo.tsx): a 24×24 box, currentColor
 * strokes, round caps and joins, no fill. Use these instead of emoji or Unicode symbols.
 */
const PATHS = {
  // Chevron arrows, the logo's own shape with a stem.
  arrowUp: ['M5 12.5 12 5.5l7 7', 'M12 6v13'],
  arrowDown: ['M5 11.5 12 18.5l7-7', 'M12 18V5'],
  check: ['M5 12.5 10 17.5 19 7'],
  x: ['M6.5 6.5 17.5 17.5', 'M17.5 6.5 6.5 17.5'],
  minus: ['M6 12h12'],
  alert: ['M12 4 21 19.5H3Z', 'M12 10v4', 'M12 17.2v.1'],
  bolt: ['M13 3 5.5 13.5H12L11 21l7.5-10.5H12Z'],
  lock: ['M6 11h12v9H6Z', 'M8.5 11V8a3.5 3.5 0 0 1 7 0v3'],
  clock: ['M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17Z', 'M12 7.5V12l3 2'],
  externalLink: ['M14 5h5v5', 'M19 5l-8 8', 'M17 14v5H5V7h5'],
  chevronRight: ['M9.5 5.5 16 12l-6.5 6.5'],
  chevronLeft: ['M14.5 5.5 8 12l6.5 6.5'],
  arrowRight: ['M5 12h13', 'M12.5 6 18.5 12l-6 6'],
} as const;

export type IconName = keyof typeof PATHS;
/** A size utility in className (size-4, sm:size-10, h-5, w-5…) replaces the default 1em size. */
const SIZED = /(^|\s)([a-z0-9-]+:)*(size|w|h)-/;
export const ICON_NAMES = Object.keys(PATHS) as IconName[];

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name' | 'children'> {
  name: IconName;
  /** Accessible name. Without it the icon is decorative (aria-hidden). */
  label?: string;
  /** Stroke width, 2.5–3 like the logo (default 2.75). */
  weight?: number;
}

export function Icon({ name, label, weight = 2.75, className, ...rest }: IconProps) {
  // Sized like the text around it (1em), unless placed with width/height, e.g. inside another SVG.
  const a11y = label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true as const };
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={weight}
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      data-icon={name}
      className={cn('inline-block shrink-0', rest.width === undefined && !SIZED.test(className ?? '') && 'size-[1em]', className)}
      {...a11y}
      {...rest}
    >
      {PATHS[name].map((d) => <path key={d} d={d} />)}
    </svg>
  );
}
