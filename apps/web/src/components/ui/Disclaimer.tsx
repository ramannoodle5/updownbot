import { cn } from '../../lib/cn';

/** Exact wording required by spec §10 (landing page, dashboard footer, share cards). */
export const DISCLAIMER_TEXT =
  "Not financial advice. Prediction markets are risky. Past results don't guarantee future results.";

export function Disclaimer({ className }: { className?: string }) {
  return <p className={cn('text-xs leading-relaxed text-muted', className)}>{DISCLAIMER_TEXT}</p>;
}
