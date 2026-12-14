import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Read-only Polymarket lookups for the backtest (outcomes and price history only; direction never
 * comes from here). Checked against the live APIs on 2026-12-14:
 * - Gamma `GET /markets?slug=…&closed=true` returns resolved markets; `outcomes`, `outcomePrices`
 *   and `clobTokenIds` are JSON-encoded strings.
 * - `GET https://clob.polymarket.com/prices-history` now answers "CLOB price history has been
 *   retired" and points to `GET https://data-api.polymarket.com/v2/prices-history`
 *   (`tokenId`, `start`, `end` [exclusive], `bucketSeconds` 60–86400). One-minute data is kept at
 *   least 7 days, five-minute at least 60 days.
 */
export const GAMMA_URL = 'https://gamma-api.polymarket.com';
export const PRICES_URL = 'https://data-api.polymarket.com/v2/prices-history';

export interface PmDeps {
  fetch?: typeof fetch;
  /** Directory for a JSON response cache; only responses judged immutable are written. */
  cacheDir?: string | null;
  retries?: number;
  retryDelayMs?: number;
  timeoutMs?: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * GET → parsed JSON, or null on failure. Retries 429/5xx/network errors with backoff. Reads the
 * cache first; writes it only when `cacheable(json)` says the answer can no longer change.
 */
export async function getJson(
  url: string,
  deps: PmDeps,
  cacheable: boolean | ((json: unknown) => boolean),
): Promise<unknown | null> {
  const file = deps.cacheDir ? join(deps.cacheDir, `${createHash('sha1').update(url).digest('hex')}.json`) : null;
  if (file && existsSync(file)) return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  const retries = deps.retries ?? 3;
  for (let attempt = 0; ; attempt++) {
    let retryable = true;
    try {
      const res = await (deps.fetch ?? fetch)(url, { signal: AbortSignal.timeout(deps.timeoutMs ?? 10_000) });
      if (res.ok) {
        const json = (await res.json()) as unknown;
        const keep = typeof cacheable === 'function' ? cacheable(json) : cacheable;
        if (file && keep) {
          mkdirSync(deps.cacheDir!, { recursive: true });
          writeFileSync(file, JSON.stringify(json));
        }
        return json;
      }
      retryable = res.status === 429 || res.status >= 500;
    } catch {
      // network error or timeout: retry
    }
    if (!retryable || attempt >= retries) return null;
    await sleep((deps.retryDelayMs ?? 500) * 2 ** attempt);
  }
}

export type Outcome = 'UP' | 'DOWN' | 'VOID';

export interface PmMarket {
  upTokenId: string;
  downTokenId: string;
  /** null while unresolved. */
  outcome: Outcome | null;
}

const strings = (v: unknown): string[] | null => {
  try {
    const a = typeof v === 'string' ? (JSON.parse(v) as unknown) : v;
    return Array.isArray(a) && a.every((s) => typeof s === 'string') ? (a as string[]) : null;
  } catch {
    return null;
  }
};

function parseMarket(item: Record<string, unknown>): PmMarket | null {
  const names = strings(item.outcomes)?.map((s) => s.trim().toLowerCase());
  const ids = strings(item.clobTokenIds);
  if (!names || !ids || names.length !== 2 || ids.length !== 2) return null;
  const up = names.indexOf('up');
  const down = names.indexOf('down');
  if (up < 0 || down < 0) return null;
  let outcome: Outcome | null = null;
  const prices = strings(item.outcomePrices)?.map(Number);
  if (item.closed === true && prices && prices.length === 2) {
    if (prices[up] === 1 && prices[down] === 0) outcome = 'UP';
    else if (prices[up] === 0 && prices[down] === 1) outcome = 'DOWN';
    else if (prices[up] === 0.5 && prices[down] === 0.5) outcome = 'VOID';
  }
  return { upTokenId: ids[up]!, downTokenId: ids[down]!, outcome };
}

const findSlug = (json: unknown, slug: string): Record<string, unknown> | null =>
  Array.isArray(json) ? ((json as Record<string, unknown>[]).find((m) => m?.slug === slug) ?? null) : null;

/** Tokens and settled outcome of a past window's market, or null if Gamma does not list it. */
export async function gammaMarket(slug: string, deps: PmDeps = {}): Promise<PmMarket | null> {
  const url = `${GAMMA_URL}/markets?slug=${encodeURIComponent(slug)}&closed=true`;
  const json = await getJson(url, deps, (j) => {
    const item = findSlug(j, slug);
    return item ? parseMarket(item)?.outcome != null : false;
  });
  const item = findSlug(json, slug);
  return item ? parseMarket(item) : null;
}

export interface PricePoint {
  /** observation time, unix seconds */
  t: number;
  p: number;
  /** observation window width in seconds (0 = exact tick) */
  res: number;
}

interface HistoryPage {
  data?: { timestamp?: unknown; price?: unknown; resolution_seconds?: unknown; resolutionSeconds?: unknown }[];
  pagination?: { has_more?: unknown; next_cursor?: unknown };
}

/** One-minute price history of a token over [startSec, endSec), following pagination; null on failure. */
export async function priceHistory(tokenId: string, startSec: number, endSec: number, deps: PmDeps = {}): Promise<PricePoint[] | null> {
  const out: PricePoint[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 50; page++) {
    const q = new URLSearchParams({ tokenId, start: String(startSec), end: String(endSec), bucketSeconds: '60' });
    if (cursor) q.set('cursor', cursor);
    const settled = (j: unknown) => endSec * 1000 < Date.now() - 3_600_000 && Array.isArray((j as HistoryPage)?.data);
    const json = (await getJson(`${PRICES_URL}?${q}`, deps, settled)) as HistoryPage | null;
    if (!json || !Array.isArray(json.data)) return null;
    for (const d of json.data) {
      const ts = Number(d.timestamp);
      const p = Number(d.price);
      const res = Number(d.resolution_seconds ?? d.resolutionSeconds ?? 60);
      if (!Number.isFinite(ts) || !Number.isFinite(p)) continue;
      out.push({ t: ts > 1e12 ? ts / 1000 : ts, p, res: Number.isFinite(res) ? res : 60 });
    }
    const next = json.pagination?.next_cursor;
    if (json.pagination?.has_more !== true || typeof next !== 'string' || !next) break;
    cursor = next;
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Maximum age of a price, measured from the close of its observation window (review ruling). */
export const MAX_PRICE_AGE_SEC = 60;

/**
 * Latest price known at `tSec` (the optimistic reading). An observation is only used once its
 * window has closed (t + res ≤ tSec): the API does not say where in the window the price was seen.
 * A price whose window closed more than `maxAgeSec` before tSec is stale → null.
 */
export function priceAt(hist: PricePoint[], tSec: number, maxAgeSec = MAX_PRICE_AGE_SEC): number | null {
  let out: PricePoint | null = null;
  for (const h of hist) if (h.t + h.res <= tSec) out = h;
  return out && tSec - (out.t + out.res) <= maxAgeSec ? out.p : null;
}

/**
 * Price of the bucket containing `tSec` (t ≤ tSec < t + res, or an exact tick at tSec): the
 * pessimistic reading, since the bucket may already include moves after tSec. null in a gap.
 */
export function bucketPrice(hist: PricePoint[], tSec: number): number | null {
  let out: number | null = null;
  for (const h of hist) if (h.t <= tSec && (tSec < h.t + h.res || (h.res === 0 && h.t === tSec))) out = h.p;
  return out;
}

/** Runs `fn` over `items` with at most `n` in flight, keeping order. */
export async function mapLimit<T, R>(items: T[], n: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
  return out;
}
