import { describe, expect, it } from 'vitest';
import type { EventPrices } from '../src/polymarket/gamma.ts';
import { OfficialStrikes, STRIKE_MAX_AGE_SEC, STRIKE_RETRY_MS } from '../src/polymarket/officialStrike.ts';

const START = 1_797_301_800;

function setup(answers: (EventPrices | Error)[]) {
  let nowMs = (START + 10) * 1000;
  const asked: string[] = [];
  const s = new OfficialStrikes({
    nowMs: () => nowMs,
    prices: async (slug) => {
      asked.push(slug);
      const a = answers.length > 1 ? answers.shift()! : answers[0]!;
      if (a instanceof Error) throw a;
      return a;
    },
  });
  return { s, asked, advance: (ms: number) => void (nowMs += ms), at: (sec: number) => void (nowMs = sec * 1000) };
}

const none: EventPrices = { priceToBeat: null, finalPrice: null };

describe('OfficialStrikes', () => {
  it('null until Polymarket publishes it, then the official value; asks the 5m event of that start', async () => {
    const t = setup([none, { priceToBeat: 45_617.88, finalPrice: null }]);
    expect(t.s.valueAt(START)).toBeNull();
    await t.s.settle();
    expect(t.asked).toEqual([`btc-updown-5m-${START}`]);
    t.advance(STRIKE_RETRY_MS);
    expect(t.s.valueAt(START)).toBeNull();
    await t.s.settle();
    expect(t.s.valueAt(START)).toBe(45_617.88);
    expect(t.asked).toHaveLength(2); // cached: no more lookups
  });

  it('asks at most every STRIKE_RETRY_MS, and never twice at once', async () => {
    const t = setup([none]);
    t.s.valueAt(START);
    t.s.valueAt(START); // still in flight
    await t.s.settle();
    t.advance(STRIKE_RETRY_MS - 1);
    t.s.valueAt(START);
    await t.s.settle();
    expect(t.asked).toHaveLength(1);
    t.advance(1);
    t.s.valueAt(START);
    await t.s.settle();
    expect(t.asked).toHaveLength(2);
  });

  it('a failed lookup is retried later; windows not started yet or long gone are never asked', async () => {
    const t = setup([new Error('down'), { priceToBeat: 1, finalPrice: null }]);
    expect(t.s.valueAt(START)).toBeNull();
    await t.s.settle();
    t.advance(STRIKE_RETRY_MS);
    t.s.valueAt(START);
    await t.s.settle();
    expect(t.s.valueAt(START)).toBe(1);
    t.at(START);
    t.s.valueAt(START + 300);
    t.at(START + STRIKE_MAX_AGE_SEC + 300);
    t.s.valueAt(START - 300);
    await t.s.settle();
    expect(t.asked).toHaveLength(2);
  });
});
