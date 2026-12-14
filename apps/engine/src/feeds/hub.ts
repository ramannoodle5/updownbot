import { EventEmitter } from 'node:events';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BookSnapshot, DerivSnapshot, Trade, Venue } from '@dexup/core';
import { parseBinanceAggTrade, parseBinanceDepth, unwrapCombined } from './binance.ts';
import { parseBybitTrade } from './bybit.ts';
import { parseCoinbaseMatch } from './coinbase.ts';
import { DerivState, parseForceOrder, parseFunding, parseOpenInterest } from './deriv.ts';
import { Health, VENUES, parsePrimaryVenues } from './health.ts';
import { type FrameResult, ReconnectingSocket, type SocketSpec } from './socket.ts';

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

const POLL_MS = 10_000;
const REST_TIMEOUT_MS = 5_000;
const BYBIT_PING_MS = 20_000;

type Log = (msg: string) => void;

export interface FeedHubEvents {
  trade: [Trade];
  book: [BookSnapshot];
  deriv: [DerivSnapshot];
}

export interface FeedHubOptions {
  /**
   * Marked with receive time only when a venue delivers live parsed trades: Binance aggTrade,
   * Bybit publicTrade, Coinbase `update` events. Coinbase's (re)connect snapshot, heartbeats,
   * depth and liquidation frames never mark it, so a dead or rejected trade channel goes stale
   * within staleFeedMs even if the socket itself is still up.
   */
  health?: Health;
  log?: Log;
  now?: () => number;
  fetch?: typeof fetch;
  /** Override endpoints (tests point these at a local server). */
  urls?: Partial<Record<keyof typeof FEED_URLS, string>>;
}

/**
 * Exchange market-data hub: emits `trade` (taker side), `book` (Binance futures depth20) and
 * `deriv` (OI/funding polls every 10 s, liquidation sums). Never throws on a bad message or a
 * throwing listener: it counts them in `parseErrors` / `listenerErrors`.
 */
export class FeedHub extends EventEmitter<FeedHubEvents> {
  parseErrors = 0;
  listenerErrors = 0;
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
    const urls = { ...FEED_URLS, ...opts.urls };
    const hooks = {
      log: this.log,
      onBadFrame: () => void this.parseErrors++,
      onHandlerError: (err: unknown) => this.onListenerError('handler', err),
    };
    const sock = (spec: SocketSpec) => new ReconnectingSocket(spec, hooks);

