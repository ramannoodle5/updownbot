import type { MarketKind } from '@dexup/core';
import { cn } from '../../lib/cn';

const KINDS: { kind: MarketKind; label: string }[] = [
  { kind: '5m', label: 'BTC 5m' },
  { kind: '15m', label: 'BTC 15m' },
];

/** [BTC 5m] [BTC 15m]. The selected market is the one highlighted in purple. */
export function MarketTabs({ kind, onChange }: { kind: MarketKind; onChange: (k: MarketKind) => void }) {
  return (
    <div role="tablist" aria-label="Market" className="inline-flex rounded-xl border border-border bg-bg p-1">
      {KINDS.map((k) => {
        const on = k.kind === kind;
        return (
          <button
            key={k.kind}
            type="button"
            role="tab"
            aria-selected={on}
            onClick={() => onChange(k.kind)}
            className={cn(
              'rounded-lg px-3.5 py-1.5 text-sm font-semibold transition-colors',
              on ? 'bg-surface-2 text-text ring-1 ring-accent' : 'text-muted hover:text-text',
            )}
          >
            {k.label}
          </button>
        );
      })}
    </div>
  );
}
