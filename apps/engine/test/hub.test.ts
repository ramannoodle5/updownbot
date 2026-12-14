import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import type { Trade } from '@dexup/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { Health } from '../src/feeds/health.ts';
import { FeedHub } from '../src/feeds/hub.ts';

const fx = (name: string): string => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');

async function until(cond: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const offline: typeof fetch = async () => {
  throw new Error('offline');
};

describe('FeedHub (local ws server)', () => {
  let wss: WebSocketServer;
  let conns: Map<string, WebSocket>;
  let hub: FeedHub | null;
  let urls: Record<'binanceFutMarket' | 'binanceFutPublic' | 'binanceSpot' | 'coinbase' | 'bybit', string>;

  beforeEach(async () => {
    wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await once(wss, 'listening');
    const base = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
    urls = {
      binanceFutMarket: `${base}/fm`, binanceFutPublic: `${base}/fp`, binanceSpot: `${base}/bs`,
      coinbase: `${base}/cb`, bybit: `${base}/by`,
    };
    conns = new Map();
    hub = null;
    wss.on('connection', (ws, req) => conns.set(req.url!, ws));
  });

  afterEach(async () => {
    hub?.stop();
    for (const c of wss.clients) c.terminate();
    await new Promise((r) => wss.close(r));
  });

  it('coinbase health is marked only by live update trades, not heartbeats or the snapshot', async () => {
    const health = new Health(['coinbase']);
    hub = new FeedHub({ health, urls, fetch: offline, log: () => {} });
    const trades: Trade[] = [];
    hub.on('trade', (t) => trades.push(t));
    hub.start();
    await until(() => conns.has('/cb'));
    const cb = conns.get('/cb')!;

    cb.send(JSON.stringify({ channel: 'heartbeats', events: [{ current_time: 'x', heartbeat_counter: 1 }] }));
    cb.send(fx('coinbase-market-trades-snapshot'));
    await until(() => trades.length === 3);
    expect(health.snapshot(Date.now()).coinbase).toBe(Infinity);
    // Snapshot trades are flagged as replays (left out of the late-trade ratio).
    expect(trades.map((t) => t.replay)).toEqual([true, true, true]);

    cb.send(fx('coinbase-market-trades'));
    await until(() => trades.length === 4);
    expect(health.snapshot(Date.now()).coinbase).toBeLessThan(1000);
    expect(trades[3]!.replay).toBeUndefined();
    expect(hub.parseErrors).toBe(0);
  });

  it('a throwing deriv listener is counted, not an unhandled rejection', async () => {
    const ok: typeof fetch = async (url) =>
      new Response(String(url).includes('openInterest') ? fx('binance-fut-open-interest') : fx('binance-fut-premium-index'));
    hub = new FeedHub({ urls, fetch: ok, log: () => {} });
    hub.on('deriv', () => {
      throw new Error('boom');
    });
    hub.start();
    await until(() => hub!.listenerErrors > 0);
    expect(hub.derivSnapshot().oi).toEqual([82145.312]);
    expect(hub.parseErrors).toBe(0);
  });
});
