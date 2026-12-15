import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { windowFor } from '@dexup/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { ClobBooks } from '../src/polymarket/clob.ts';
import { clearMarketCache, eventPrices, findMarket, marketOutcome, waitForMarket } from '../src/polymarket/gamma.ts';
import { ChainlinkTwap } from '../src/polymarket/rtds.ts';

const fx = (name: string): any => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'));

// Real captures (2026-12-14 ~06:03 UTC).
const OPEN_5M = fx('polymarket-gamma-5m-open.json');
const OPEN_15M = fx('polymarket-gamma-15m-open.json');
const RESOLVED_UP = fx('polymarket-gamma-5m-resolved-up.json');
const RESOLVED_DOWN = fx('polymarket-gamma-5m-resolved-down.json');
// Real captures (2026-12-15 ~02:33 UTC) of /events: priced, not yet priced, settled.
const EVENT_OPEN = fx('polymarket-gamma-event-5m-open.json');
const EVENT_PENDING = fx('polymarket-gamma-event-5m-pending.json');
const EVENT_SETTLED = fx('polymarket-gamma-event-5m-settled.json');
const BOOK_DUMP = fx('polymarket-clob-book-dump.json');
const PRICE_CHANGE = fx('polymarket-clob-price-change.json');
const REST_BOOK = fx('polymarket-clob-rest-book.json');
// Docs examples: PolyBolt needs credentials we don't have.
const TWAP_SNAPSHOT = fx('polymarket-polybolt-twap-snapshot.json');
const TWAP_UPDATE = fx('polymarket-polybolt-twap-update.json');
// Real capture: what RTDS answers a crypto_prices_twap_sixty subscribe with now.
const RTDS_MOVED = fx('polymarket-rtds-moved.json');

const W5 = windowFor('5m', 1797228000 + 37);
const W15 = windowFor('15m', 1797228000 + 37);
const UP_5M = '759443869351976253926317823041079900999383294852291891298938870726981058560';
const DOWN_5M = '759443869351976253926317823041079900999383294852291891298938870726981058561';
const TOK_A = '893945295558335434309000261506172885477547856289518139233030970507047993344'; // ask 0.46 / bid 0.45
const TOK_B = '893945295558335434309000261506172885477547856289518139233030970507047993345'; // ask 0.55 / bid 0.54

