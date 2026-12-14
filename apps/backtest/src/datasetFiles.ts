import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { FEATURE_NAMES, type MarketKind, windowFor } from '@dexup/core';
import { readBars } from './buildBars';
import { type Dataset, WARMUP_SEC, buildDataset, dateOf } from './dataset';

/** Dates (YYYY-MM-DD) that have a bars file, sorted. */
export function availableDates(barsDir: string): string[] {
  if (!existsSync(barsDir)) return [];
  return readdirSync(barsDir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.bin$/.test(f))
    .map((f) => f.slice(0, 10))
    .sort();
}

const prevDate = (d: string): string => new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/**
 * Rows for windows of one UTC day. The previous day's last WARMUP_SEC+60 s supply the warm-up;
 * without that file the first ~5 h of the day have no rows.
 */
export function buildDayRows(kind: MarketKind, date: string, step: number, barsDir: string): Dataset & { hadPrev: boolean } {
  const prevPath = join(barsDir, `${prevDate(date)}.bin`);
  const hadPrev = existsSync(prevPath);
  const days = [...(hadPrev ? [readBars(prevPath).slice(-(WARMUP_SEC + 60))] : []), readBars(join(barsDir, `${date}.bin`))];
  const ds = buildDataset(days, kind, step);
  const keep = ds.meta.map((m, i) => (dateOf(m.tSec) === date ? i : -1)).filter((i) => i >= 0);
  return { X: keep.map((i) => ds.X[i]!), y: Uint8Array.from(keep, (i) => ds.y[i]!), meta: keep.map((i) => ds.meta[i]!), hadPrev };
}

/* Day cache: Float64 [MAGIC, VERSION, n, d, hadPrev, tSec×n, y×n, X row-major n×d]. */
const MAGIC = 0x44585331; // "DXS1"
const VERSION = 1;

/** 12-hex hash of (relative path, content) pairs, order-independent. */
export function sourceHash(files: [string, string][]): string {
  const h = createHash('sha256');
  for (const [name, content] of [...files].sort((a, b) => (a[0] < b[0] ? -1 : 1))) h.update(`${name}\0${content}\0`);
  return h.digest('hex').slice(0, 12);
}

function tsFiles(dir: string, rel = ''): [string, string][] {
  const out: [string, string][] = [];
  for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...tsFiles(dir, r));
    else if (e.name.endsWith('.ts')) out.push([r, readFileSync(join(dir, r), 'utf8').replaceAll('\r\n', '\n')]);
  }
  return out;
}

/**
 * Feature version: a hash of every core source file plus the dataset builder. Any change to the
 * feature, label or sampling code gives a new cache directory, so stale rows are never reused.
 */
export const FEATURE_VERSION = sourceHash([
  ...tsFiles(fileURLToPath(new URL('../../../packages/core/src/', import.meta.url))).map(([n, c]): [string, string] => [`core/${n}`, c]),
  ['backtest/dataset.ts', readFileSync(fileURLToPath(new URL('./dataset.ts', import.meta.url)), 'utf8').replaceAll('\r\n', '\n')],
]);

export const cachePath = (cacheDir: string, kind: MarketKind, step: number, date: string): string =>
  join(cacheDir, 'dataset', `${kind}-s${step}-${FEATURE_VERSION}`, `${date}.bin`);

export function writeDayCache(path: string, ds: Dataset, hadPrev: boolean): void {
  const n = ds.X.length;
  const d = FEATURE_NAMES.length;
  const a = new Float64Array(5 + n * (2 + d));
  a.set([MAGIC, VERSION, n, d, hadPrev ? 1 : 0]);
  for (let i = 0; i < n; i++) {
    a[5 + i] = ds.meta[i]!.tSec;
    a[5 + n + i] = ds.y[i]!;
    a.set(ds.X[i]!, 5 + 2 * n + i * d);
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, new Uint8Array(a.buffer));
}

export function readDayCache(path: string, kind: MarketKind): (Dataset & { hadPrev: boolean }) | null {
  if (!existsSync(path)) return null;
  const buf = readFileSync(path);
  const a = new Float64Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  if (a[0] !== MAGIC || a[1] !== VERSION || a[3] !== FEATURE_NAMES.length) return null;
  const n = a[2]!;
  const d = a[3]!;
  const meta = Array.from({ length: n }, (_, i) => {
    const tSec = a[5 + i]!;
    return { slug: windowFor(kind, tSec).slug, tSec };
  });
  return {
    X: Array.from({ length: n }, (_, i) => a.slice(5 + 2 * n + i * d, 5 + 2 * n + (i + 1) * d)),
    y: Uint8Array.from(a.subarray(5 + n, 5 + 2 * n)),
    meta,
    hadPrev: a[4] === 1,
  };
}

export interface LoadOptions {
  barsDir: string;
  cacheDir: string;
  /** Parallel day builders (worker threads); 1 builds in-process. */
  workers: number;
  rebuild?: boolean;
  log?: (msg: string) => void;
}

/**
 * The dataset for `dates`, built per day (in parallel worker threads) and cached under
 * `{cacheDir}/dataset/{kind}-s{step}/`. A cached day is rebuilt when the previous day's bars
 * appeared since, or with `rebuild` (needed after feature code changes).
 */
export async function loadDataset(kind: MarketKind, dates: string[], step: number, o: LoadOptions): Promise<Dataset> {
  const log = o.log ?? console.log;
  const todo = dates.filter((date) => {
    if (o.rebuild) return true;
    const c = readDayCache(cachePath(o.cacheDir, kind, step, date), kind);
    return !c || (!c.hadPrev && existsSync(join(o.barsDir, `${prevDate(date)}.bin`)));
  });
  if (todo.length) {
    log(`building ${kind} rows for ${todo.length} day(s) with ${Math.min(o.workers, todo.length)} worker(s)…`);
    const t0 = Date.now();
    await runPool(todo, o.workers, async (date) => {
      const job = { kind, date, step, barsDir: o.barsDir, out: cachePath(o.cacheDir, kind, step, date) };
      if (o.workers <= 1) {
        const ds = buildDayRows(kind, date, step, o.barsDir);
        writeDayCache(job.out, ds, ds.hadPrev);
      } else await inWorker(job);
      log(`  ${kind} ${date} done (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
    });
  }
  const out: Dataset = { X: [], y: new Uint8Array(0), meta: [] };
  const ys: number[] = [];
  for (const date of dates) {
    const c = readDayCache(cachePath(o.cacheDir, kind, step, date), kind)!;
    out.X.push(...c.X);
    out.meta.push(...c.meta);
    ys.push(...c.y);
  }
  out.y = Uint8Array.from(ys);
  return out;
}

export interface DayJob {
  kind: MarketKind;
  date: string;
  step: number;
  barsDir: string;
  out: string;
}

function inWorker(job: DayJob): Promise<void> {
  return new Promise((done, fail) => {
    const w = new Worker(new URL('./datasetWorker.mjs', import.meta.url), { workerData: job });
    w.once('message', () => done());
    w.once('error', fail);
    w.once('exit', (code) => (code === 0 ? done() : fail(new Error(`worker for ${job.date} exited ${code}`))));
  });
}

async function runPool<T>(items: T[], n: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await fn(items[next++]!);
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
}
