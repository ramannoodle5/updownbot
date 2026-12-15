import type { Bar, MarketWindow, PublishedCall } from '@dexup/core';
import { WebSocketServer, type WebSocket } from 'ws';
import type { ActiveCall, ResultSummary, ServerMessage } from '../../engine/src/bus.ts';

/** Port the e2e web server's NEXT_PUBLIC_LIVE_URL points at (see playwright.config.ts). */
export const LIVE_PORT = Number(process.env.E2E_LIVE_PORT ?? 8799);

const venueDelta = { 'binance-fut': 0, 'binance-spot': 0, coinbase: 0, bybit: 0 };

export const nowSec = () => Math.floor(Date.now() / 1000);

export function windowOf(kind: '5m' | '15m', atSec = nowSec()): MarketWindow {
  const len = kind === '5m' ? 300 : 900;
  const start = Math.floor(atSec / len) * len;
  return { kind, start, end: start + len, slug: `btc-updown-${kind}-${start}` };
}

/** A calm deterministic BTC walk, one bar per `sec`, ending at `endSec`. */
export function walk(n: number, sec: number, endSec: number, base = 101_200): Bar[] {
  const out: Bar[] = [];
  let c = base;
  for (let i = 0; i < n; i++) {
    const t = Math.floor(endSec / sec) * sec - (n - 1 - i) * sec;
    const o = c;
    c += Math.sin(t / (sec * 7)) * sec * 0.9 + Math.cos(t / (sec * 3.1)) * sec * 0.5;
    const buy = 2 + Math.abs(Math.sin(t / (sec * 5))) * sec * 0.4;
    const sell = 2 + Math.abs(Math.cos(t / (sec * 4))) * sec * 0.35;
    out.push({
      t, o, c, h: Math.max(o, c) + sec * 0.3, l: Math.min(o, c) - sec * 0.3,
      buyVol: buy, sellVol: sell, trades: 10, bigBuyVol: 0, bigSellVol: 0, venueDelta,
    });
  }
  return out;
}

export function callFor(window: MarketWindow, over: Partial<PublishedCall> = {}): PublishedCall {
  return {
    id: window.slug, window, publishedSec: nowSec() - 5, direction: 'UP', grade: 'A+', p: 0.72, agree: 27,
    reasons: ['Heavy buying in the last minute', 'Price is above the session average (VWAP)', 'RSI climbed back above 50'],
    askAtPublish: 0.55, maxPrice: 0.64, edge: 0.13, priceToBeat: 101_180, modelVersion: 'v1',
    votes: { cvd1m: 0.9, cvd30s: 0.7, takerRatio: 0.5 }, ...over,
  };
}

export function resultFor(window: MarketWindow, outcome: ResultSummary['outcome'], over: Partial<ResultSummary> = {}): ResultSummary {
  return {
    id: window.slug, kind: window.kind, slug: window.slug, windowStart: window.start, windowEnd: window.end,
    publishedSec: window.start + 40, direction: 'UP', grade: 'A+', p: 0.66, askAtPublish: 0.52, entryFill: 0.53,
    priceToBeat: 101_000, outcome, pnlUsd: outcome === 'WIN' ? 88.68 : -100, public: true, ...over,
  };
}

/** A tiny stand-in for the engine's `/live` gateway: auth → plan → snapshot, then whatever the test sends. */
export class FakeGateway {
  /** 'none': no active subscription, refused like the real gateway ({t:'plan', plan:'none'}, then 4402). */
  plan: 'pro' | 'none' = 'pro';
  results: ResultSummary[] = [];
  /** Calls the snapshot carries (current or recently ended, with events already sent). */
  calls: ActiveCall[] = [];
  healthy = true;
  readonly auths: unknown[] = [];
  private wss: WebSocketServer | null = null;
  private readonly socks = new Set<WebSocket>();

  async start(port = LIVE_PORT): Promise<void> {
    this.wss = new WebSocketServer({ port, host: '127.0.0.1', path: '/live' });
    await new Promise<void>((ok, fail) => this.wss!.once('listening', ok).once('error', fail));
    this.wss.on('connection', (ws) => {
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString()) as { op?: string; token?: unknown };
        if (msg.op !== 'auth') return ws.close(4400, 'auth first');
        this.auths.push(msg);
        if (this.plan === 'none') {
          ws.send(JSON.stringify({ t: 'plan', plan: 'none' }));
          return ws.close(4402, 'subscription required');
        }
        this.socks.add(ws);
        ws.send(JSON.stringify({ t: 'plan', plan: this.plan } satisfies ServerMessage));
        ws.send(JSON.stringify(this.snapshot()));
      });
      ws.on('close', () => this.socks.delete(ws));
    });
  }

  private last: Bar | null = null;
  private ptbs: Record<'5m' | '15m', number> | null = null;

  /** The price to beat the last snapshot carried for a market (what the chart's label shows). */
  priceToBeat(kind: '5m' | '15m'): number {
    if (!this.ptbs) throw new Error('no snapshot sent yet: open the page first');
    return this.ptbs[kind];
  }

  snapshot(): ServerMessage {
    const now = nowSec();
    const bars1m = walk(120, 60, now - 1);
    const bars1s = walk(900, 1, now - 1, bars1m.at(-16)!.c);
    this.last = bars1s.at(-1)!;
    const ptb = (kind: '5m' | '15m') => (bars1s.find((b) => b.t >= windowOf(kind).start) ?? this.last!).o;
    this.ptbs = { '5m': ptb('5m'), '15m': ptb('15m') };
    return {
      t: 'snapshot',
      windows: [
        { window: windowOf('5m'), priceToBeat: ptb('5m'), priceToBeatEst: true },
        { window: windowOf('15m'), priceToBeat: ptb('15m'), priceToBeatEst: false },
      ],
      calls: this.calls,
      bars1s,
      bars1m,
      results: this.results,
      healthy: this.healthy,
    };
  }

  /** The next live 1s bar, continuing the snapshot's walk. */
  nextBar(): Bar {
    const prev = this.last ?? walk(1, 1, nowSec() - 1)[0]!;
    const t = Math.max(prev.t + 1, nowSec());
    const c = prev.c + Math.sin(t / 5) * 1.5;
    this.last = { ...prev, t, o: prev.c, c, h: Math.max(prev.c, c) + 0.4, l: Math.min(prev.c, c) - 0.4 };
    return this.last;
  }

  get connected(): number {
    return this.socks.size;
  }

  send(msg: ServerMessage): void {
    for (const ws of this.socks) ws.send(JSON.stringify(msg));
  }

  /** Kills every socket without a close handshake (like a server restart). */
  dropAll(): void {
    for (const ws of this.socks) ws.terminate();
    this.socks.clear();
  }

  async stop(): Promise<void> {
    this.dropAll();
    await new Promise<void>((done) => (this.wss ? this.wss.close(() => done()) : done()));
    this.wss = null;
  }
}
