import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BookSnapshot, DerivSnapshot, Trade, Venue } from '@dexup/core';
import WebSocket from 'ws';
import { parseBinanceAggTrade, parseBinanceDepth, unwrapCombined } from './binance.ts';
import { parseBybitTrade } from './bybit.ts';
import { parseCoinbaseMatch } from './coinbase.ts';
import { DerivState, parseForceOrder, parseFunding, parseOpenInterest } from './deriv.ts';
import { Health, VENUES, parsePrimaryVenues } from './health.ts';

/**
 * Endpoints, checked against each exchange's docs on 2026-12-14.
 *
 * Binance USDⓈ-M split its WebSocket into routed paths; the legacy
 * `wss://fstream.binance.com/stream` URL was decommissioned after 2026-04-23 and unrouted
 * connections only receive `/public` data. aggTrade and forceOrder are `/market` streams,
 * partial depth is a `/public` stream, so futures needs two connections. See
 * https://developers.binance.com/docs/derivatives/usds-margined-futures/websocket-market-streams/Important-WebSocket-Change-Notice
 */
export const FEED_URLS = {
  binanceFutMarket: 'wss://fstream.binance.com/market/stream?streams=btcusdt@aggTrade/btcusdt@forceOrder',
  binanceFutPublic: 'wss://fstream.binance.com/public/stream?streams=btcusdt@depth20@100ms',
  binanceSpot: 'wss://stream.binance.com:9443/ws/btcusdt@aggTrade',
  coinbase: 'wss://advanced-trade-ws.coinbase.com',
  bybit: 'wss://stream.bybit.com/v5/public/linear',
} as const;

export const REST_URLS = {
  openInterest: 'https://fapi.binance.com/fapi/v1/openInterest?symbol=BTCUSDT',
  premiumIndex: 'https://fapi.binance.com/fapi/v1/premiumIndex?symbol=BTCUSDT',
} as const;

const BACKOFF_MIN_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;
const POLL_MS = 10_000;
const REST_TIMEOUT_MS = 5_000;
/** A socket that is open but silent this long is torn down and reconnected. */
const IDLE_MS = 15_000;
const BYBIT_PING_MS = 20_000;

interface SocketSpec {
  name: string;
  url: string;
  /** Sent on every open (so a reconnect resubscribes). */
  subscribe?: object[];
  ping?: { everyMs: number; msg: object };
  onMessage(msg: unknown): void;
}

type Log = (msg: string) => void;

/** One WebSocket that reconnects with exponential backoff (1 → 30 s) and resubscribes on open. */
class ReconnectingSocket {
  private ws: WebSocket | null = null;
  private delay = BACKOFF_MIN_MS;
  private stopped = true;
  private retryTimer: NodeJS.Timeout | null = null;
  private idleTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly spec: SocketSpec,
    private readonly log: Log,
    private readonly onBadFrame: () => void,
  ) {}

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.ws?.terminate();
    this.ws = null;
  }

  private clearTimers(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.idleTimer = this.pingTimer = null;
  }

  private armIdle(ws: WebSocket): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.log(`${this.spec.name}: no data for ${IDLE_MS} ms, reconnecting`);
      ws.terminate();
    }, IDLE_MS);
  }

  private connect(): void {
    const ws = new WebSocket(this.spec.url);
    this.ws = ws;
    let gotData = false;

    ws.on('open', () => {
      this.log(`${this.spec.name}: open`);
      for (const s of this.spec.subscribe ?? []) ws.send(JSON.stringify(s));
      const ping = this.spec.ping;
      if (ping) this.pingTimer = setInterval(() => ws.send(JSON.stringify(ping.msg)), ping.everyMs);
      this.armIdle(ws);
    });

    ws.on('message', (data) => {
      if (!gotData) {
        gotData = true;
        this.delay = BACKOFF_MIN_MS; // only a socket that actually delivers resets the backoff
      }
      this.armIdle(ws);
      let msg: unknown;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        this.onBadFrame();
        return;
      }
      try {
        this.spec.onMessage(msg);
      } catch (err) {
        this.onBadFrame();
        this.log(`${this.spec.name}: handler error ${(err as Error).message}`);
      }
    });

    ws.on('error', (err) => this.log(`${this.spec.name}: error ${err.message}`));

    ws.on('close', (code) => {
      this.clearTimers();
      if (this.stopped || this.ws !== ws) return;
      this.log(`${this.spec.name}: closed (${code}), retry in ${this.delay} ms`);
      this.retryTimer = setTimeout(() => this.connect(), this.delay);
      this.delay = Math.min(this.delay * 2, BACKOFF_MAX_MS);
    });
  }
}

