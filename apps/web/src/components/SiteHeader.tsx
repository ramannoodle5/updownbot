import Link from 'next/link';
import type { ReactNode } from 'react';
import { Logo } from './Logo';

export function SiteHeader({ auth }: { auth: ReactNode }) {
  return (
    <header className="sticky top-0 z-40 border-b border-border/60 bg-bg/75 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-5 sm:px-8">
        <Logo />
        <nav className="flex items-center gap-1 sm:gap-2" aria-label="Main">
          <Link href="/results" className="rounded-lg px-2.5 py-2 text-sm font-medium text-muted hover:text-text sm:px-3">
            Results
          </Link>
          <Link href="/pricing" className="rounded-lg px-2.5 py-2 text-sm font-medium text-muted hover:text-text sm:px-3">
            Pricing
          </Link>
          <div className="ml-1 sm:ml-2">{auth}</div>
        </nav>
      </div>
    </header>
  );
}
