import type { WebDb } from '../../src/lib/db/client';
import { callouts } from '../../src/lib/db/schema';

export type CallRow = typeof callouts.$inferSelect;

let seq = 0;

/** A full callout row (settled public WIN, 1 h old by default). */
export function callRow(over: Partial<CallRow> = {}): CallRow {
  seq += 1;
  const publishedAt = over.publishedAt ?? new Date(Date.now() - 3600_000);
  const start = Math.floor(publishedAt.getTime() / 1000) - 20;
  return {
    id: `c${seq}`,
    kind: '5m',
    slug: `btc-updown-5m-${start}`,
    windowStart: start,
    windowEnd: start + 300,
    publishedAt,
    direction: 'UP',
    grade: 'A+',
    p: 0.72,
    agree: 0.81,
    reasons: ['heavy buying +2.4σ', 'above VWAP', 'RSI reclaimed 50'],
    askAtPublish: 0.54,
    maxPrice: 0.64,
    edge: 0.14,
    priceToBeat: 101234.5,
    modelVersion: 'v1',
    votes: { cvd30: 1 },
    entryFill: 0.55,
    entryFillAt: new Date(publishedAt.getTime() + 10_000),
    outcome: 'WIN',
    resolvedAt: new Date(publishedAt.getTime() + 600_000),
    pnlUsd: 81.82,
    public: true,
    burstZ: null,
    ...over,
  };
}

export async function insertCalls(db: WebDb, rows: CallRow[]): Promise<void> {
  if (rows.length) await db.insert(callouts).values(rows);
}
