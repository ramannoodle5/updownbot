import { describe, expect, it } from 'vitest';
import type { Evaluation } from '../src/evaluate';
import { worthIt } from '../src/market';
import { initWindow, stepWindow } from '../src/state';
import type { EngineEvent, TickInput, WindowState } from '../src/state';
import { windowFor } from '../src/window';

const w5 = windowFor('5m', 1_800_000_000);
const w15 = windowFor('15m', 1_800_000_000);

function ev(over: Partial<Evaluation> = {}): Evaluation {
  return {
    pUp: 0.72, direction: 'UP', p: 0.72, agree: 0.8, total: 31, grade: 'A',
    reasons: ['r1'], votes: { rsi: 1 }, ...over,
  };
}
function tick(nowSec: number, over: Partial<TickInput> = {}): TickInput {
  return {
    nowSec, feedsHealthy: true, priceToBeat: 100, eval: ev(),
    askUp: 0.5, askDown: 0.5, bidCalled: null, ...over,
  };
}
const MV = 'v0';
/** The model graded A+/A/B (the backtest's rule); the live per-market rules are tested below. */
function run(s: WindowState, inp: TickInput) {
  return stepWindow(s, inp, MV, 'grades');
}
function callOf(r: { events: EngineEvent[] }) {
  const e = r.events.find((x) => x.type === 'CALLOUT');
  if (!e || e.type !== 'CALLOUT') throw new Error('no CALLOUT');
  return e.call;
}
const types = (r: { events: { type: string }[] }) => r.events.map((e) => e.type);

