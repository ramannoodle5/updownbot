import type { MarketKind } from '@dexup/core';
import { EMPTY_RECORD } from '../../lib/copy';
import type { ResultSummary } from '../../../../engine/src/bus.ts';

const ICON = { WIN: '✅', LOSS: '❌', VOID: '➖' } as const;

/** The last 10 settled calls for this market, newest first. */
export function RecentResults({ results, kind }: { results: ResultSummary[]; kind: MarketKind }) {
  const last = results.filter((r) => r.kind === kind).slice(0, 10);
  return (
    <div>
      <p className="text-xs font-medium uppercase tracking-wider text-muted">Recent</p>
      {last.length === 0 ? (
        <p className="mt-2 text-sm text-muted">{EMPTY_RECORD}</p>
      ) : (
        <ul aria-label="Recent results" className="mt-2 flex flex-wrap gap-1 text-base leading-none">
          {last.map((r) => (
            <li key={r.id} title={`${r.grade} ${r.direction} · ${r.outcome === 'VOID' ? 'void' : r.outcome.toLowerCase()}`}>
              {ICON[r.outcome]}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
