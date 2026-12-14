import { createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Readable } from 'node:stream';
import { BarAggregator, type Bar, type Trade, type Venue } from '@dexup/core';
import { parse } from 'csv-parse';
import yauzl from 'yauzl';

const VENUES: Venue[] = ['binance-fut', 'binance-spot', 'coinbase', 'bybit'];

/**
 * One Binance aggTrades CSV row → Trade, or null for the header row.
 * Futures: `agg_trade_id,price,quantity,first_trade_id,last_trade_id,transact_time,is_buyer_maker`
 * (header, ms, `true`). Spot: same first 7 columns plus `is_best_match`, no header, microseconds
 * since 2025, `True`. `is_buyer_maker` true means the buyer rested, so the TAKER sold.
 */
export function parseAggTradeRow(f: string[], venue: Venue): Trade | null {
  const price = Number(f[1]);
  if (!Number.isFinite(price)) return null;
  const raw = Number(f[5]);
  const tsMs = raw > 1e14 ? raw / 1000 : raw;
  return {
    venue,
    id: f[0]!,
    tsMs,
    price,
    size: Number(f[2]),
    side: f[6]!.trim().toLowerCase() === 'true' ? 'sell' : 'buy',
  };
}

/** The single CSV inside a Binance daily zip, as a stream. */
function openZipEntry(zipPath: string): Promise<Readable> {
  return new Promise((done, fail) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return fail(err ?? new Error(`cannot open ${zipPath}`));
      zip.on('error', fail);
      zip.on('entry', (entry: yauzl.Entry) => {
        if (!entry.fileName.endsWith('.csv')) return zip.readEntry();
        zip.openReadStream(entry, (e, stream) => (e || !stream ? fail(e ?? new Error('no stream')) : done(stream)));
      });
      zip.on('end', () => fail(new Error(`no .csv in ${zipPath}`)));
      zip.readEntry();
    });
  });
}

/**
 * Streams a Binance aggTrades file (`.csv` or the daily `.zip`) through BarAggregator and returns
 * the closed 1s bars from the first trade's second up to `endSec` (exclusive; default: last trade
 * second + 1). Seconds without trades are flat bars at the previous close.
 */
export async function buildDayBars(path: string, venue: Venue, opts: { endSec?: number } = {}): Promise<Bar[]> {
  const input = path.toLowerCase().endsWith('.zip') ? await openZipEntry(path) : createReadStream(path);
  const agg = new BarAggregator();
  const out: Bar[] = [];
  let lastSec: number | null = null;
  const parser = input.pipe(parse({ relax_column_count: true, skip_empty_lines: true }));
  for await (const row of parser as AsyncIterable<string[]>) {
    const t = parseAggTradeRow(row, venue);
    if (!t) continue;
    const sec = Math.floor(t.tsMs / 1000);
    // Close finished seconds as we go so the dedupe map stays small.
    if (lastSec !== null && sec > lastSec) for (const b of agg.closeUpTo(sec)) out.push(b);
    agg.add(t);
    lastSec = sec;
  }
  if (lastSec === null) return out;
  for (const b of agg.closeUpTo(opts.endSec ?? lastSec + 1)) out.push(b);
  if (agg.lateCount > 0) throw new Error(`${path}: ${agg.lateCount} out-of-order trades`);
  return out;
}

/**
 * Adds a second venue's volume, trade count and per-venue delta to the primary bars (same second).
 * Prices stay the primary venue's: labels and price features come from futures.
 */
export function mergeFlow(primary: Bar[], extra: Bar[]): Bar[] {
  const byT = new Map(extra.map((b) => [b.t, b]));
  return primary.map((p) => {
    const e = byT.get(p.t);
    if (!e) return p;
    const venueDelta = { ...p.venueDelta };
    for (const v of VENUES) venueDelta[v] += e.venueDelta[v];
    return {
      ...p,
      buyVol: p.buyVol + e.buyVol,
      sellVol: p.sellVol + e.sellVol,
      trades: p.trades + e.trades,
      bigBuyVol: p.bigBuyVol + e.bigBuyVol,
      bigSellVol: p.bigSellVol + e.bigSellVol,
      venueDelta,
    };
  });
}

/**
 * Builds `{barsDir}/YYYY-MM-DD.bin` from the futures zip (prices, labels) plus the spot zip's flow
 * when it was downloaded. Bars run from the first futures trade to the end of the UTC day.
 */
export async function buildDay(date: string, zips: { futures: string; spot: string | null }, barsDir: string): Promise<string> {
  const endSec = Date.parse(`${date}T00:00:00Z`) / 1000 + 86_400;
  let bars = await buildDayBars(zips.futures, 'binance-fut', { endSec });
  if (zips.spot) bars = mergeFlow(bars, await buildDayBars(zips.spot, 'binance-spot', { endSec }));
  const out = join(barsDir, `${date}.bin`);
  writeBars(out, bars);
  return out;
}

/* Bars file: Float64 little-endian. Header [MAGIC, VERSION, nrows, ncols], then one column after another. */
const MAGIC = 0x44584231; // "DXB1"
const VERSION = 1;
const SCALARS = ['t', 'o', 'h', 'l', 'c', 'buyVol', 'sellVol', 'trades', 'bigBuyVol', 'bigSellVol'] as const;
const NCOLS = SCALARS.length + VENUES.length;

export function writeBars(path: string, bars: Bar[]): void {
  const n = bars.length;
  const a = new Float64Array(4 + n * NCOLS);
  a.set([MAGIC, VERSION, n, NCOLS]);
  SCALARS.forEach((k, c) => {
    const off = 4 + c * n;
    for (let i = 0; i < n; i++) a[off + i] = bars[i]![k];
  });
  VENUES.forEach((v, j) => {
    const off = 4 + (SCALARS.length + j) * n;
    for (let i = 0; i < n; i++) a[off + i] = bars[i]!.venueDelta[v];
  });
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, new Uint8Array(a.buffer));
}

export function readBars(path: string): Bar[] {
  const buf = readFileSync(path);
  const a = new Float64Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  if (a[0] !== MAGIC || a[1] !== VERSION || a[3] !== NCOLS) throw new Error(`${path}: not a DXB1 bars file`);
  const n = a[2]!;
  const col = (c: number, i: number) => a[4 + c * n + i]!;
  const out: Bar[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const venueDelta = {} as Record<Venue, number>;
    VENUES.forEach((v, j) => (venueDelta[v] = col(SCALARS.length + j, i)));
    out[i] = {
      t: col(0, i), o: col(1, i), h: col(2, i), l: col(3, i), c: col(4, i),
      buyVol: col(5, i), sellVol: col(6, i), trades: col(7, i), bigBuyVol: col(8, i), bigSellVol: col(9, i),
      venueDelta,
    };
  }
  return out;
}
