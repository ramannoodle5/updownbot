import Link from 'next/link';

/** DexUp wordmark: a violet up-chevron mark plus the name. */
export function Logo() {
  return (
    <Link href="/" className="group inline-flex items-center gap-2" aria-label="DexUp home">
      <span className="relative inline-flex size-8 items-center justify-center rounded-lg border border-accent/50 bg-gradient-to-br from-accent/40 to-surface-2">
        <svg viewBox="0 0 24 24" className="size-4.5 text-accent-bright" aria-hidden="true">
          <path d="M4 16.5 12 7.5l8 9" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </span>
      <span className="text-lg font-bold tracking-tight text-text">
        Dex<span className="text-accent-bright">Up</span>
      </span>
    </Link>
  );
}
