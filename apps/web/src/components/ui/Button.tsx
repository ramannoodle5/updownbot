import Link from 'next/link';
import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cn } from '../../lib/cn';

type Variant = 'primary' | 'secondary' | 'ghost';
type Size = 'sm' | 'md' | 'lg';

const base =
  'inline-flex items-center justify-center gap-2 rounded-xl font-semibold transition-colors ' +
  'disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap';

const variants: Record<Variant, string> = {
  primary:
    'bg-accent text-white hover:bg-accent-bright hover:text-bg shadow-[0_8px_30px_-10px_rgb(139_92_246/0.8)]',
  secondary: 'border border-border bg-surface-2 text-text hover:border-accent/60',
  ghost: 'text-muted hover:text-text hover:bg-surface-2/60',
};

const sizes: Record<Size, string> = {
  sm: 'h-9 px-3.5 text-sm',
  md: 'h-11 px-5 text-sm',
  lg: 'h-12 px-6 text-base',
};

export function buttonClass(variant: Variant = 'primary', size: Size = 'md', className?: string): string {
  return cn(base, variants[variant], sizes[size], className);
}

type CommonProps = { variant?: Variant; size?: Size; className?: string; children: ReactNode };
type LinkProps = CommonProps & { href: string };
type NativeProps = CommonProps & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className' | 'children'> & { href?: undefined };

/** A button, or a link styled as one when `href` is given. */
export function Button(props: LinkProps | NativeProps) {
  if (props.href !== undefined) {
    const { variant, size, className, children, href } = props;
    return <Link href={href} className={buttonClass(variant, size, className)}>{children}</Link>;
  }
  const { variant, size, className, children, href: _href, ...rest } = props;
  return <button className={buttonClass(variant, size, className)} {...rest}>{children}</button>;
}
