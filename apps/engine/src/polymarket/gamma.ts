import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type MarketWindow, windowFor } from '@dexup/core';
import { z } from 'zod';

/**
 * Gamma market lookups for the BTC Up/Down markets, checked against docs.polymarket.com and the
 * live API on 2026-12-14.
 *
 * - Slugs are `btc-updown-5m-{start}` and `btc-updown-15m-{start}` (both confirmed live).
 * - `GET /markets?slug=` returns an array and, by default, only OPEN markets (`closed` defaults to
 *   false). Resolved markets need `&closed=true`.
 * - `outcomes`, `outcomePrices` and `clobTokenIds` are JSON-encoded strings.
 * - Up/Down markets resolve automatically from Chainlink's TWAP stream: once settled they show
 *   `closed: true`, `resolutionStatus: "resolved"`, `automaticallyResolved: true`, no
 *   `umaResolutionStatus`, and `outcomePrices` of `["1","0"]` / `["0","1"]`.
 */
export const GAMMA_URL = 'https://gamma-api.polymarket.com';

const TIMEOUT_MS = 5_000;
const CACHE_MAX = 500;

export interface MarketTokens {
  slug: string;
  upTokenId: string;
  downTokenId: string;
}

export type MarketResult = 'UP' | 'DOWN' | 'VOID';

export interface GammaDeps {
  fetch?: typeof fetch;
  log?: (msg: string) => void;
  signal?: AbortSignal;
}

/** A JSON-encoded string holding an array of strings, e.g. `"[\"Up\", \"Down\"]"`. */
const jsonStrings = z
  .string()
  .transform((s): unknown => {
    try {
      return JSON.parse(s);
    } catch {
      return undefined;
    }
  })
  .pipe(z.array(z.string()));

const MarketSchema = z.object({
  slug: z.string(),
  outcomes: jsonStrings,
  clobTokenIds: jsonStrings.pipe(z.array(z.string().regex(/^\d+$/))),
  outcomePrices: jsonStrings.optional(),
  closed: z.boolean().optional(),
  resolutionStatus: z.string().nullish(),
  umaResolutionStatus: z.string().nullish(),
});
type GammaMarket = z.infer<typeof MarketSchema>;

const cache = new Map<string, MarketTokens>();

export function clearMarketCache(): void {
  cache.clear();
}

/** Index of the "Up" and "Down" outcomes by name (case-insensitive), or null unless exactly one each. */
function upDownIndex(outcomes: string[]): { up: number; down: number } | null {
  if (outcomes.length !== 2) return null;
  const names = outcomes.map((o) => o.trim().toLowerCase());
  const up = names.indexOf('up');
  const down = names.indexOf('down');
  return up >= 0 && down >= 0 && up !== down ? { up, down } : null;
}

