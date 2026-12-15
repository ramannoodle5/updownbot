import type { CalloutRow } from '../../src/db/repo.ts';

/** A callouts row as Drizzle returns it (Date fields are Date objects). */
export function calloutRow(over: Partial<CalloutRow> = {}): CalloutRow {
  const start = 1_800_000_000;
  return {
    id: `btc-updown-5m-${start}`,
    kind: '5m',
    slug: `btc-updown-5m-${start}`,
    windowStart: start,
    windowEnd: start + 300,
    publishedAt: new Date((start + 20) * 1000),
    direction: 'UP',
    grade: 'A',
    p: 0.68,
    agree: 21,
    reasons: ['Buyers in control'],
    askAtPublish: 0.5,
    maxPrice: 0.62,
    edge: 0.17,
    priceToBeat: 100_000,
    modelVersion: 'v0-5m',
    votes: { rsi: 0.4 },
    entryFill: 0.52,
    entryFillAt: new Date((start + 30) * 1000),
    outcome: null,
    resolvedAt: null,
    pnlUsd: null,
    public: true,
    burstZ: null,
    ...over,
  };
}
