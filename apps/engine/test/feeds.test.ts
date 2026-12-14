import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseBinanceAggTrade, parseBinanceDepth, unwrapCombined } from '../src/feeds/binance.ts';
import { parseBybitTrade } from '../src/feeds/bybit.ts';
import { parseCoinbaseMatch } from '../src/feeds/coinbase.ts';
import { DerivState, parseForceOrder, parseFunding, parseOpenInterest } from '../src/feeds/deriv.ts';

const fx = (name: string): any =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));

describe('binance aggTrade', () => {
  it('futures m:true (buyer is maker) is a taker sell (recorded)', () => {
    const t = parseBinanceAggTrade(fx('binance-fut-aggtrade').data, 'binance-fut');
    expect(t).toEqual({
      venue: 'binance-fut', id: '3624849343', tsMs: 1797227607061, price: 47307.1, size: 0.483, side: 'sell',
    });
  });

  it('spot m:false is a taker buy', () => {
    const t = parseBinanceAggTrade(fx('binance-spot-aggtrade'), 'binance-spot');
    expect(t).toEqual({
      venue: 'binance-spot', id: '3456789012', tsMs: 1797227000208, price: 47318.01, size: 0.04211, side: 'buy',
    });
  });

  it('returns null on shape mismatch', () => {
    expect(parseBinanceAggTrade({ e: 'aggTrade', p: 'abc' }, 'binance-fut')).toBeNull();
    expect(parseBinanceAggTrade({ ...fx('binance-spot-aggtrade'), e: 'trade' }, 'binance-spot')).toBeNull();
    expect(parseBinanceAggTrade(null, 'binance-fut')).toBeNull();
  });
});

describe('binance depth20', () => {
  it('parses 20 levels per side as numbers (recorded)', () => {
    const b = parseBinanceDepth(fx('binance-fut-depth20').data);
    expect(b).not.toBeNull();
    expect(b!.bids).toHaveLength(20);
    expect(b!.asks).toHaveLength(20);
    expect(b!.bids[0]).toEqual([47307.1, 9.862]);
    expect(b!.asks[0]).toEqual([47307.2, 6.214]);
    expect(b!.tsMs).toBe(1797227606578);
  });

  it('unwrapCombined splits {stream, data} frames', () => {
    const c = unwrapCombined(fx('binance-fut-depth20'));
    expect(c?.stream).toBe('btcusdt@depth20@100ms');
    expect(unwrapCombined({ e: 'aggTrade' })).toBeNull();
  });

  it('returns null on shape mismatch', () => {
    expect(parseBinanceDepth({ e: 'depthUpdate', b: [['x', '1']], a: [] })).toBeNull();
    expect(parseBinanceDepth('nope')).toBeNull();
  });
});

describe('coinbase market_trades', () => {
  it('inverts the maker side: maker BUY is a taker sell (recorded update)', () => {
    expect(parseCoinbaseMatch(fx('coinbase-market-trades'))).toEqual([
      { venue: 'coinbase', id: '1185181918', tsMs: Date.parse('2026-12-14T05:48:51.086Z'), price: 47335.06, size: 0.00000008, side: 'sell' },
    ]);
  });

  it('maker SELL is a taker buy (recorded snapshot)', () => {
    const trades = parseCoinbaseMatch(fx('coinbase-market-trades-snapshot'));
    expect(trades).toHaveLength(3);
    expect(trades[0]).toEqual({
      venue: 'coinbase', id: '1185181917', tsMs: Date.parse('2026-12-14T05:48:50.767Z'), price: 47335.07, size: 0.00200389, side: 'buy',
    });
    expect(trades.map((t) => t.side)).toEqual(['buy', 'sell', 'sell']);
  });

  it('returns [] for other channels and bad shapes', () => {
    expect(parseCoinbaseMatch({ channel: 'heartbeats', events: [] })).toEqual([]);
    expect(parseCoinbaseMatch({ channel: 'market_trades', events: [{ type: 'update', trades: [{ price: 'x' }] }] })).toEqual([]);
    expect(parseCoinbaseMatch(undefined)).toEqual([]);
  });
});

describe('bybit publicTrade', () => {
  it('S is the taker side: Buy (recorded)', () => {
    expect(parseBybitTrade(fx('bybit-public-trade'))).toEqual([
      { venue: 'bybit', id: 'f59663a1-7351-5f15-821c-06fd575bb605', tsMs: 1797227719390, price: 47313.7, size: 0.032, side: 'buy' },
    ]);
  });

  it('S is the taker side: Sell batch (recorded)', () => {
    const trades = parseBybitTrade(fx('bybit-public-trade-sells'));
    expect(trades).toHaveLength(3);
    expect(trades[0]).toEqual({
      venue: 'bybit', id: 'b55dc33f-c758-5da1-8414-371d5ddde357', tsMs: 1797227608747, price: 47308.7, size: 0.001, side: 'sell',
    });
    expect(trades.every((t) => t.side === 'sell')).toBe(true);
  });

  it('returns [] for op responses and bad shapes', () => {
    expect(parseBybitTrade({ success: true, op: 'subscribe' })).toEqual([]);
    expect(parseBybitTrade({ topic: 'publicTrade.BTCUSDT', data: [{ S: 'Up' }] })).toEqual([]);
  });
});

describe('deriv parsers', () => {
  it('forceOrder BUY = short liquidated, USD = filled qty x avg price (recorded)', () => {
    const l = parseForceOrder(fx('binance-fut-forceorder').data);
    expect(l).toMatchObject({ side: 'buy', tsMs: 1797227797194 });
    expect(l!.usd).toBeCloseTo(0.003 * 47391, 6);
    expect(parseForceOrder({ e: 'forceOrder', o: { S: 'HOLD' } })).toBeNull();
  });

  it('open interest and funding from REST json', () => {
    expect(parseOpenInterest(fx('binance-fut-open-interest'))).toBe(82145.312);
    expect(parseFunding(fx('binance-fut-premium-index'))).toBe(0.0001);
    expect(parseOpenInterest({ code: 0, msg: 'Service unavailable' })).toBeNull();
    expect(parseFunding({ lastFundingRate: '' })).toBeNull();
  });
});

describe('DerivState', () => {
  it('keeps 60 s rolling liquidation sums per side', () => {
    const d = new DerivState();
    d.addLiq({ side: 'buy', usd: 1000, tsMs: 0 });
    d.addLiq({ side: 'sell', usd: 500, tsMs: 30_000 });
    d.addLiq({ side: 'buy', usd: 200, tsMs: 59_000 });
    expect(d.snapshot(60_000)).toMatchObject({ liqBuyUsd60s: 1200, liqSellUsd60s: 500 });
    expect(d.snapshot(60_001)).toMatchObject({ liqBuyUsd60s: 200, liqSellUsd60s: 500 });
    expect(d.snapshot(90_001)).toMatchObject({ liqBuyUsd60s: 200, liqSellUsd60s: 0 });
  });

  it('keeps the last 60 OI polls and the latest funding', () => {
    const d = new DerivState();
    for (let i = 1; i <= 65; i++) d.addOi(i);
    d.setFunding(-0.0002);
    const s = d.snapshot(0);
    expect(s.oi).toHaveLength(60);
    expect(s.oi[0]).toBe(6);
    expect(s.oi[59]).toBe(65);
    expect(s.funding).toBe(-0.0002);
  });
});
