import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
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

/**
 * Downloads one daily zip into `{rawDir}/{market}/`, verifying it against the published
 * `.CHECKSUM` (sha256). Writes to `.part` first so a failed or mismatched download leaves nothing.
 * Returns 'skipped' when the zip is already present.
 */
export async function downloadDay(
  market: BinanceMarket,
  date: string,
  rawDir: string,
  fetchFn: typeof fetch = fetch,
): Promise<'downloaded' | 'skipped'> {
  const dest = rawZipPath(rawDir, market, date);
  if (existsSync(dest)) return 'skipped';
  mkdirSync(join(rawDir, market), { recursive: true });
  const url = aggTradesUrl(market, date);

  const cs = await fetchFn(`${url}.CHECKSUM`);
  if (!cs.ok) throw new Error(`${url}.CHECKSUM: HTTP ${cs.status}`);
  const expected = (await cs.text()).trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error(`${url}.CHECKSUM: unreadable checksum`);

  const res = await fetchFn(url);
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  const part = `${dest}.part`;
  const hash = createHash('sha256');
  try {
    const body = Readable.fromWeb(res.body as import('node:stream/web').ReadableStream<Uint8Array>);
    body.on('data', (chunk: Buffer) => hash.update(chunk));
    await pipeline(body, createWriteStream(part));
    const actual = hash.digest('hex');
    if (actual !== expected) throw new Error(`${url}: checksum mismatch (expected ${expected}, got ${actual})`);
    renameSync(part, dest);
  } catch (err) {
    rmSync(part, { force: true });
    throw err;
  }
  return 'downloaded';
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
