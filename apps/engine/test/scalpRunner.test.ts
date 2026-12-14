import { type PublishedCall, config, scalpPnl, openScalp } from '@dexup/core';
import { describe, expect, it } from 'vitest';
import { Bus } from '../src/bus.ts';
import type { ScalpRow } from '../src/scalpRunner.ts';
import { ScalpRunner } from '../src/scalpRunner.ts';

const START = 1_800_000_000;

const call = (kind: '5m' | '15m'): PublishedCall => {
  const len = kind === '5m' ? 300 : 900;
  return {
    id: `btc-updown-${kind}-${START}`,
    window: { kind, start: START, end: START + len, slug: `btc-updown-${kind}-${START}` },
    publishedSec: START + 20, direction: 'UP', grade: 'A', p: 0.68, agree: 21, reasons: [],
    askAtPublish: 0.5, maxPrice: 0.62, edge: 0.17, priceToBeat: 100_000, modelVersion: 'v0', votes: {},
  };
};

function setup() {
  let bid: number | null = 0.5;
  const rows: ScalpRow[] = [];
  const bidsFor: string[] = [];
  const bus = new Bus();
  let busMsgs = 0;
  bus.on('message', () => busMsgs++);
  const scalps = new ScalpRunner({
    books: {
      bestBid: (token) => {
        bidsFor.push(token);
        return bid;
      },
    },
    insertScalp: async (row) => void rows.push(row),
    log: () => {},
  });
  return { scalps, rows, bidsFor, setBid: (b: number | null) => void (bid = b), busMsgs: () => busMsgs };
}

describe('scalpRunner', () => {
  it('writes one row per matching rule; none for other kind', async () => {
    const s = setup();
    const c = call('5m');
    const rules5 = config.scalpRules.filter((r) => r.kind === '5m');
    expect(rules5.length).toBe(2);
    s.scalps.start(c, 0.52, 'up-token');
    const entrySec = c.publishedSec + config.entryDelaySec;

    s.scalps.tick(entrySec + 1);
    expect(s.rows).toEqual([]);
    expect(new Set(s.bidsFor)).toEqual(new Set(['up-token']));

    // +15¢ hits 5m-a's take-profit; 5m-b (TP +25¢) stays open.
    s.setBid(0.67);
    s.scalps.tick(entrySec + 2);
    await s.scalps.flush();
    expect(s.rows.map((r) => [r.ruleId, r.reason, r.exit])).toEqual([['5m-a', 'tp', 0.67]]);
    const a = { ...openScalp(rules5[0]!, c.id, 0.52, entrySec), exit: 0.67, exitSec: entrySec + 2, reason: 'tp' as const };
    expect(s.rows[0]).toEqual({ calloutId: c.id, ruleId: '5m-a', entry: 0.52, exit: 0.67, reason: 'tp', pnlUsd: scalpPnl(a) });

    // Window ends with 5m-b still open: it waits for the settled outcome.
    s.setBid(0.7);
    s.scalps.tick(c.window.end);
    s.scalps.tick(c.window.end + 60);
    await s.scalps.flush();
    expect(s.rows).toHaveLength(1);
    s.scalps.settle(c.id, true);
    await s.scalps.flush();
    expect(s.rows.map((r) => [r.ruleId, r.reason, r.exit])).toEqual([['5m-a', 'tp', 0.67], ['5m-b', 'settle', 1]]);

    // Nothing else is ever written for this call, and no 15m rule ran.
    s.scalps.settle(c.id, false);
    s.scalps.tick(c.window.end + 120);
    await s.scalps.flush();
    expect(s.rows).toHaveLength(2);
    expect(s.rows.every((r) => r.ruleId.startsWith('5m-'))).toBe(true);
    expect(s.scalps.openCount()).toBe(0);
    expect(s.busMsgs()).toBe(0);
  });

  it('15m call runs only the 15m rules; a void market settles at 50¢', async () => {
    const s = setup();
    const c = call('15m');
    s.scalps.start(c, 0.5, 'up-token');
    expect(s.scalps.openCount()).toBe(config.scalpRules.filter((r) => r.kind === '15m').length);
    s.scalps.settle(c.id, null);
    await s.scalps.flush();
    expect(s.rows.map((r) => [r.ruleId, r.reason, r.exit])).toEqual([['15m-a', 'settle', 0.5], ['15m-b', 'settle', 0.5]]);
  });
});