describe('stepWindow', () => {
  it('waits 5s after open', () => {
    const r = run(initWindow(w5), tick(w5.start + 4));
    expect(r.events).toEqual([]);
    expect(r.state.phase).toBe('WAITING');
  });

  it('does not scan without priceToBeat, but NO_CALL still fires at cutoff', () => {
    let s = initWindow(w5);
    let r = run(s, tick(w5.start + 10, { priceToBeat: null }));
    expect(r.events).toEqual([]);
    expect(r.state.phase).toBe('WAITING');
    r = run(r.state, tick(w5.end - 59, { priceToBeat: null }));
    expect(types(r)).toEqual(['NO_CALL']);
  });

  it('publishes first qualifying tick and only once', () => {
    const r1 = run(initWindow(w5), tick(w5.start + 6));
    expect(types(r1)).toEqual(['CALLOUT']);
    const call = callOf(r1);
    expect(call.id).toBe(w5.slug);
    expect(call.askAtPublish).toBe(0.5);
    expect(call.priceToBeat).toBe(100);
    expect(call.modelVersion).toBe(MV);
    expect(call.edge).toBeGreaterThan(0.04);
    expect(r1.state.phase).toBe('CALLED');
    const r2 = run(r1.state, tick(w5.start + 7));
    expect(r2.events).toEqual([]);
  });

  it('uses askDown for a DOWN call', () => {
    const r = run(
      initWindow(w5),
      tick(w5.start + 6, { eval: ev({ pUp: 0.28, direction: 'DOWN', p: 0.72 }), askUp: 0.9, askDown: 0.45 }),
    );
    const call = callOf(r);
    expect(call.direction).toBe('DOWN');
    expect(call.askAtPublish).toBe(0.45);
  });

  it('no ask means no call', () => {
    const r = run(initWindow(w5), tick(w5.start + 6, { askUp: null }));
    expect(r.events).toEqual([]);
    expect(r.state.phase).toBe('SCANNING');
  });

  it('stale feeds block call', () => {
    const r = run(initWindow(w5), tick(w5.start + 6, { feedsHealthy: false }));
    expect(r.events).toEqual([]);
    expect(r.state.phase).toBe('SCANNING');
  });

  it('exactly at the cutoff is still callable', () => {
    const r = run(initWindow(w5), tick(w5.end - 60));
    expect(types(r)).toEqual(['CALLOUT']);
  });

  it('respects cutoff: good eval and ask at end-59 gives no CALLOUT and no HIDDEN, NO_CALL once', () => {
    const s = run(initWindow(w5), tick(w5.start + 10, { askUp: null })).state;
    const a = run(s, tick(w5.end - 59));
    expect(types(a)).toEqual(['NO_CALL']);
    const b = run(a.state, tick(w5.end - 58));
    expect(b.events).toEqual([]);
  });

  it('15m: end-180 is callable, end-179 is not', () => {
    expect(types(run(initWindow(w15), tick(w15.end - 180)))).toEqual(['CALLOUT']);
    const r = run(initWindow(w15), tick(w15.end - 179));
    expect(types(r)).toEqual(['NO_CALL']);
  });

  it('HIDDEN is suppressed before start+5 and after the cutoff', () => {
    const bad = { eval: ev({ grade: 'C', p: 0.55 }) };
    expect(run(initWindow(w5), tick(w5.start + 4, bad)).events).toEqual([]);
    expect(types(run(initWindow(w5), tick(w5.end - 59, bad)))).toEqual(['NO_CALL']);
    const thin = { askUp: 0.7 };
    expect(run(initWindow(w5), tick(w5.start + 4, thin)).events).toEqual([]);
    expect(types(run(initWindow(w5), tick(w5.end - 59, thin)))).toEqual(['NO_CALL']);
  });

  it('start+5 is the earliest call', () => {
    expect(types(run(initWindow(w5), tick(w5.start + 5)))).toEqual(['CALLOUT']);
  });

  it('uses the price-to-beat captured on entering SCANNING, even if later input is null', () => {
    const a = run(initWindow(w5), tick(w5.start + 6, { askUp: null, priceToBeat: 100 }));
    expect(a.state.phase).toBe('SCANNING');
    const b = run(a.state, tick(w5.start + 7, { priceToBeat: null }));
    expect(callOf(b).priceToBeat).toBe(100);
  });

  it('full PublishedCall is built from eval, worthIt and input', () => {
    const e = ev({ reasons: ['a', 'b'], votes: { rsi: 1, macd: -1 }, agree: 0.81 });
    const r = run(initWindow(w5), tick(w5.start + 8, { eval: e, askUp: 0.5, priceToBeat: 123.4 }));
    // maxPrice uses the window's own market minEdge (config.minEdgeByKind).
    const wi = worthIt(0.72, 0.5, undefined, w5.kind);
    expect(callOf(r)).toEqual({
      id: w5.slug, window: w5, publishedSec: w5.start + 8, direction: 'UP', grade: 'A',
      p: 0.72, agree: 0.81, reasons: ['a', 'b'], askAtPublish: 0.5,
      maxPrice: wi.maxPrice, edge: wi.edge, priceToBeat: 123.4, modelVersion: MV,
      votes: { rsi: 1, macd: -1 },
      burstZ: null, // a model call has no burst size
    });
  });

  it.each([
    ['A+', 0.75],
    ['A', 0.66],
    ['B', 0.6],
  ] as const)('publishes grade %s', (grade, p) => {
    const r = run(initWindow(w5), tick(w5.start + 6, { eval: ev({ grade, p, pUp: p }) }));
    expect(callOf(r).grade).toBe(grade);
  });

  it('grade B with a failing ask gives HIDDEN(edge)', () => {
    const r = run(initWindow(w5), tick(w5.start + 6, { eval: ev({ grade: 'B', p: 0.6, pUp: 0.6 }), askUp: 0.58 }));
    expect(r.events[0]).toMatchObject({ type: 'HIDDEN', reason: 'edge' });
  });

  it('an ask above config.maxAsk (0.85) gives HIDDEN(maxAsk), not HIDDEN(edge), even with a huge edge', () => {
    const sure = ev({ grade: 'A+', p: 0.98, pUp: 0.98 });
    const r = run(initWindow(w5), tick(w5.start + 6, { eval: sure, askUp: 0.86 }));
    expect(types(r)).toEqual(['HIDDEN']);
    expect(r.events[0]).toMatchObject({ type: 'HIDDEN', reason: 'maxAsk' });
    expect(r.state.phase).toBe('SCANNING');
    // at exactly maxAsk the same eval publishes
    expect(types(run(initWindow(w5), tick(w5.start + 6, { eval: sure, askUp: 0.85 })))).toEqual(['CALLOUT']);
  });

  it('thin edge gives HIDDEN(edge) rate-limited to one per 30s', () => {
    let r = run(initWindow(w5), tick(w5.start + 10, { askUp: 0.7 }));
    expect(r.events).toHaveLength(1);
    expect(r.events[0]).toMatchObject({ type: 'HIDDEN', reason: 'edge' });
    r = run(r.state, tick(w5.start + 20, { askUp: 0.7 }));
    expect(r.events).toEqual([]);
    r = run(r.state, tick(w5.start + 39, { askUp: 0.7 }));
    expect(r.events).toEqual([]);
    r = run(r.state, tick(w5.start + 40, { askUp: 0.7 }));
    expect(types(r)).toEqual(['HIDDEN']);
  });

  it('grade C/D gives HIDDEN(grade); null ask with good grade gives none', () => {
    const r = run(initWindow(w5), tick(w5.start + 10, { eval: ev({ grade: 'C', p: 0.55 }) }));
    expect(r.events[0]).toMatchObject({ type: 'HIDDEN', reason: 'grade' });
    const r2 = run(initWindow(w5), tick(w5.start + 10, { askUp: null }));
    expect(r2.events).toEqual([]);
  });

  it('no HIDDEN when feeds are stale or eval is null', () => {
    const a = run(initWindow(w5), tick(w5.start + 10, { feedsHealthy: false, eval: ev({ grade: 'D' }) }));
    expect(a.events).toEqual([]);
    const b = run(initWindow(w5), tick(w5.start + 10, { eval: null }));
    expect(b.events).toEqual([]);
  });

  it('no "momentum turned" warning: a call stands even when the model flips against it', () => {
    const r1 = run(initWindow(w5), tick(w5.start + 6));
    expect(types(r1)).toEqual(['CALLOUT']);
    const r2 = run(r1.state, tick(w5.start + 7, { eval: ev({ pUp: 0.1 }) }));
    expect(r2.events).toEqual([]);
    const r3 = run(r2.state, tick(w5.start + 8, { eval: null }));
    expect(r3.events).toEqual([]);
  });

  it('lock-in once at bid 0.91', () => {
    const r1 = run(initWindow(w5), tick(w5.start + 6, { bidCalled: 0.95 }));
    expect(types(r1)).toEqual(['CALLOUT']); // not on publish tick
    const r2 = run(r1.state, tick(w5.start + 7, { bidCalled: 0.89 }));
    expect(r2.events).toEqual([]);
    const r3 = run(r2.state, tick(w5.start + 8, { bidCalled: 0.91 }));
    expect(r3.events).toEqual([{ type: 'LOCK_IN', callId: w5.slug, bid: 0.91 }]);
    const r4 = run(r3.state, tick(w5.start + 9, { bidCalled: 0.95 }));
    expect(r4.events).toEqual([]);
  });

  it('lock-in boundary: bid exactly 0.90 fires', () => {
    const c = run(initWindow(w5), tick(w5.start + 6)).state;
    expect(types(run(c, tick(w5.start + 7, { bidCalled: 0.9 })))).toEqual(['LOCK_IN']);
  });

  it('lock-in fires whatever the model now says', () => {
    const c = run(initWindow(w5), tick(w5.start + 6)).state;
    const r = run(c, tick(w5.start + 7, { eval: ev({ pUp: 0.3 }), bidCalled: 0.95 }));
    expect(types(r)).toEqual(['LOCK_IN']);
  });

  it('tick at end after a call emits only CLOSED even with low p and high bid', () => {
    const c = run(initWindow(w5), tick(w5.start + 6)).state;
    const r = run(c, tick(w5.end, { eval: ev({ pUp: 0.3 }), bidCalled: 0.95 }));
    expect(types(r)).toEqual(['CLOSED']);
  });

  it('never flips', () => {
    const r1 = run(initWindow(w5), tick(w5.start + 6));
    const strongDown = ev({ pUp: 0.2, direction: 'DOWN', p: 0.8, grade: 'A+' });
    const r2 = run(r1.state, tick(w5.start + 7, { eval: strongDown, askDown: 0.4 }));
    expect(r2.events.some((e) => e.type === 'CALLOUT')).toBe(false);
    expect(r2.state.call?.direction).toBe('UP');
  });

  it('CLOSED at end, once; NO_CALL first if no call; then nothing', () => {
    const r1 = run(initWindow(w5), tick(w5.start + 10, { askUp: null }));
    const r2 = run(r1.state, tick(w5.end));
    expect(types(r2)).toEqual(['NO_CALL', 'CLOSED']);
    expect(r2.state.phase).toBe('CLOSED');
    expect(run(r2.state, tick(w5.end + 1)).events).toEqual([]);
  });

  it('CLOSED does not repeat NO_CALL if already emitted, and none after a call', () => {
    const a = run(initWindow(w5), tick(w5.start + 10, { askUp: null }));
    const b = run(a.state, tick(w5.end - 59, { askUp: null }));
    expect(types(run(b.state, tick(w5.end)))).toEqual(['CLOSED']);
    const c = run(initWindow(w5), tick(w5.start + 6));
    expect(types(run(c.state, tick(w5.end)))).toEqual(['CLOSED']);
  });

  it('CLOSED from WAITING with a missed window', () => {
    expect(types(run(initWindow(w5), tick(w5.end + 5, { priceToBeat: null })))).toEqual(['NO_CALL', 'CLOSED']);
  });

  it('does not mutate input state', () => {
    const s = initWindow(w5);
    const snap = JSON.stringify(s);
    run(s, tick(w5.start + 6));
    expect(JSON.stringify(s)).toBe(snap);
    const called = run(s, tick(w5.start + 6)).state;
    const snap2 = JSON.stringify(called);
    run(called, tick(w5.start + 7, { eval: ev({ pUp: 0.4 }), bidCalled: 0.95 }));
    expect(JSON.stringify(called)).toBe(snap2);
  });
});

