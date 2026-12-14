import type { ReactNode } from 'react';
import { Disclaimer } from './ui/Disclaimer';

const DRAFT_COMMENT = '<!-- draft. Have a lawyer review before charging -->';

/** Shared layout for /terms, /privacy and /disclaimer. Emits the draft marker as an HTML comment. */
export function LegalPage({ title, updated, children }: { title: string; updated: string; children: ReactNode }) {
  return (
    <article className="mx-auto max-w-3xl px-5 py-14 sm:px-8 sm:py-20">
      {/* draft. Have a lawyer review before charging */}
      <div hidden dangerouslySetInnerHTML={{ __html: DRAFT_COMMENT }} />
      <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent-bright">Legal</p>
      <h1 className="mt-3 text-3xl font-bold tracking-tight text-text sm:text-4xl">{title}</h1>
      <p className="mt-2 text-sm text-muted">Last updated {updated}</p>
      <div className="mt-10 space-y-8 text-[15px] leading-relaxed text-muted [&_h2]:mb-2 [&_h2]:text-lg [&_h2]:font-semibold [&_h2]:text-text [&_li]:ml-5 [&_li]:list-disc [&_strong]:text-text [&_ul]:space-y-1.5">
        {children}
      </div>
      <Disclaimer className="mt-12 border-t border-border pt-6" />
    </article>
  );
}
