import type { Level } from '@dexup/core';
import { z } from 'zod';
import { type FrameResult, ReconnectingSocket, type SocketTiming } from '../feeds/socket.ts';

/**
 * Polymarket CLOB order books for the tracked outcome tokens. Used only for the worth-it price
 * check, entry fills and exit prices, never to choose direction.
 *
 * Checked against docs.polymarket.com (Market Channel) and the live feed on 2026-12-14:
 * - Subscribe with `{"assets_ids":[...],"type":"market"}`; add/remove tokens on the open socket
 *   with `{"assets_ids":[...],"operation":"subscribe"|"unsubscribe"}` (each added id gets a fresh
 *   `book` snapshot). Heartbeat: text `PING` every 10 s, the server answers text `PONG`.
 * - The initial snapshot arrives as a JSON array of `book` events. Levels are `{price,size}`
 *   strings; bids come worst→best (ascending) and asks worst→best (descending), so we sort.
 * - `price_change` carries `price_changes[]` of `{asset_id,price,size,side}`; side BUY = bid,
 *   SELL = ask; size is the new total at that price and "0" removes the level.
 * - REST fallback: `GET https://clob.polymarket.com/book?token_id=` returns the same book shape.
 */
export const CLOB_WS_URL = 'wss://ws-subscriptions-clob.polymarket.com/ws/market';
export const CLOB_REST_URL = 'https://clob.polymarket.com';

const PING_MS = 10_000;
/** A book with no WS or REST update for longer than this reads as unknown. */
const STALE_MS = 10_000;
/** A tracked token with no WS book data for this long is fetched over REST, at most once per this. */
const REST_AFTER_MS = 5_000;
const REST_TIMEOUT_MS = 4_000;
const REST_CHECK_MS = 1_000;
/** Quiet books can go a while without price changes; staleness is handled per token above. */
const IDLE_MS = 60_000;

const num = z.string().trim().min(1).transform(Number).pipe(z.number());
const priceStr = num.pipe(z.number().min(0).max(1));
const sizeStr = num.pipe(z.number().min(0));
const LevelSchema = z.object({ price: priceStr, size: sizeStr });

const BookSchema = z.object({
  asset_id: z.string().min(1),
  timestamp: num,
  bids: z.array(LevelSchema),
  asks: z.array(LevelSchema),
});
const BookEvent = BookSchema.extend({ event_type: z.literal('book') });
const PriceChangeEvent = z.object({
  event_type: z.literal('price_change'),
  timestamp: num,
  price_changes: z.array(
    z.object({ asset_id: z.string().min(1), price: priceStr, size: sizeStr, side: z.enum(['BUY', 'SELL']) }),
  ),
});
/** Other documented market-channel events we don't need. */
const OTHER_EVENTS = new Set(['last_trade_price', 'tick_size_change', 'best_bid_ask', 'new_market', 'market_resolved']);

interface Book {
  bids: Map<number, number>;
  asks: Map<number, number>;
  /** Server timestamp (ms) of the latest snapshot or change applied. */
  serverTs: number;
  /** Local time of the latest WS or REST update. */
  updatedAt: number;
}

interface TokenState {
  book: Book | null;
  lastWsAt: number;
  lastRestAt: number;
  restInFlight: boolean;
}

export interface ClobBooksOptions {
  log?: (msg: string) => void;
  now?: () => number;
  fetch?: typeof fetch;
  wsUrl?: string;
  restUrl?: string;
  pingMs?: number;
  timing?: Partial<SocketTiming>;
}

export class ClobBooks {
  parseErrors = 0;

  private readonly tokens = new Map<string, TokenState>();
  private readonly sock: ReconnectingSocket;
  private readonly log: (msg: string) => void;
  private readonly now: () => number;
  private readonly fetchFn: typeof fetch;
  private readonly restUrl: string;
  private running = false;
  private restTimer: NodeJS.Timeout | null = null;

  constructor(opts: ClobBooksOptions = {}) {
    this.log = opts.log ?? ((m) => console.log(`[clob] ${m}`));
    this.now = opts.now ?? Date.now;
    this.fetchFn = opts.fetch ?? fetch;
    this.restUrl = opts.restUrl ?? CLOB_REST_URL;
    this.sock = new ReconnectingSocket(
      {
        name: 'polymarket-clob',
        url: opts.wsUrl ?? CLOB_WS_URL,
        subscribe: () => (this.tokens.size ? [{ assets_ids: [...this.tokens.keys()], type: 'market' }] : []),
        ping: { everyMs: opts.pingMs ?? PING_MS, msg: 'PING' },
        controlText: ['PONG'],
        onMessage: (msg) => this.onMessage(msg),
      },
      {
        log: this.log,
        onBadFrame: () => void this.parseErrors++,
        onHandlerError: (err) => this.log(`handler error: ${(err as Error)?.message ?? String(err)}`),
      },
      { idleMs: IDLE_MS, ...opts.timing },
    );
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    if (this.tokens.size) this.sock.start();
    this.restTimer = setInterval(() => void this.refreshStale(), REST_CHECK_MS);
  }

  stop(): void {
    this.running = false;
    this.sock.stop();
    if (this.restTimer) clearInterval(this.restTimer);
    this.restTimer = null;
  }

