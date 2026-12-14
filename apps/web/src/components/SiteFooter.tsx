import Link from 'next/link';
import { Disclaimer } from './ui/Disclaimer';
import { Logo } from './Logo';

export function SiteFooter() {
  return (
    <footer className="mt-24 border-t border-border/70">
      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-5 py-10 sm:px-8">
        <div className="flex flex-col justify-between gap-6 sm:flex-row sm:items-center">
          <Logo />
          <nav className="flex flex-wrap gap-x-6 gap-y-2 text-sm text-muted" aria-label="Footer">
            <Link href="/results" className="hover:text-text">Track record</Link>
            <Link href="/pricing" className="hover:text-text">Pricing</Link>
            <Link href="/terms" className="hover:text-text">Terms</Link>
            <Link href="/privacy" className="hover:text-text">Privacy</Link>
            <Link href="/disclaimer" className="hover:text-text">Disclaimer</Link>
          </nav>
        </div>
        <Disclaimer />
        <p className="text-xs text-muted/70">
          DexUp is not affiliated with Polymarket. Callouts are information only; DexUp never places trades for you.
        </p>
      </div>
    </footer>
  );
}