export interface FeedHubEvents {
  trade: [Trade];
  book: [BookSnapshot];
  deriv: [DerivSnapshot];
}

export interface FeedHubOptions {
  /**
   * Marked with receive time whenever a venue delivers parsed trades, and on Coinbase heartbeats
   * (1/s, so a quiet Coinbase book is not mistaken for a dead feed). Depth and liquidation
   * frames do not count: binance-fut health tracks its trade socket. Unparseable frames never
   * mark, so a trade-format change on Binance/Bybit makes the feed go stale (on Coinbase the
   * heartbeats keep it marked; watch `parseErrors`).
   */
  health?: Health;
  log?: Log;
  now?: () => number;
  fetch?: typeof fetch;
}

/**
 * Exchange market-data hub: emits `trade` (taker side), `book` (Binance futures depth20) and
 * `deriv` (OI/funding polls every 10 s, liquidation sums). Never throws on a bad message:
 * it counts it in `parseErrors`.
 */
export class FeedHub extends EventEmitter<FeedHubEvents> {
  parseErrors = 0;
  lastBook: BookSnapshot | null = null;

  private readonly derivState = new DerivState();
  private readonly sockets: ReconnectingSocket[];
  private pollTimer: NodeJS.Timeout | null = null;
  private readonly log: Log;
  private readonly now: () => number;
  private readonly fetchFn: typeof fetch;
  private readonly health: Health | undefined;

  constructor(opts: FeedHubOptions = {}) {
    super();
    this.log = opts.log ?? ((m) => console.log(`[feeds] ${m}`));
    this.now = opts.now ?? Date.now;
    this.fetchFn = opts.fetch ?? fetch;
    this.health = opts.health;
    const bad = () => this.parseErrors++;
    const sock = (spec: SocketSpec) => new ReconnectingSocket(spec, this.log, bad);

    this.sockets = [
      sock({
        name: 'binance-fut/market',
        url: FEED_URLS.binanceFutMarket,
        onMessage: (msg) => {
          const c = unwrapCombined(msg);
          if (c?.stream.endsWith('@aggTrade')) return this.onTrades([parseBinanceAggTrade(c.data, 'binance-fut')]);
          if (c?.stream.endsWith('@forceOrder')) {
            const liq = parseForceOrder(c.data);
            if (!liq) return void this.parseErrors++;
            this.derivState.addLiq(liq);
            return void this.emit('deriv', this.derivSnapshot());
          }
          this.parseErrors++;
        },
      }),
      sock({
        name: 'binance-fut/public',
        url: FEED_URLS.binanceFutPublic,
        onMessage: (msg) => {
          const c = unwrapCombined(msg);
          const book = c?.stream.endsWith('@depth20@100ms') ? parseBinanceDepth(c.data) : null;
          if (!book) return void this.parseErrors++;
          this.lastBook = book;
          this.emit('book', book);
        },
      }),
      sock({
        name: 'binance-spot',
        url: FEED_URLS.binanceSpot,
        onMessage: (msg) => this.onTrades([parseBinanceAggTrade(msg, 'binance-spot')]),
      }),
      sock({
        name: 'coinbase',
        url: FEED_URLS.coinbase,
        // heartbeats keep the connection open in quiet markets and prove liveness every second.
        subscribe: [
          { type: 'subscribe', channel: 'market_trades', product_ids: ['BTC-USD'] },
          { type: 'subscribe', channel: 'heartbeats' },
        ],
        onMessage: (msg) => {
          const m = msg as { channel?: unknown; type?: unknown; message?: unknown };
          if (m?.channel === 'market_trades') return this.onTrades(parseCoinbaseMatch(msg));
          if (m?.channel === 'heartbeats') return this.health?.mark('coinbase', this.now());
          if (m?.type === 'error') return this.log(`coinbase: error ${String(m.message)}`);
          // 'subscriptions' acks and other control messages are ignored.
        },
      }),
      sock({
        name: 'bybit',
        url: FEED_URLS.bybit,
        subscribe: [{ op: 'subscribe', args: ['publicTrade.BTCUSDT'] }],
        ping: { everyMs: BYBIT_PING_MS, msg: { op: 'ping' } },
        onMessage: (msg) => {
          const m = msg as { topic?: unknown; op?: unknown; success?: unknown; ret_msg?: unknown };
          if (typeof m?.topic === 'string') return this.onTrades(parseBybitTrade(msg));
          if (m?.success === false) this.log(`bybit: ${String(m.op)} failed: ${String(m.ret_msg)}`);
        },
      }),
    ];
  }

