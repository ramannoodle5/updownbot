import type { Direction, MarketKind } from '@dexup/core';
import { cn } from '../../lib/cn';
import { Icon } from '../ui/Icon';

const KINDS: { kind: MarketKind; label: string }[] = [
  { kind: '5m', label: 'BTC 5m' },
  { kind: '15m', label: 'BTC 15m' },
];

/**
 * [BTC 5m] [BTC 15m]. The selected market is the one highlighted in purple. A market with a call for
 * its current window carries that call's arrow, so the other tab never reads as still deciding.
 */
export function MarketTabs({ kind, onChange, calls = {} }: {
  kind: MarketKind;
  onChange: (k: MarketKind) => void;
  calls?: Partial<Record<MarketKind, Direction>>;
}) {
  return (
    <div role="tablist" aria-label="Market" className="inline-flex rounded-xl border border-border bg-bg p-1">
      {KINDS.map((k) => {
        const on = k.kind === kind;
        const call = calls[k.kind];
        return (
          <button
            key={k.kind}
            type="button"
            role="tab"
            aria-selected={on}
            data-call={call}
            title={call ? `${k.label}: call ${call} for this window` : undefined}
            onClick={() => onChange(k.kind)}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm font-semibold transition-colors',
              on ? 'bg-surface-2 text-text ring-1 ring-accent' : 'text-muted hover:text-text',
            )}
          >
            {k.label}
            {call ? (
              <Icon name={call === 'UP' ? 'arrowUp' : 'arrowDown'} weight={3} className={call === 'UP' ? 'text-accent-bright' : 'text-down'} />
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