/** Fetches `url` and returns the market with exactly this slug, or null on any failure. */
async function fetchMarket(url: string, slug: string, deps: GammaDeps): Promise<GammaMarket | null> {
  const log = deps.log ?? ((m: string) => console.log(`[gamma] ${m}`));
  try {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const signal = deps.signal ? AbortSignal.any([timeout, deps.signal]) : timeout;
    const res = await (deps.fetch ?? fetch)(url, { signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const list = z.array(z.unknown()).safeParse(await res.json());
    if (!list.success) throw new Error('response is not an array');
    for (const item of list.data) {
      if ((item as { slug?: unknown } | null)?.slug !== slug) continue;
      const m = MarketSchema.safeParse(item);
      if (m.success) return m.data;
      throw new Error(`unexpected market shape: ${m.error.issues[0]?.path.join('.')} ${m.error.issues[0]?.message}`);
    }
    return null;
  } catch (err) {
    log(`${url}: ${(err as Error)?.message ?? String(err)}`);
    return null;
  }
}

/**
 * The Up/Down token ids for a window's market, or null if it is not listed yet (or anything about
 * the response is off). Never throws. Successful lookups are cached by slug.
 */
export async function findMarket(window: MarketWindow, deps: GammaDeps = {}): Promise<MarketTokens | null> {
  const hit = cache.get(window.slug);
  if (hit) return hit;
  const m = await fetchMarket(`${GAMMA_URL}/markets?slug=${encodeURIComponent(window.slug)}`, window.slug, deps);
  if (!m) return null;
  const idx = upDownIndex(m.outcomes);
  if (!idx || m.clobTokenIds.length !== 2) return null;
  const tokens = { slug: m.slug, upTokenId: m.clobTokenIds[idx.up]!, downTokenId: m.clobTokenIds[idx.down]! };
  if (tokens.upTokenId === tokens.downTokenId) return null;
  cache.set(window.slug, tokens);
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value!);
  return tokens;
}

export interface WaitOptions extends GammaDeps {
  intervalMs?: number;
  now?: () => number;
}

/** Calls findMarket every `intervalMs` (default 2 s) until found, the window ends, or `signal` aborts. */
export async function waitForMarket(window: MarketWindow, opts: WaitOptions = {}): Promise<MarketTokens | null> {
  const intervalMs = opts.intervalMs ?? 2_000;
  const now = opts.now ?? Date.now;
  for (;;) {
    if (opts.signal?.aborted || now() >= window.end * 1000) return null;
    const m = await findMarket(window, opts);
    if (m) return m;
    if (opts.signal?.aborted || now() >= window.end * 1000) return null;
    await sleep(intervalMs, opts.signal);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((done) => {
    const finish = () => {
      clearTimeout(t);
      signal?.removeEventListener('abort', finish);
      done();
    };
    const t = setTimeout(finish, ms);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

/**
 * The settled result, or null while unresolved (or on any failure). Resolved means: Gamma lists it
 * as closed, any resolution status it reports is "resolved", and `outcomePrices` aligned by name to
 * `outcomes` is exactly 1/0 (the winner) or 0.5/0.5 (VOID).
 */
export async function marketOutcome(slug: string, deps: GammaDeps = {}): Promise<MarketResult | null> {
  const m = await fetchMarket(`${GAMMA_URL}/markets?slug=${encodeURIComponent(slug)}&closed=true`, slug, deps);
  if (!m || m.closed !== true || !m.outcomePrices) return null;
  for (const status of [m.resolutionStatus, m.umaResolutionStatus]) {
    if (status != null && status.toLowerCase() !== 'resolved') return null;
  }
  const idx = upDownIndex(m.outcomes);
  if (!idx || m.outcomePrices.length !== 2) return null;
  const up = Number(m.outcomePrices[idx.up]);
  const down = Number(m.outcomePrices[idx.down]);
  if (up === 1 && down === 0) return 'UP';
  if (up === 0 && down === 1) return 'DOWN';
  if (up === 0.5 && down === 0.5) return 'VOID';
  return null;
}

/** Polymarket's own prices for one window: its price to beat and, once the window ended, its final price. */
export interface EventPrices {
  priceToBeat: number | null;
  finalPrice: number | null;
}

const finitePositive = z.number().finite().positive();
const EventSchema = z.object({
  slug: z.string(),
  eventMetadata: z.object({
    priceToBeat: finitePositive.optional(),
    finalPrice: finitePositive.optional(),
  }).passthrough().nullish(),
});

/**
 * The official price to beat and final price Polymarket shows for a window (`GET /events?slug=`,
 * `eventMetadata`). Both come from Chainlink's 60 s BTC/USD TWAP, which is what the market settles on.
 * The price to beat appears about 45 s after the window opens (it is the previous window's final
 * price); before that, or on any failure, the fields are null. Never throws.
 */
export async function eventPrices(slug: string, deps: GammaDeps = {}): Promise<EventPrices> {
  const none: EventPrices = { priceToBeat: null, finalPrice: null };
  const log = deps.log ?? ((m: string) => console.log(`[gamma] ${m}`));
  // Gamma's CDN serves a cached copy for up to ~5 min (header `age`), which predates the price to
  // beat for most of a 5m window; a unique query parameter skips that cache (checked 2026-12-15).
  const url = `${GAMMA_URL}/events?slug=${encodeURIComponent(slug)}&_=${Date.now()}`;
  try {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    const signal = deps.signal ? AbortSignal.any([timeout, deps.signal]) : timeout;
    const res = await (deps.fetch ?? fetch)(url, { signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const list = z.array(z.unknown()).safeParse(await res.json());
    if (!list.success) throw new Error('response is not an array');
    for (const item of list.data) {
      if ((item as { slug?: unknown } | null)?.slug !== slug) continue;
      const e = EventSchema.safeParse(item);
      if (!e.success) throw new Error(`unexpected event shape: ${e.error.issues[0]?.path.join('.')} ${e.error.issues[0]?.message}`);
      return { priceToBeat: e.data.eventMetadata?.priceToBeat ?? null, finalPrice: e.data.eventMetadata?.finalPrice ?? null };
    }
    return none;
  } catch (err) {
    log(`${url.replace(/&_=\d+$/, '')}: ${(err as Error)?.message ?? String(err)}`);
    return none;
  }
}

/** Manual smoke: current 5m/15m markets, their live best asks/bids for ~20 s, and the Chainlink TWAP. */
async function smoke(): Promise<void> {
  const { ClobBooks } = await import('./clob.ts');
  const { ChainlinkTwap } = await import('./rtds.ts');
  const nowSec = Math.floor(Date.now() / 1000);
  const windows = [windowFor('5m', nowSec), windowFor('15m', nowSec)];
  const markets = await Promise.all(windows.map((w) => findMarket(w)));
  windows.forEach((w, i) => {
    const m = markets[i];
    console.log(`${w.kind.padEnd(3)} ${w.slug}`);
    console.log(m ? `    up   ${m.upTokenId}\n    down ${m.downTokenId}` : '    not listed');
  });
  const found = markets.filter((m): m is MarketTokens => m !== null);
  const books = new ClobBooks();
  const twap = new ChainlinkTwap();
  books.track(found.flatMap((m) => [m.upTokenId, m.downTokenId]));
  books.start();
  twap.start();
  const fmt = (v: number | null) => (v === null ? '  -  ' : v.toFixed(3));
  let sawAsk = false;
  for (let s = 4; s <= 20; s += 4) {
    await new Promise((r) => setTimeout(r, 4_000));
    const parts = found.map((m) => {
      const [ua, ub, da, db] = [books.bestAsk(m.upTokenId), books.bestBid(m.upTokenId), books.bestAsk(m.downTokenId), books.bestBid(m.downTokenId)];
      if (ua !== null || da !== null) sawAsk = true;
      return `${m.slug.replace('btc-updown-', '')}  UP ask ${fmt(ua)} bid ${fmt(ub)} | DOWN ask ${fmt(da)} bid ${fmt(db)}`;
    });
    console.log(`t+${String(s).padStart(2)}s  ${parts.join('   ')}`);
  }
  const w5 = windows[0]!;
  console.log(
    twap.available
      ? `chainlink twap60 at ${w5.slug} start: ${twap.valueAt(w5.start) ?? 'n/a'}`
      : 'chainlink twap60: unavailable (runner falls back to exchange twap60, labelled est.)',
  );
  console.log(`clob parseErrors ${books.parseErrors}`);
  books.stop();
  twap.stop();
  process.exit(found.length === 2 && sawAsk ? 0 : 1);
}

const entry = process.argv[1];
const norm = (p: string) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
if (entry && norm(entry) === norm(fileURLToPath(import.meta.url)) && process.argv.includes('--smoke')) {
  void smoke();
}
