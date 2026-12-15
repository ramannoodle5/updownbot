import { takerFee } from '@dexup/core';
import { describe, expect, it } from 'vitest';
import { Bus, type LiveMessage } from '../src/bus.ts';
import type { CalloutRow } from '../src/db/repo.ts';
import type { MarketResult } from '../src/polymarket/gamma.ts';
import { toResultSummary } from '../src/bus.ts';
import { PRICES_RETRY_SEC, UNRESOLVED_WARN_SEC, holdPnl, startResolver } from '../src/resolver.ts';
import type { EventPrices } from '../src/polymarket/gamma.ts';
import { calloutRow } from './fixtures/calloutRow.ts';

function setup(rows: CalloutRow[], outcomes: Record<string, MarketResult | null>, nowSec: number, prices?: (slug: string) => EventPrices) {
  const bus = new Bus();
  const msgs: LiveMessage[] = [];
  bus.on('message', (m) => msgs.push(m));
  const resolved: [string, string, number | null][] = [];
  const settled: [string, MarketResult][] = [];
  const asked: string[] = [];
  const logs: string[] = [];
  const recorded: [string, number, number][] = [];
  let now = nowSec;
  const pending = new Map(rows.map((r) => [r.id, r]));
  const resolver = startResolver({
    pendingCallouts: async (n) => [...pending.values()].filter((r) => r.windowEnd <= n),
    marketOutcome: async (slug) => {
      asked.push(slug);
      return outcomes[slug] ?? null;
    },
    resolveCallout: async (id, outcome, pnl) => {
      resolved.push([id, outcome, pnl]);
      pending.delete(id);
      return true;
    },
    bus,
    ...(prices ? {
      eventPrices: async (slug: string) => prices(slug),
      recordSettlement: async (slug: string, ptb: number, fin: number) => void recorded.push([slug, ptb, fin]),
    } : {}),
    onSettled: (row, result) => void settled.push([row.id, result]),
    nowSec: () => now,
    everyMs: 0, // no timer: tests drive runOnce
    log: (m) => void logs.push(m),
  });
  return { resolver, msgs, resolved, settled, asked, logs, recorded, setNow: (s: number) => void (now = s) };
}