  start(): void {
    for (const s of this.sockets) s.start();
    void this.poll();
    this.pollTimer = setInterval(() => void this.poll(), POLL_MS);
  }

  stop(): void {
    for (const s of this.sockets) s.stop();
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  derivSnapshot(): DerivSnapshot {
    return this.derivState.snapshot(this.now());
  }

  private onTrades(trades: (Trade | null)[]): void {
    const ok = trades.filter((t): t is Trade => t !== null);
    if (ok.length === 0) {
      this.parseErrors++;
      return;
    }
    this.health?.mark(ok[0]!.venue, this.now());
    for (const t of ok) this.emit('trade', t);
  }

  /** Polls OI and funding. Failures are logged and the last values kept. */
  private async poll(): Promise<void> {
    const [oi, funding] = await Promise.all([
      this.getJson(REST_URLS.openInterest, parseOpenInterest),
      this.getJson(REST_URLS.premiumIndex, parseFunding),
    ]);
    if (oi !== null) this.derivState.addOi(oi);
    if (funding !== null) this.derivState.setFunding(funding);
    this.emit('deriv', this.derivSnapshot());
  }

  private async getJson(url: string, parse: (json: unknown) => number | null): Promise<number | null> {
    try {
      const res = await this.fetchFn(url, { signal: AbortSignal.timeout(REST_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const v = parse(await res.json());
      if (v === null) throw new Error('unexpected response shape');
      return v;
    } catch (err) {
      this.log(`poll ${url}: ${(err as Error).message}`);
      return null;
    }
  }
}

/** Manual smoke: prints trades/s per venue for 20 s. All four venues should be > 0. */
async function smoke(): Promise<void> {
  const seconds = 20;
  const health = new Health(parsePrimaryVenues());
  const hub = new FeedHub({ health });
  const counts = Object.fromEntries(VENUES.map((v) => [v, 0])) as Record<Venue, number>;
  let books = 0;
  hub.on('trade', (t) => counts[t.venue]++);
  hub.on('book', () => books++);
  hub.start();
  await new Promise((r) => setTimeout(r, seconds * 1000));
  hub.stop();
  for (const v of VENUES) console.log(`${v.padEnd(13)} ${(counts[v] / seconds).toFixed(2)} trades/s`);
  console.log(`books/s ${(books / seconds).toFixed(2)}  parseErrors ${hub.parseErrors}  healthy ${health.healthy(Date.now())}`);
  console.log('deriv', JSON.stringify({ ...hub.derivSnapshot(), oi: hub.derivSnapshot().oi.slice(-3) }));
  process.exit(VENUES.every((v) => counts[v] > 0) ? 0 : 1);
}

const entry = process.argv[1];
const norm = (p: string) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
if (entry && norm(entry) === norm(fileURLToPath(import.meta.url)) && process.argv.includes('--smoke')) {
  void smoke();
}