  /** Replaces the tracked set: resubscribes on the open socket and drops books for untracked tokens. */
  track(tokenIds: string[]): void {
    const next = new Set(tokenIds);
    const removed = [...this.tokens.keys()].filter((id) => !next.has(id));
    const added = [...next].filter((id) => !this.tokens.has(id));
    if (!removed.length && !added.length) return;
    const wasEmpty = this.tokens.size === 0;
    for (const id of removed) this.tokens.delete(id);
    const now = this.now();
    for (const id of added) this.tokens.set(id, { book: null, lastWsAt: now, lastRestAt: -Infinity, restInFlight: false });
    if (!this.running) return;
    if (this.tokens.size === 0) return this.sock.stop();
    if (wasEmpty) return this.sock.start();
    // If the socket is not open, the next open subscribes the whole set anyway.
    if (removed.length) this.sock.send({ assets_ids: removed, operation: 'unsubscribe' });
    if (added.length) this.sock.send({ assets_ids: added, operation: 'subscribe' });
  }

  bestAsk(tokenId: string): number | null {
    return this.asks(tokenId)[0]?.[0] ?? null;
  }

  bestBid(tokenId: string): number | null {
    return this.bids(tokenId)[0]?.[0] ?? null;
  }

  /** Asks, best (lowest) first. Empty when unknown, untracked or stale. */
  asks(tokenId: string): Level[] {
    const book = this.freshBook(tokenId);
    return book ? sorted(book.asks, 1) : [];
  }

  /** Bids, best (highest) first. Empty when unknown, untracked or stale. */
  bids(tokenId: string): Level[] {
    const book = this.freshBook(tokenId);
    return book ? sorted(book.bids, -1) : [];
  }

  /** Handles one parsed WS frame. Never throws. */
  onMessage(msg: unknown): FrameResult {
    if (Array.isArray(msg)) {
      if (msg.length === 0) return 'bad';
      const results = msg.map((m) => this.onEvent(m));
      if (results.includes('data')) return 'data';
      return results.every((r) => r === 'bad') ? 'bad' : 'control';
    }
    return this.onEvent(msg);
  }

  /** REST fallback for tracked tokens with no WS book data for 5 s (once per 5 s per token). */
  async refreshStale(): Promise<void> {
    const now = this.now();
    const due = [...this.tokens].filter(
      ([, s]) => !s.restInFlight && now - s.lastWsAt >= REST_AFTER_MS && now - s.lastRestAt >= REST_AFTER_MS,
    );
    await Promise.all(due.map(([id, s]) => this.fetchBook(id, s)));
  }

  private freshBook(tokenId: string): Book | null {
    const book = this.tokens.get(tokenId)?.book;
    return book && this.now() - book.updatedAt <= STALE_MS ? book : null;
  }

  private onEvent(msg: unknown): FrameResult {
    const type = (msg as { event_type?: unknown } | null)?.event_type;
    if (type === 'book') {
      const b = BookEvent.safeParse(msg);
      if (!b.success) return 'bad';
      const s = this.tokens.get(b.data.asset_id);
      if (!s) return 'control';
      s.book = toBook(b.data, this.now());
      s.lastWsAt = this.now();
      return 'data';
    }
    if (type === 'price_change') {
      const p = PriceChangeEvent.safeParse(msg);
      if (!p.success) return 'bad';
      let applied = false;
      for (const c of p.data.price_changes) {
        const s = this.tokens.get(c.asset_id);
        // A change needs a base book; one older than the book we hold is already reflected in it.
        if (!s?.book || p.data.timestamp < s.book.serverTs) continue;
        const side = c.side === 'BUY' ? s.book.bids : s.book.asks;
        if (c.size === 0) side.delete(c.price);
        else side.set(c.price, c.size);
        s.book.serverTs = p.data.timestamp;
        s.book.updatedAt = s.lastWsAt = this.now();
        applied = true;
      }
      return applied ? 'data' : 'control';
    }
    return typeof type === 'string' && OTHER_EVENTS.has(type) ? 'control' : 'bad';
  }

  private async fetchBook(tokenId: string, s: TokenState): Promise<void> {
    s.restInFlight = true;
    s.lastRestAt = this.now();
    const url = `${this.restUrl}/book?token_id=${encodeURIComponent(tokenId)}`;
    try {
      const res = await this.fetchFn(url, { signal: AbortSignal.timeout(REST_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const b = BookSchema.safeParse(await res.json());
      if (!b.success || b.data.asset_id !== tokenId) throw new Error('unexpected book shape');
      // Ignore if untracked meanwhile, or older than what the WS already gave us.
      if (this.tokens.get(tokenId) !== s || (s.book && b.data.timestamp < s.book.serverTs)) return;
      s.book = toBook(b.data, this.now());
    } catch (err) {
      this.log(`REST book ${tokenId.slice(0, 12)}…: ${(err as Error)?.message ?? String(err)}`);
    } finally {
      s.restInFlight = false;
    }
  }
}

function toBook(b: z.infer<typeof BookSchema>, now: number): Book {
  const side = (levels: { price: number; size: number }[]) =>
    new Map(levels.filter((l) => l.size > 0).map((l) => [l.price, l.size] as const));
  return { bids: side(b.bids), asks: side(b.asks), serverTs: b.timestamp, updatedAt: now };
}

function sorted(side: Map<number, number>, dir: 1 | -1): Level[] {
  return [...side].sort((a, b) => dir * (a[0] - b[0])).map(([p, s]) => [p, s] as Level);
}