describe('resolver', () => {
  it('holdPnl: $100 at the entry, entry fee charged on both outcomes', () => {
    const shares = 100 / 0.52;
    const fee = takerFee(0.52) * shares;
    expect(holdPnl(0.52, true)).toBeCloseTo(shares - 100 - fee, 12);
    expect(holdPnl(0.52, false)).toBeCloseTo(-100 - fee, 12);
    // A 50/50 resolution pays $0.50 a share: shares × 0.5 − cost (cost includes the entry fee).
    expect(holdPnl(0.52, 'VOID')).toBeCloseTo(shares * 0.5 - (100 + fee), 12);
    expect(holdPnl(0.4, 'VOID')).toBeGreaterThan(0); // bought under 50¢: a void still gains
    expect(holdPnl(0.6, 'VOID')).toBeLessThan(0);
  });

  it("records Polymarket's price to beat and final price at settlement; retries on later runs until they are out", async () => {
    const a = calloutRow();
    const b = calloutRow({ id: 'b', slug: 'b' });
    let bOut = false;
    const s = setup([a, b], { [a.slug]: 'UP', b: 'DOWN' }, a.windowEnd + 130, (slug) =>
      slug === a.slug ? { priceToBeat: 45_440.5, finalPrice: 45_520.27 } : bOut ? { priceToBeat: 1, finalPrice: 2 } : { priceToBeat: 3, finalPrice: null });
    await s.resolver.runOnce();
    expect(s.recorded).toEqual([[a.slug, 45_440.5, 45_520.27]]);
    bOut = true;
    await s.resolver.runOnce();
    expect(s.recorded).toEqual([[a.slug, 45_440.5, 45_520.27], ['b', 1, 2]]);
    await s.resolver.runOnce();
    expect(s.recorded).toHaveLength(2); // done: not asked again
  });

  it('gives up on missing settlement prices after PRICES_RETRY_SEC (the result itself is already recorded)', async () => {
    const a = calloutRow();
    const s = setup([a], { [a.slug]: 'UP' }, a.windowEnd + 130, () => ({ priceToBeat: null, finalPrice: null }));
    await s.resolver.runOnce();
    expect(s.resolved).toHaveLength(1);
    s.setNow(a.windowEnd + 130 + PRICES_RETRY_SEC);
    await s.resolver.runOnce();
    expect(s.logs.some((l) => l.includes("settlement prices still missing"))).toBe(true);
    expect(s.recorded).toEqual([]);
  });

  it('UP outcome on UP call → WIN with pnl', async () => {
    const up = calloutRow();
    const down = calloutRow({ id: 'd', slug: 'd', direction: 'DOWN', entryFill: null, askAtPublish: 0.4 });
    const s = setup([up, down], { [up.slug]: 'UP', d: 'UP' }, up.windowEnd + 130);
    await s.resolver.runOnce();
    expect(s.resolved).toEqual([
      [up.id, 'WIN', holdPnl(0.52, true)],
      [down.id, 'LOSS', null], // no 10 s entry fill → outcome recorded, pnl left NULL (no ask fallback)
    ]);
    // Each result carries its summary, so a browser that never saw the call can still list it.
    expect(s.msgs).toEqual([
      { t: 'result', callId: up.id, outcome: 'WIN', summary: toResultSummary({ ...up, outcome: 'WIN', pnlUsd: holdPnl(0.52, true) }) },
      { t: 'result', callId: 'd', outcome: 'LOSS', summary: toResultSummary({ ...down, outcome: 'LOSS', pnlUsd: null }) },
    ]);
    expect(s.settled).toEqual([[up.id, 'UP'], ['d', 'UP']]);
  });

  it('void market → VOID, excluded', async () => {
    const row = calloutRow();
    const s = setup([row], { [row.slug]: 'VOID' }, row.windowEnd + 200);
    await s.resolver.runOnce();
    // Not LOSS (out of the win rate); P&L at the $0.50 payout: 100/0.52 shares × 0.5 − $100 − fee.
    const pnl = holdPnl(0.52, 'VOID');
    expect(pnl).toBeCloseTo((100 / 0.52) * 0.5 - 100 - takerFee(0.52) * (100 / 0.52), 12);
    expect(s.resolved).toEqual([[row.id, 'VOID', pnl]]);
    expect(s.msgs).toEqual([{ t: 'result', callId: row.id, outcome: 'VOID', summary: toResultSummary({ ...row, outcome: 'VOID', pnlUsd: pnl }) }]);
    expect(s.settled).toEqual([[row.id, 'VOID']]);

    const noFill = calloutRow({ id: 'nf', slug: 'nf', entryFill: null });
    const t = setup([noFill], { nf: 'VOID' }, noFill.windowEnd + 200);
    await t.resolver.runOnce();
    expect(t.resolved).toEqual([['nf', 'VOID', null]]);
  });

  it('unresolved stays pending and retries', async () => {
    const row = calloutRow();
    const outcomes: Record<string, MarketResult | null> = {};
    const s = setup([row], outcomes, row.windowEnd - 1);
    await s.resolver.runOnce();
    expect(s.asked).toEqual([]); // window not over yet

    s.setNow(row.windowEnd + 15);
    await s.resolver.runOnce(); // Gamma lags: not resolved yet
    s.setNow(row.windowEnd + 30);
    await s.resolver.runOnce();
    expect(s.asked).toEqual([row.slug, row.slug]);
    expect(s.resolved).toEqual([]);
    expect(s.msgs).toEqual([]);
    expect(s.logs.filter((l) => /unresolved/.test(l))).toEqual([]);

    expect(UNRESOLVED_WARN_SEC).toBe(1800);
    s.setNow(row.windowEnd + 1800);
    await s.resolver.runOnce();
    s.setNow(row.windowEnd + 1815);
    await s.resolver.runOnce();
    expect(s.logs.filter((l) => /unresolved/.test(l))).toHaveLength(1); // warned once, still retrying
    expect(s.asked).toHaveLength(4);

    outcomes[row.slug] = 'DOWN';
    await s.resolver.runOnce();
    expect(s.resolved).toEqual([[row.id, 'LOSS', holdPnl(0.52, false)]]);
  });

  it('a failing lookup or write is logged and retried, never thrown', async () => {
    const row = calloutRow();
    const s = setup([row], {}, row.windowEnd + 60);
    const r = startResolver({
      pendingCallouts: async () => [row],
      marketOutcome: async () => {
        throw new Error('gamma down');
      },
      resolveCallout: async () => true,
      bus: new Bus(),
      everyMs: 0,
      log: (m) => void s.logs.push(m),
    });
    await expect(r.runOnce()).resolves.toBeUndefined();
    expect(s.logs.some((l) => /gamma down/.test(l))).toBe(true);
  });
});