/** A fake fetch that answers each call with the next response (JSON body, or an Error to reject). */
function fakeFetch(...responses: (unknown | Error | { status: number })[]) {
  const urls: string[] = [];
  const fn = (async (url: string | URL) => {
    urls.push(String(url));
    const r = responses.length > 1 ? responses.shift() : responses[0];
    if (r instanceof Error) throw r;
    if (r && typeof r === 'object' && 'status' in (r as object) && Object.keys(r as object).length === 1) {
      return new Response('oops', { status: (r as { status: number }).status });
    }
    return new Response(JSON.stringify(r), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { fn, urls };
}

const withMarket = (base: any, patch: Record<string, unknown>) => [{ ...base[0], ...patch }];
const quiet = { log: () => {} };

describe('gamma findMarket', () => {
  beforeEach(() => clearMarketCache());

  it('findMarket maps Up/Down token ids', async () => {
    const f = fakeFetch(OPEN_5M);
    expect(await findMarket(W5, { fetch: f.fn, ...quiet })).toEqual({
      slug: 'btc-updown-5m-1797228000',
      upTokenId: UP_5M,
      downTokenId: DOWN_5M,
    });
    expect(f.urls).toEqual(['https://gamma-api.polymarket.com/markets?slug=btc-updown-5m-1797228000']);
  });

  it('resolves the live 15m slug pattern btc-updown-15m-{start}', async () => {
    const f = fakeFetch(OPEN_15M);
    const m = await findMarket(W15, { fetch: f.fn, ...quiet });
    expect(m?.slug).toBe('btc-updown-15m-1797228000');
    expect(m?.upTokenId).toBe('867438829450573901876679541776308506038473906240897496194033351351706058752');
  });

  it('maps by outcome name (case-insensitive), not by index', async () => {
    const swapped = withMarket(OPEN_5M, {
      outcomes: '["down", "UP"]',
      clobTokenIds: JSON.stringify([DOWN_5M, UP_5M]),
    });
    const m = await findMarket(W5, { fetch: fakeFetch(swapped).fn, ...quiet });
    expect(m).toEqual({ slug: W5.slug, upTokenId: UP_5M, downTokenId: DOWN_5M });
  });

  it('caches successful lookups by slug', async () => {
    const f = fakeFetch(OPEN_5M);
    await findMarket(W5, { fetch: f.fn, ...quiet });
    await findMarket(W5, { fetch: f.fn, ...quiet });
    expect(f.urls).toHaveLength(1);
  });

  it('returns null (no throw) while the market is not listed, and does not cache the miss', async () => {
    const f = fakeFetch([], OPEN_5M);
    expect(await findMarket(W5, { fetch: f.fn, ...quiet })).toBeNull();
    expect(await findMarket(W5, { fetch: f.fn, ...quiet })).not.toBeNull();
    expect(f.urls).toHaveLength(2);
  });

  it('returns null on network errors and HTTP errors', async () => {
    expect(await findMarket(W5, { fetch: fakeFetch(new Error('ECONNRESET')).fn, ...quiet })).toBeNull();
    expect(await findMarket(W5, { fetch: fakeFetch({ status: 500 }).fn, ...quiet })).toBeNull();
  });

  it('malformed payload → null, no throw', async () => {
    const bad = [
      { not: 'an array' },
      [{ slug: W5.slug }],
      withMarket(OPEN_5M, { clobTokenIds: 'not json' }),
      withMarket(OPEN_5M, { outcomes: '["Yes", "No"]' }),
      withMarket(OPEN_5M, { outcomes: '["Up", "Up"]' }),
      withMarket(OPEN_5M, { clobTokenIds: JSON.stringify([UP_5M]) }),
      withMarket(OPEN_5M, { clobTokenIds: '["abc", "def"]' }),
      withMarket(OPEN_5M, { slug: 'btc-updown-5m-1797227700' }), // a different window's market
      [null],
    ];
    for (const body of bad) expect(await findMarket(W5, { fetch: fakeFetch(body).fn, ...quiet })).toBeNull();
  });
});

describe('gamma waitForMarket', () => {
  beforeEach(() => clearMarketCache());

  it('retries until the market is listed', async () => {
    const f = fakeFetch([], [], OPEN_5M);
    const m = await waitForMarket(W5, { intervalMs: 5, fetch: f.fn, now: () => W5.start * 1000, ...quiet });
    expect(m?.upTokenId).toBe(UP_5M);
    expect(f.urls).toHaveLength(3);
  });

  it('gives up at window end', async () => {
    let t = W5.start * 1000;
    const f = fakeFetch([]);
    const m = await waitForMarket(W5, {
      intervalMs: 5,
      fetch: f.fn,
      now: () => (t += 100_000),
      ...quiet,
    });
    expect(m).toBeNull();
    expect(f.urls.length).toBeLessThanOrEqual(3);
  });

  it('stops on abort', async () => {
    const ac = new AbortController();
    const f = fakeFetch([]);
    const p = waitForMarket(W5, { signal: ac.signal, intervalMs: 10_000, fetch: f.fn, now: () => W5.start * 1000, ...quiet });
    setTimeout(() => ac.abort(), 20);
    expect(await p).toBeNull();
  });
});

describe('gamma marketOutcome', () => {
  const outcome = (body: unknown) => marketOutcome(W5.slug, { fetch: fakeFetch(body).fn, ...quiet });

  it("marketOutcome '[\"1\",\"0\"]' with outcomes '[\"Up\",\"Down\"]' → 'UP' (real capture)", async () => {
    const f = fakeFetch(RESOLVED_UP);
    expect(await marketOutcome('btc-updown-5m-1797224400', { fetch: f.fn, ...quiet })).toBe('UP');
    expect(f.urls).toEqual(['https://gamma-api.polymarket.com/markets?slug=btc-updown-5m-1797224400&closed=true']);
  });

  it("'[\"0\",\"1\"]' → 'DOWN' (real capture)", async () => {
    expect(await marketOutcome('btc-updown-5m-1797227400', { fetch: fakeFetch(RESOLVED_DOWN).fn, ...quiet })).toBe('DOWN');
  });

  it('aligns prices to outcomes by name', async () => {
    const body = withMarket(RESOLVED_UP, { outcomes: '["Down", "Up"]', slug: W5.slug });
    expect(await outcome(body)).toBe('DOWN');
  });

  it("'[\"0.5\",\"0.5\"]' → 'VOID'", async () => {
    expect(await outcome(withMarket(RESOLVED_UP, { outcomePrices: '["0.5", "0.5"]', slug: W5.slug }))).toBe('VOID');
  });

  it('unresolved → null', async () => {
    expect(await outcome([])).toBeNull(); // still open: the closed=true query returns nothing
    expect(await outcome(withMarket(OPEN_5M, {}))).toBeNull(); // closed: false
    expect(await outcome(withMarket(RESOLVED_UP, { slug: W5.slug, outcomePrices: '["0.63", "0.37"]' }))).toBeNull();
    expect(await outcome(withMarket(RESOLVED_UP, { slug: W5.slug, resolutionStatus: 'pending' }))).toBeNull();
    expect(await outcome(withMarket(RESOLVED_UP, { slug: W5.slug, umaResolutionStatus: 'proposed' }))).toBeNull();
    expect(await outcome(withMarket(RESOLVED_UP, { slug: W5.slug, closed: false }))).toBeNull();
  });

  it('malformed payload → null, no throw', async () => {
    for (const body of [
      'nope',
      [{}],
      withMarket(RESOLVED_UP, { slug: W5.slug, outcomePrices: 'garbage' }),
      withMarket(RESOLVED_UP, { slug: W5.slug, outcomePrices: '["1"]' }),
      withMarket(RESOLVED_UP, { slug: W5.slug, outcomes: '["Yes", "No"]' }),
    ]) {
      expect(await outcome(body)).toBeNull();
    }
    expect(await marketOutcome(W5.slug, { fetch: fakeFetch(new Error('down')).fn, ...quiet })).toBeNull();
  });
});

describe('gamma eventPrices', () => {
  it('an open window: the official price to beat, no final price yet (real capture)', async () => {
    const f = fakeFetch(EVENT_OPEN);
    expect(await eventPrices('btc-updown-5m-1797301800', { fetch: f.fn, ...quiet })).toEqual({ priceToBeat: 45617.8759905655, finalPrice: null });
    // A unique parameter skips Gamma's ~5 min CDN cache, which would hide a newly published price.
    expect(f.urls).toHaveLength(1);
    expect(f.urls[0]).toMatch(/^https:\/\/gamma-api\.polymarket\.com\/events\?slug=btc-updown-5m-1797301800&_=\d+$/);
  });

  it('a settled window: both prices (real capture)', async () => {
    expect(await eventPrices('btc-updown-5m-1797301200', { fetch: fakeFetch(EVENT_SETTLED).fn, ...quiet }))
      .toEqual({ priceToBeat: 45440.496547377894, finalPrice: 45520.27096267316 });
  });

  it('nothing yet (no eventMetadata), another slug, an empty list, a bad price or a failure: nulls', async () => {
    const none = { priceToBeat: null, finalPrice: null };
    expect(await eventPrices('btc-updown-5m-1797302100', { fetch: fakeFetch(EVENT_PENDING).fn, ...quiet })).toEqual(none);
    expect(await eventPrices('btc-updown-5m-1', { fetch: fakeFetch(EVENT_OPEN).fn, ...quiet })).toEqual(none);
    expect(await eventPrices('btc-updown-5m-1', { fetch: fakeFetch([]).fn, ...quiet })).toEqual(none);
    const bad = [{ ...EVENT_OPEN[0], eventMetadata: { priceToBeat: -5 } }];
    expect(await eventPrices(EVENT_OPEN[0].slug, { fetch: fakeFetch(bad).fn, ...quiet })).toEqual(none);
    expect(await eventPrices(EVENT_OPEN[0].slug, { fetch: fakeFetch(new Error('down')).fn, ...quiet })).toEqual(none);
    expect(await eventPrices(EVENT_OPEN[0].slug, { fetch: fakeFetch({ status: 500 }).fn, ...quiet })).toEqual(none);
  });
});

describe('ClobBooks', () => {
  function makeBooks(fetchFn?: typeof fetch) {
    let t = 1_000_000;
    const books = new ClobBooks({ now: () => t, fetch: fetchFn ?? fakeFetch(new Error('no network')).fn, ...quiet });
    return { books, advance: (ms: number) => void (t += ms) };
  }

  it('reads the real book dump (an array of book events): best levels, asks ascending, bids descending', () => {
    const { books } = makeBooks();
    books.track([TOK_A, TOK_B]);
    expect(books.onMessage(BOOK_DUMP)).toBe('data');
    expect(books.bestAsk(TOK_A)).toBe(0.46);
    expect(books.bestBid(TOK_A)).toBe(0.45);
    expect(books.bestAsk(TOK_B)).toBe(0.55);
    expect(books.bestBid(TOK_B)).toBe(0.54);
    const asks = books.asks(TOK_A);
    const bids = books.bids(TOK_A);
    expect(asks[0]).toEqual([0.46, 31.84]);
    expect(bids[0]).toEqual([0.45, 79]);
    expect(asks.every((l, i) => i === 0 || l[0] > asks[i - 1]![0])).toBe(true);
    expect(bids.every((l, i) => i === 0 || l[0] < bids[i - 1]![0])).toBe(true);
  });

  it('ClobBooks applies book then price_change → bestAsk updated', () => {
    const { books } = makeBooks();
    books.track([TOK_A, TOK_B]);
    books.onMessage(BOOK_DUMP);
    // Real frame: TOK_A ask 0.94 851.07 → 701.07, TOK_B bid 0.06 → 701.07.
    expect(books.onMessage(PRICE_CHANGE)).toBe('data');
    expect(books.asks(TOK_A).find((l) => l[0] === 0.94)).toEqual([0.94, 701.07]);
    expect(books.bids(TOK_B).find((l) => l[0] === 0.06)).toEqual([0.06, 701.07]);

    const change = (price: string, size: string, side: 'BUY' | 'SELL') => ({
      event_type: 'price_change',
      market: PRICE_CHANGE.market,
      timestamp: '1797228330000',
      price_changes: [{ asset_id: TOK_A, price, size, side, hash: 'x', best_bid: '0', best_ask: '0' }],
    });
    books.onMessage(change('0.44', '12.5', 'SELL'));
    expect(books.bestAsk(TOK_A)).toBe(0.44);
    books.onMessage(change('0.44', '0', 'SELL')); // size 0 removes the level
    expect(books.bestAsk(TOK_A)).toBe(0.46);
    books.onMessage(change('0.45', '0', 'BUY'));
    expect(books.bestBid(TOK_A)).toBe(0.44);
  });

  it('ignores price_change before any book, and frames for untracked tokens', () => {
    const { books } = makeBooks();
    books.track([TOK_A]);
    books.onMessage(PRICE_CHANGE);
    expect(books.bestAsk(TOK_A)).toBeNull();
    books.onMessage(BOOK_DUMP);
    expect(books.bestAsk(TOK_B)).toBeNull(); // TOK_B is not tracked
    expect(books.asks(TOK_B)).toEqual([]);
  });

  it('track() replaces the tracked set and drops books for untracked tokens', () => {
    const { books } = makeBooks();
    books.track([TOK_A, TOK_B]);
    books.onMessage(BOOK_DUMP);
    books.track([TOK_B]);
    expect(books.bestAsk(TOK_A)).toBeNull();
    expect(books.bestAsk(TOK_B)).toBe(0.55);
    books.track([TOK_A, TOK_B]); // re-tracking does not resurrect the dropped book
    expect(books.bestAsk(TOK_A)).toBeNull();
  });

  it('returns null / [] when a side is empty', () => {
    const { books } = makeBooks();
    books.track([TOK_A]);
    books.onMessage({ ...BOOK_DUMP[1], asset_id: TOK_A, asks: [] });
    expect(books.bestAsk(TOK_A)).toBeNull();
    expect(books.asks(TOK_A)).toEqual([]);
    expect(books.bestBid(TOK_A)).toBe(0.45);
  });

  it('a book older than 10 s with no update reads as null', () => {
    const { books, advance } = makeBooks();
    books.track([TOK_A]);
    books.onMessage(BOOK_DUMP);
    advance(10_000);
    expect(books.bestAsk(TOK_A)).toBe(0.46);
    advance(1);
    expect(books.bestAsk(TOK_A)).toBeNull();
    expect(books.bestBid(TOK_A)).toBeNull();
    expect(books.asks(TOK_A)).toEqual([]);
  });

  it('falls back to REST /book after 5 s without a WS book, at most once per 5 s per token', async () => {
    const f = fakeFetch(REST_BOOK);
    const { books, advance } = makeBooks(f.fn);
    books.track([TOK_A]);
    await books.refreshStale();
    expect(f.urls).toHaveLength(0); // tracked just now
    advance(5_000);
    await books.refreshStale();
    expect(f.urls).toEqual([`https://clob.polymarket.com/book?token_id=${TOK_A}`]);
    expect(books.bestAsk(TOK_A)).toBe(0.46);
    expect(books.bestBid(TOK_A)).toBe(0.45);
    advance(4_000);
    await books.refreshStale();
    expect(f.urls).toHaveLength(1);
    advance(1_000);
    await books.refreshStale();
    expect(f.urls).toHaveLength(2);
  });

  it('does not poll REST while the WS book is live', async () => {
    const f = fakeFetch(REST_BOOK);
    const { books, advance } = makeBooks(f.fn);
    books.track([TOK_A, TOK_B]);
    for (let i = 0; i < 5; i++) {
      advance(2_000);
      books.onMessage(BOOK_DUMP);
      await books.refreshStale();
    }
    expect(f.urls).toHaveLength(0);
  });

  it('stale book + failed REST → null; REST never overwrites a newer WS book', async () => {
    const f = fakeFetch(new Error('timeout'));
    const { books, advance } = makeBooks(f.fn);
    books.track([TOK_A]);
    books.onMessage(BOOK_DUMP);
    advance(11_000);
    await books.refreshStale();
    expect(f.urls).toHaveLength(1);
    expect(books.bestAsk(TOK_A)).toBeNull();

    // An older REST snapshot (timestamp below the WS book's) must not replace it.
    const f2 = fakeFetch({ ...REST_BOOK, timestamp: '1797228000000', asks: [{ price: '0.30', size: '5' }] });
    const b2 = makeBooks(f2.fn);
    b2.books.track([TOK_A]);
    b2.books.onMessage(BOOK_DUMP);
    b2.advance(6_000);
    await b2.books.refreshStale();
    expect(f2.urls).toHaveLength(1);
    expect(b2.books.bestAsk(TOK_A)).toBe(0.46);
  });

  it('malformed payload → null, no throw', async () => {
    const { books } = makeBooks();
    books.track([TOK_A]);
    for (const m of [
      null,
      42,
      'PONG',
      { event_type: 'book' },
      { event_type: 'book', asset_id: TOK_A, timestamp: '1', bids: [{ price: 'x', size: '1' }], asks: [] },
      { event_type: 'book', asset_id: TOK_A, timestamp: '1', bids: [], asks: [{ price: '1.5', size: '1' }] },
      { event_type: 'price_change', price_changes: 'nope' },
      [{ junk: true }],
    ]) {
      expect(books.onMessage(m)).toBe('bad');
    }
    expect(books.bestAsk(TOK_A)).toBeNull();
    expect(books.onMessage({ event_type: 'last_trade_price', asset_id: TOK_A, price: '0.5' })).toBe('control');

    const f = fakeFetch({ garbage: true });
    const b2 = makeBooks(f.fn);
    b2.books.track([TOK_A]);
    b2.advance(5_000);
    await expect(b2.books.refreshStale()).resolves.toBeUndefined();
    expect(b2.books.bestAsk(TOK_A)).toBeNull();
  });
});

describe('ClobBooks over a local WebSocket', () => {
  let wss: WebSocketServer;
  let url: string;
  let received: string[];
  let server: WebSocket | null;
  let books: ClobBooks | null;

  beforeEach(async () => {
    wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
    await once(wss, 'listening');
    url = `ws://127.0.0.1:${(wss.address() as AddressInfo).port}`;
    received = [];
    server = null;
    books = null;
    wss.on('connection', (ws) => {
      server = ws;
      ws.on('message', (d) => {
        const s = d.toString();
        received.push(s);
        if (s === 'PING') ws.send('PONG');
      });
    });
  });

  afterEach(async () => {
    books?.stop();
    for (const c of wss.clients) c.terminate();
    await new Promise((r) => wss.close(r));
  });

  async function until(cond: () => boolean, ms = 3000): Promise<void> {
    const end = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > end) throw new Error('timed out');
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  it('subscribes, pings with text PING, re-subscribes on track() and reads pushed books', async () => {
    books = new ClobBooks({ wsUrl: url, pingMs: 20, fetch: fakeFetch(new Error('no')).fn, ...quiet });
    books.track([TOK_A]);
    books.start();
    await until(() => received.length >= 1);
    expect(JSON.parse(received[0]!)).toEqual({ assets_ids: [TOK_A], type: 'market' });
    await until(() => received.includes('PING'));

    server!.send(JSON.stringify(BOOK_DUMP));
    await until(() => books!.bestAsk(TOK_A) !== null);
    expect(books.bestAsk(TOK_A)).toBe(0.46);

    received.length = 0;
    books.track([TOK_B]);
    await until(() => received.filter((r) => r !== 'PING').length >= 2);
    const frames = received.filter((r) => r !== 'PING').map((r) => JSON.parse(r));
    expect(frames).toContainEqual({ assets_ids: [TOK_A], operation: 'unsubscribe' });
    expect(frames).toContainEqual({ assets_ids: [TOK_B], operation: 'subscribe' });
    expect(books.parseErrors).toBe(0); // PONG is a control frame
  });
});

describe('ChainlinkTwap', () => {
  function makeTwap() {
    let t = 1788886177000;
    const logs: string[] = [];
    const twap = new ChainlinkTwap({ now: () => t, log: (m) => logs.push(m) });
    return { twap, logs, advance: (ms: number) => void (t += ms) };
  }

  it('stores snapshot and update values by second (docs example frames)', () => {
    const { twap } = makeTwap();
    expect(twap.ingest(TWAP_SNAPSHOT)).toBe('data');
    expect(twap.ingest(TWAP_UPDATE)).toBe('data');
    expect(twap.valueAt(1788886057)).toBeCloseTo(78788.525642908795, 9);
    expect(twap.valueAt(1788886058)).toBeCloseTo(78788.786579938813, 9);
    expect(twap.valueAt(1788886177)).toBeCloseTo(78803.715261094101, 9);
  });

  it('valueAt falls back to the nearest sample within ±2 s, else null', () => {
    const { twap } = makeTwap();
    twap.ingest(TWAP_SNAPSHOT);
    expect(twap.valueAt(1788886060)).toBeCloseTo(78788.7866, 3); // 2 s after the …058 sample
    expect(twap.valueAt(1788886055)).toBeCloseTo(78788.5256, 3); // 2 s before …057
    expect(twap.valueAt(1788886061)).toBeNull();
    expect(twap.valueAt(1788886054)).toBeNull();
  });

  it('available only while messages arrived in the last 30 s', () => {
    const { twap, advance } = makeTwap();
    expect(twap.available).toBe(false);
    twap.ingest(TWAP_UPDATE);
    expect(twap.available).toBe(true);
    advance(30_000);
    expect(twap.available).toBe(true);
    advance(1);
    expect(twap.available).toBe(false);
  });

  it('keeps only the last 2 hours', () => {
    const { twap } = makeTwap();
    twap.ingest(TWAP_SNAPSHOT);
    expect(twap.valueAt(1788886055)).toBeCloseTo(78788.5256, 3); // via the …057 sample
    const later = structuredClone(TWAP_UPDATE);
    later.payload.timestamp = (1788886057 + 7201) * 1000;
    twap.ingest(later);
    expect(twap.valueAt(1788886055)).toBeNull(); // …057 pruned, …058 is 3 s away
    expect(twap.valueAt(1788886058)).toBeCloseTo(78788.7866, 3);
    expect(twap.valueAt(1788886057 + 7201)).toBeCloseTo(78803.7153, 3);
  });

  it('malformed payload → null, no throw', () => {
    const { twap } = makeTwap();
    for (const m of [
      null,
      'PONG',
      { channel: 'price.crypto.twap' },
      { ...TWAP_UPDATE, payload: { ...TWAP_UPDATE.payload, full_accuracy_value: 'abc', value: 'abc' } },
      { ...TWAP_UPDATE, payload: { ...TWAP_UPDATE.payload, timestamp: -5 } },
    ]) {
      expect(twap.ingest(m)).toBe('bad');
    }
    // other symbols / channels / acks are not data
    expect(twap.ingest({ ...TWAP_UPDATE, payload: { ...TWAP_UPDATE.payload, symbol: 'ethusd' } })).toBe('control');
    expect(twap.ingest({ op: 'error', code: 'auth_required', channel: 'price.crypto.twap', rid: 's1' })).toBe('control');
    expect(twap.ingest(RTDS_MOVED)).toBe('control');
    expect(twap.available).toBe(false);
    expect(twap.valueAt(1788886177)).toBeNull();
  });

  it('start() without PolyBolt credentials stays unavailable and says why', () => {
    const { twap, logs } = makeTwap();
    twap.start();
    expect(twap.available).toBe(false);
    expect(logs.join('\n')).toMatch(/PolyBolt/);
    twap.stop();
  });
});
