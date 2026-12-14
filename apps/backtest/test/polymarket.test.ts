import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { bucketPrice, gammaMarket, getJson, priceAt, priceHistory } from '../src/polymarket';
import { gammaItem, stubFetch } from './stubFetch';

const SLUG = 'btc-updown-5m-1797112800';

describe('gammaMarket', () => {
  it('reads token ids by outcome name and the settled outcome (closed=true lookup)', async () => {
    const f = stubFetch((u) => (u.searchParams.get('slug') === SLUG ? { body: [gammaItem(SLUG, 'DOWN', '7', '8')] } : undefined));
    expect(await gammaMarket(SLUG, { fetch: f })).toEqual({ upTokenId: '7', downTokenId: '8', outcome: 'DOWN' });
    expect(f.calls[0]).toBe(`https://gamma-api.polymarket.com/markets?slug=${SLUG}&closed=true`);
  });

  it('maps swapped outcome order, VOID and unresolved markets', async () => {
    const swapped = { ...gammaItem(SLUG, null), outcomes: JSON.stringify(['Down', 'Up']), outcomePrices: JSON.stringify(['0', '1']), closed: true };
    expect(await gammaMarket(SLUG, { fetch: stubFetch(() => ({ body: [swapped] })) })).toEqual({ upTokenId: '222', downTokenId: '111', outcome: 'UP' });
    expect((await gammaMarket(SLUG, { fetch: stubFetch(() => ({ body: [gammaItem(SLUG, 'VOID')] })) }))?.outcome).toBe('VOID');
    expect((await gammaMarket(SLUG, { fetch: stubFetch(() => ({ body: [gammaItem(SLUG, null)] })) }))?.outcome).toBeNull();
  });

  it('returns null when the market is not listed or the API fails', async () => {
    expect(await gammaMarket(SLUG, { fetch: stubFetch(() => ({ body: [] })) })).toBeNull();
    expect(await gammaMarket(SLUG, { fetch: stubFetch(() => ({ status: 500, body: {} })), retries: 0 })).toBeNull();
  });
});

describe('priceHistory', () => {
  it('calls the data-api v2 endpoint (the CLOB one is retired) and parses points', async () => {
    const f = stubFetch(() => ({
      body: {
        data: [
          { timestamp: 1797112740, price: 0.48, resolution_seconds: 60 },
          { timestamp: 1797112800, price: '0.405', resolution_seconds: 60 },
          { timestamp: 1797113100, price: 0.9995, resolution_seconds: 0 },
        ],
        pagination: { has_more: false },
      },
    }));
    const h = await priceHistory('111', 1797112740, 1797113160, { fetch: f });
    expect(h).toEqual([
      { t: 1797112740, p: 0.48, res: 60 },
      { t: 1797112800, p: 0.405, res: 60 },
      { t: 1797113100, p: 0.9995, res: 0 },
    ]);
    const u = new URL(f.calls[0]!);
    expect(u.origin + u.pathname).toBe('https://data-api.polymarket.com/v2/prices-history');
    expect(Object.fromEntries(u.searchParams)).toEqual({ tokenId: '111', start: '1797112740', end: '1797113160', bucketSeconds: '60' });
  });

  it('accepts millisecond timestamps and returns null on failure', async () => {
    const f = stubFetch(() => ({ body: { data: [{ timestamp: 1797112740000, price: '0.5', resolutionSeconds: 60 }] } }));
    expect(await priceHistory('1', 0, 1, { fetch: f })).toEqual([{ t: 1797112740, p: 0.5, res: 60 }]);
    expect(await priceHistory('1', 0, 1, { fetch: stubFetch(() => undefined), retries: 0 })).toBeNull();
  });
});

describe('priceHistory pagination', () => {
  it('follows pagination.has_more with the next cursor', async () => {
    const f = stubFetch((u) =>
      u.searchParams.get('cursor') === 'c2'
        ? { body: { data: [{ timestamp: 160, price: 0.6, resolution_seconds: 60 }], pagination: { has_more: false, next_cursor: null } } }
        : { body: { data: [{ timestamp: 100, price: 0.4, resolution_seconds: 60 }], pagination: { has_more: true, next_cursor: 'c2' } } },
    );
    expect(await priceHistory('1', 100, 300, { fetch: f })).toEqual([
      { t: 100, p: 0.4, res: 60 },
      { t: 160, p: 0.6, res: 60 },
    ]);
    expect(f.calls).toHaveLength(2);
    expect(new URL(f.calls[1]!).searchParams.get('cursor')).toBe('c2');
  });
});

describe('priceAt', () => {
  const h = [
    { t: 100, p: 0.4, res: 60 },
    { t: 160, p: 0.6, res: 60 },
  ];
  it('uses only observations whose window has closed by tSec (no lookahead)', () => {
    expect(priceAt(h, 159)).toBeNull();
    expect(priceAt(h, 160)).toBe(0.4);
    expect(priceAt(h, 219)).toBe(0.4);
    expect(priceAt(h, 220)).toBe(0.6);
  });
  it('caps the age at 60 s after the observation window closed (older → no price)', () => {
    expect(priceAt(h, 280)).toBe(0.6); // closed at 220, 60 s old
    expect(priceAt(h, 281)).toBeNull();
    expect(priceAt(h, 281, 120)).toBe(0.6);
  });
});

describe('bucketPrice', () => {
  it('returns the bucket containing t (pessimistic: may include later moves)', () => {
    const h = [
      { t: 100, p: 0.4, res: 60 },
      { t: 160, p: 0.6, res: 60 },
      { t: 300, p: 0.99, res: 0 },
    ];
    expect(bucketPrice(h, 99)).toBeNull();
    expect(bucketPrice(h, 100)).toBe(0.4);
    expect(bucketPrice(h, 159)).toBe(0.4);
    expect(bucketPrice(h, 165)).toBe(0.6);
    expect(bucketPrice(h, 230)).toBeNull(); // gap
    expect(bucketPrice(h, 300)).toBe(0.99); // exact tick
  });
});

describe('getJson', () => {
  let dir = '';
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }));

  it('retries a 429 and caches cacheable responses on disk', async () => {
    dir = mkdtempSync(join(tmpdir(), 'dexup-pm-'));
    let n = 0;
    const f = stubFetch(() => (++n === 1 ? { status: 429, body: {} } : { body: { ok: n } }));
    const deps = { fetch: f, cacheDir: dir, retryDelayMs: 1 };
    expect(await getJson('https://x.test/a?b=1', deps, true)).toEqual({ ok: 2 });
    expect(await getJson('https://x.test/a?b=1', deps, true)).toEqual({ ok: 2 });
    expect(f.calls).toHaveLength(2);
    // not cacheable (e.g. an unresolved market) → never written, fetched every time
    expect(await getJson('https://x.test/c', deps, () => false)).toEqual({ ok: 3 });
    expect(await getJson('https://x.test/c', deps, () => false)).toEqual({ ok: 4 });
    expect(f.calls).toHaveLength(4);
  });
});