describe('stepWindow: live call rules (only A+ is published)', () => {
  const burst5 = {
    type: 'burst', atSec: 30, lateSec: 10, minZ: 2, sigmaMinutes: 30, winRate: 0.83, version: 'burst-z2', exitZ: 2, exitMarksSec: [60, 120, 180, 240],
  } as const;
  const model15 = { type: 'model', minP: 0.78, minAgree: 0.65, latestSec: 60 } as const;
  const up = { direction: 'UP' as const, z: 2.4 };

  it('5m: no call before the burst second, even on a strong model read', () => {
    const r = stepWindow(initWindow(w5), tick(w5.start + 10, { eval: ev({ grade: 'A+', p: 0.9 }), burst: up }), MV, burst5);
    expect(types(r)).not.toContain('CALLOUT');
  });

  it('5m: a burst at 0:30 publishes an A+ call its way, with its size and the tested win rate for that size', () => {
    const r = stepWindow(initWindow(w5), tick(w5.start + 30, { eval: ev({ direction: 'DOWN', grade: 'C' }), burst: up }), MV, burst5);
    const c = callOf(r);
    expect(c.grade).toBe('A+');
    expect(c.direction).toBe('UP');
    expect(c.p).toBe(0.868); // bursts of 2.25x or more (BURST_LEVELS)
    expect(c.burstZ).toBe(2.4);
    expect(c.modelVersion).toBe('burst-z2');
    expect(c.reasons[0]).toMatch(/2\.4× a normal minute up/);
  });

  it('5m: a DOWN burst uses the down ask', () => {
    const r = stepWindow(initWindow(w5), tick(w5.start + 31, { askUp: 0.99, askDown: 0.6, burst: { direction: 'DOWN', z: -3 } }), MV, burst5);
    expect(callOf(r).askAtPublish).toBe(0.6);
  });

  it('5m: no burst, or after the late window, means no call', () => {
    expect(types(stepWindow(initWindow(w5), tick(w5.start + 30, { burst: null }), MV, burst5))).not.toContain('CALLOUT');
    expect(types(stepWindow(initWindow(w5), tick(w5.start + 41, { burst: up }), MV, burst5))).not.toContain('CALLOUT');
  });

  it('5m without the price check: any ask up to the 85c cap publishes, with the cap as the buy-up-to price', () => {
    const noCheck = { ...burst5, edgeCheck: false } as const;
    const r = stepWindow(initWindow(w5), tick(w5.start + 30, { askUp: 0.84, burst: up }), MV, noCheck);
    expect(callOf(r).askAtPublish).toBe(0.84);
    expect(callOf(r).maxPrice).toBe(0.85);
    expect(types(stepWindow(initWindow(w5), tick(w5.start + 30, { askUp: 0.86, burst: up }), MV, noCheck))).not.toContain('CALLOUT');
  });

  it('5m: an ask too high for the win rate gives no call', () => {
    const r = stepWindow(initWindow(w5), tick(w5.start + 30, { askUp: 0.84, burst: up }), MV, burst5);
    expect(types(r)).not.toContain('CALLOUT');
  });

  it('15m: only a very sure, early model read is called, as A+', () => {
    const weak = stepWindow(initWindow(w15), tick(w15.start + 20, { eval: ev({ p: 0.77, grade: 'A+', agree: 30 }) }), MV, model15);
    expect(types(weak)).not.toContain('CALLOUT');
    const lowAgree = stepWindow(initWindow(w15), tick(w15.start + 20, { eval: ev({ p: 0.8, agree: 19, total: 31 }) }), MV, model15);
    expect(types(lowAgree)).not.toContain('CALLOUT');
    const late = stepWindow(initWindow(w15), tick(w15.start + 61, { eval: ev({ p: 0.8, agree: 25, total: 31 }) }), MV, model15);
    expect(types(late)).not.toContain('CALLOUT');
    const ok = stepWindow(initWindow(w15), tick(w15.start + 60, { eval: ev({ p: 0.8, agree: 25, total: 31, grade: 'A' }) }), MV, model15);
    expect(callOf(ok).grade).toBe('A+');
    expect(callOf(ok).modelVersion).toBe(MV);
  });

  it('SELL: the exit signal sends one EXIT with the bid, then nothing more (no lock-in after it)', () => {
    const called = stepWindow(initWindow(w5), tick(w5.start + 30, { burst: up }), MV, burst5).state;
    const quiet = stepWindow(called, tick(w5.start + 60, { bidCalled: 0.6 }), MV, burst5);
    expect(types(quiet)).toEqual([]);
    const sell = stepWindow(quiet.state, tick(w5.start + 120, { bidCalled: 0.41, exitSignal: true }), MV, burst5);
    expect(sell.events).toEqual([{ type: 'EXIT', callId: called.call!.id, bid: 0.41 }]);
    expect(sell.state.exited).toBe(true);
    const after = stepWindow(sell.state, tick(w5.start + 121, { bidCalled: 0.95, exitSignal: true }), MV, burst5);
    expect(after.events).toEqual([]);
  });

  it('defaults to config.callRules', () => {
    const r = stepWindow(initWindow(w5), tick(w5.start + 6, { eval: ev({ grade: 'A+', p: 0.95 }) }), MV);
    expect(types(r)).not.toContain('CALLOUT');
  });
});
