import type { ReactNode } from 'react';

export function PageHeader({ eyebrow, title, children }: { eyebrow?: string; title: ReactNode; children?: ReactNode }) {
  return (
    <div className="max-w-3xl">
      {eyebrow ? <p className="text-xs font-semibold uppercase tracking-[0.18em] text-accent-bright">{eyebrow}</p> : null}
      <h1 className="mt-3 text-3xl font-bold tracking-tight text-text sm:text-5xl">{title}</h1>
      {children ? <div className="mt-4 text-base leading-relaxed text-muted sm:text-lg">{children}</div> : null}
    </div>
  );
}
