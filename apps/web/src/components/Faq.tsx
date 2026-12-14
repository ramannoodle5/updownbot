import type { ReactNode } from 'react';

export function Faq({ items }: { items: { q: string; a: ReactNode }[] }) {
  return (
    <div className="divide-y divide-border rounded-2xl border border-border bg-surface/60">
      {items.map((it) => (
        <details key={it.q} className="group px-5 py-4 sm:px-6 sm:py-5">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-4 text-base font-semibold text-text [&::-webkit-details-marker]:hidden">
            {it.q}
            <span className="text-accent-bright transition-transform group-open:rotate-45" aria-hidden="true">+</span>
          </summary>
          <div className="mt-3 max-w-3xl text-sm leading-relaxed text-muted sm:text-base">{it.a}</div>
        </details>
      ))}
    </div>
  );
}