    this.sockets = [
      sock({
        name: 'binance-fut/market',
        url: urls.binanceFutMarket,
        onMessage: (msg) => {
          const c = unwrapCombined(msg);
          if (c?.stream.endsWith('@aggTrade')) return this.onTrades([parseBinanceAggTrade(c.data, 'binance-fut')], true);
          if (c?.stream.endsWith('@forceOrder')) {
            const liq = parseForceOrder(c.data);
            if (!liq) return 'bad';
            this.derivState.addLiq(liq);
            this.safeEmit('deriv', this.derivSnapshot());
            return 'data';
          }
          return 'bad';
        },
      }),
      sock({
        name: 'binance-fut/public',
        url: urls.binanceFutPublic,
        onMessage: (msg) => {
          const c = unwrapCombined(msg);
          const book = c?.stream.endsWith('@depth20@100ms') ? parseBinanceDepth(c.data) : null;
          if (!book) return 'bad';
          this.lastBook = book;
          this.safeEmit('book', book);
          return 'data';
        },
      }),
      sock({
        name: 'binance-spot',
        url: urls.binanceSpot,
        onMessage: (msg) => this.onTrades([parseBinanceAggTrade(msg, 'binance-spot')], true),
      }),
      sock({
        name: 'coinbase',
        url: urls.coinbase,
        // heartbeats stop Coinbase closing the socket in a lull; they are 'control', never liveness.
        subscribe: [
          { type: 'subscribe', channel: 'market_trades', product_ids: ['BTC-USD'] },
          { type: 'subscribe', channel: 'heartbeats' },
        ],
        onMessage: (msg) => {
          const m = msg as { channel?: unknown; type?: unknown; message?: unknown; events?: unknown };
          if (m?.channel === 'market_trades') {
            // Only `update` events prove the channel is live; the snapshot is replayed on every (re)connect.
            const live = Array.isArray(m.events) && m.events.some((e) => (e as { type?: unknown })?.type === 'update');
            return this.onTrades(parseCoinbaseMatch(msg), live);
          }
          if (m?.type === 'error') {
            this.log(`coinbase: error ${String(m.message)}`);
            return 'reconnect';
          }
          return 'control'; // 'subscriptions' acks, heartbeats
        },
      }),
      sock({
        name: 'bybit',
        url: urls.bybit,
        subscribe: [{ op: 'subscribe', args: ['publicTrade.BTCUSDT'] }],
        ping: { everyMs: BYBIT_PING_MS, msg: { op: 'ping' } },
        onMessage: (msg) => {
          const m = msg as { topic?: unknown; op?: unknown; success?: unknown; ret_msg?: unknown };
          if (typeof m?.topic === 'string') return this.onTrades(parseBybitTrade(msg), true);
          if (m?.op === 'subscribe' && m.success === false) {
            this.log(`bybit: subscribe failed: ${String(m.ret_msg)}`);
            return 'reconnect';
          }
          return 'control'; // subscribe acks, pongs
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

  /**
   * Emits parsed trades. `live` trades mark health and count as data; non-live ones (Coinbase
   * snapshot replay) are emitted flagged `replay` for the aggregator to dedupe, count as control,
   * and are left out of the runner's late-trade ratio.
   */
  private onTrades(trades: (Trade | null)[], live: boolean): FrameResult {
    const ok = trades.filter((t): t is Trade => t !== null);
    if (ok.length === 0) return 'bad';
    if (live) this.health?.mark(ok[0]!.venue, this.now());
    for (const t of ok) this.safeEmit('trade', live ? t : { ...t, replay: true });
    return live ? 'data' : 'control';
  }

  private safeEmit<K extends keyof FeedHubEvents>(event: K, ...args: FeedHubEvents[K]): void {
    try {
      (this.emit as (e: K, ...a: FeedHubEvents[K]) => boolean)(event, ...args);
    } catch (err) {
      this.onListenerError(event, err);
    }
  }

  private onListenerError(where: string, err: unknown): void {
    this.listenerErrors++;
    this.log(`${where} listener error: ${(err as Error)?.message ?? String(err)}`);
  }

  /** Polls OI and funding. Never rejects: failures are logged and the last values kept. */
  private async poll(): Promise<void> {
    try {
      const [oi, funding] = await Promise.all([
        this.getJson(REST_URLS.openInterest, parseOpenInterest),
        this.getJson(REST_URLS.premiumIndex, parseFunding),
      ]);
      if (oi !== null) this.derivState.addOi(oi);
      if (funding !== null) this.derivState.setFunding(funding);
      this.safeEmit('deriv', this.derivSnapshot());
    } catch (err) {
      this.log(`poll failed: ${(err as Error)?.message ?? String(err)}`);
    }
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
  console.log(
    `books/s ${(books / seconds).toFixed(2)}  parseErrors ${hub.parseErrors}  listenerErrors ${hub.listenerErrors}  healthy ${health.healthy(Date.now())}`,
  );
  console.log('deriv', JSON.stringify({ ...hub.derivSnapshot(), oi: hub.derivSnapshot().oi.slice(-3) }));
  process.exit(VENUES.every((v) => counts[v] > 0) ? 0 : 1);
}

const entry = process.argv[1];
const norm = (p: string) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
if (entry && norm(entry) === norm(fileURLToPath(import.meta.url)) && process.argv.includes('--smoke')) {
  void smoke();
}
