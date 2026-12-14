import { type Hash, createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type BinanceMarket = 'futures' | 'spot';

const BASE = 'https://data.binance.vision/data';
const PATHS: Record<BinanceMarket, string> = {
  futures: 'futures/um/daily/aggTrades/BTCUSDT',
  spot: 'spot/daily/aggTrades/BTCUSDT',
};

export const zipName = (date: string): string => `BTCUSDT-aggTrades-${date}.zip`;

export function aggTradesUrl(market: BinanceMarket, date: string): string {
  return `${BASE}/${PATHS[market]}/${zipName(date)}`;
}

/** Path of a downloaded zip: `{rawDir}/{market}/BTCUSDT-aggTrades-YYYY-MM-DD.zip`. */
export const rawZipPath = (rawDir: string, market: BinanceMarket, date: string): string => join(rawDir, market, zipName(date));

/** Every UTC date from `from` to `to`, both inclusive (YYYY-MM-DD). */
export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  const end = Date.parse(`${to}T00:00:00Z`);
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= end; t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

export interface DownloadOptions {
  /** Retries after the first attempt (default 3). */
  retries?: number;
  /** Base backoff, doubled per retry (default 2000 ms). */
  retryDelayMs?: number;
  /** Timeout of the checksum request (default 30 s). */
  checksumTimeoutMs?: number;
  /** Timeout of the whole zip transfer (default 15 min). */
  zipTimeoutMs?: number;
}

class HttpError extends Error {
  constructor(
    msg: string,
    readonly retryable: boolean,
  ) {
    super(msg);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Hashes the bytes flowing through the pipeline. */
function hashing(hash: Hash): Transform {
  return new Transform({
    transform(chunk: Buffer, _enc, cb) {
      hash.update(chunk);
      cb(null, chunk);
    },
  });
}

/**
 * Downloads one daily zip into `{rawDir}/{market}/`, verifying it against the published
 * `.CHECKSUM` (sha256, computed by a Transform inside the write pipeline). Writes to `.part`
 * first so a failed or mismatched download leaves nothing. Every request has a timeout; network
 * errors, timeouts, 429/5xx and checksum mismatches are retried up to 3 times with backoff.
 * Returns 'skipped' when the zip is already present.
 */
export async function downloadDay(
  market: BinanceMarket,
  date: string,
  rawDir: string,
  fetchFn: typeof fetch = fetch,
  o: DownloadOptions = {},
): Promise<'downloaded' | 'skipped'> {
  const dest = rawZipPath(rawDir, market, date);
  if (existsSync(dest)) return 'skipped';
  mkdirSync(join(rawDir, market), { recursive: true });
  const retries = o.retries ?? 3;
  for (let attempt = 0; ; attempt++) {
    try {
      await attemptDownload(aggTradesUrl(market, date), dest, fetchFn, o);
      return 'downloaded';
    } catch (err) {
      const retryable = !(err instanceof HttpError) || err.retryable;
      if (!retryable || attempt >= retries) throw err;
      await sleep((o.retryDelayMs ?? 2000) * 2 ** attempt);
    }
  }
}

async function attemptDownload(url: string, dest: string, fetchFn: typeof fetch, o: DownloadOptions): Promise<void> {
  const fail = (what: string, status: number) => new HttpError(`${what}: HTTP ${status}`, status === 429 || status >= 500);
  const cs = await fetchFn(`${url}.CHECKSUM`, { signal: AbortSignal.timeout(o.checksumTimeoutMs ?? 30_000) });
  if (!cs.ok) throw fail(`${url}.CHECKSUM`, cs.status);
  const expected = (await cs.text()).trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  if (!/^[0-9a-f]{64}$/.test(expected)) throw new HttpError(`${url}.CHECKSUM: unreadable checksum`, false);

  const res = await fetchFn(url, { signal: AbortSignal.timeout(o.zipTimeoutMs ?? 15 * 60_000) });
  if (!res.ok) throw fail(url, res.status);
  // A 200 without a body is a dropped transfer: retry it.
  if (!res.body) throw new HttpError(`${url}: HTTP ${res.status} with no body`, true);
  const part = `${dest}.part`;
  const hash = createHash('sha256');
  try {
    const body = Readable.fromWeb(res.body as import('node:stream/web').ReadableStream<Uint8Array>);
    await pipeline(body, hashing(hash), createWriteStream(part));
    const actual = hash.digest('hex');
    if (actual !== expected) throw new Error(`${url}: checksum mismatch (expected ${expected}, got ${actual})`);
    renameSync(part, dest);
  } catch (err) {
    rmSync(part, { force: true });
    throw err;
  }
}

export async function download(opts: {
  from: string;
  to: string;
  markets: BinanceMarket[];
  rawDir: string;
  fetch?: typeof fetch;
  log?: (msg: string) => void;
}): Promise<void> {
  const log = opts.log ?? console.log;
  for (const date of dateRange(opts.from, opts.to)) {
    for (const m of opts.markets) {
      const r = await downloadDay(m, date, opts.rawDir, opts.fetch);
      log(`${date} ${m.padEnd(7)} ${r}`);
    }
  }
}
