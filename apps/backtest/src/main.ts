import { existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import type { Bar, MarketKind } from '@dexup/core';
import { loadModel } from '@dexup/core/node';
import { buildDay, readBars } from './buildBars';
import { type Dataset, dateOf } from './dataset';
import { availableDates, loadDataset } from './datasetFiles';
import { type BinanceMarket, dateRange, download, rawZipPath } from './download';
import { edgeSim, formatEdgeSim } from './edgeSim';
import { PATHS } from './paths';
import { DEFAULT_TRAIN } from './train';
import { formatVerify, verifyLabels } from './verifyLabels';
import { type FoldUnit, overlapsTraining, walkForward } from './walkForward';

type Args = Record<string, string | true>;

function parseArgs(argv: string[]): Args {
  const out: Args = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) continue;
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      out[a.slice(2)] = next;
      i++;
    } else out[a.slice(2)] = true;
  }
  return out;
}

function str(args: Args, key: string, fallback?: string): string {
  const v = args[key];
  if (typeof v === 'string') return v;
  if (fallback !== undefined) return fallback;
  throw new Error(`missing --${key}`);
}

const yesterday = (): string => new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

async function cmdDownload(args: Args): Promise<void> {
  const markets = str(args, 'markets', 'futures,spot').split(',') as BinanceMarket[];
  await download({ from: str(args, 'from'), to: str(args, 'to', yesterday()), markets, rawDir: PATHS.raw });
}

async function cmdBars(args: Args): Promise<void> {
  for (const date of dateRange(str(args, 'from'), str(args, 'to', yesterday()))) {
    const futures = rawZipPath(PATHS.raw, 'futures', date);
    if (!existsSync(futures)) {
      console.log(`${date} no futures zip, skipped`);
      continue;
    }
    if (existsSync(join(PATHS.bars, `${date}.bin`)) && !args.force) {
      console.log(`${date} bars present`);
      continue;
    }
    const spotZip = rawZipPath(PATHS.raw, 'spot', date);
    const t0 = Date.now();
    const out = await buildDay(date, { futures, spot: existsSync(spotZip) ? spotZip : null }, PATHS.bars);
    console.log(`${date} -> ${out} (${((Date.now() - t0) / 1000).toFixed(1)} s${existsSync(spotZip) ? ', +spot' : ''})`);
  }
}

function kindOf(args: Args): MarketKind {
  const k = str(args, 'kind');
  if (k !== '5m' && k !== '15m') throw new Error('--kind must be 5m or 15m');
  return k;
}

const num = (args: Args, key: string, fallback: number): number => {
  const v = args[key];
  if (typeof v !== 'string') return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`--${key} must be a number`);
  return n;
};

/** Dates with bars inside --from/--to (default: every date with bars). */
function selectDates(args: Args): string[] {
  const all = availableDates(PATHS.bars);
  const from = str(args, 'from', all[0] ?? '');
  const to = str(args, 'to', all[all.length - 1] ?? '');
  const dates = all.filter((d) => d >= from && d <= to);
  if (!dates.length) throw new Error(`no bars between ${from} and ${to}; run download and bars first`);
  return dates;
}

/** --hours N: only windows starting in the last N hours of the selected data. */
function hoursRange(args: Args, dates: string[]): { fromSec?: number; toSec?: number } {
  const h = num(args, 'hours', 0);
  if (!h) return {};
  const end = Date.parse(`${dates[dates.length - 1]}T00:00:00Z`) / 1000 + 86_400;
  return { fromSec: end - h * 3600, toSec: end };
}

function* barDays(dates: string[]): Generator<Bar[]> {
  for (const d of dates) yield readBars(join(PATHS.bars, `${d}.bin`));
}

const workersOf = (args: Args) => num(args, 'workers', Math.max(1, availableParallelism() - 1));
const pmDeps = () => ({ cacheDir: join(PATHS.cache, 'polymarket'), concurrency: 6 });

async function cmdTrain(args: Args): Promise<void> {
  const kind = kindOf(args);
  const dates = selectDates(args);
  const step = num(args, 'step', 5);
  const t0 = Date.now();
  const ds = await loadDataset(kind, dates, step, { barsDir: PATHS.bars, cacheDir: PATHS.cache, workers: workersOf(args), rebuild: !!args.rebuild });
  console.log(`${kind}: ${ds.X.length} samples from ${dates.length} days (${((Date.now() - t0) / 1000).toFixed(0)} s)`);
  const unit = str(args, 'fold', 'month') as FoldUnit;
  if (unit !== 'month' && unit !== 'week' && unit !== 'day') throw new Error('--fold must be month, week or day');
  const lastFolds = num(args, 'last-folds', 0) || undefined;
  const { report, model, result } = await walkForward(kind, {
    ds,
    unit,
    lastFolds,
    sampleEverySec: step,
    train: { l2: num(args, 'l2', DEFAULT_TRAIN.l2), epochs: num(args, 'epochs', DEFAULT_TRAIN.epochs), lr: num(args, 'lr', DEFAULT_TRAIN.lr) },
    edge: args['no-edge'] ? null : pmDeps(),
    reportsDir: PATHS.reports,
    modelsDir: PATHS.models,
    runDate: new Date().toISOString().slice(0, 10),
  });
  const loaded = loadModel(kind);
  if (loaded.version !== result.final.version) throw new Error(`loadModel('${kind}') returned ${loaded.version}`);
  console.log(`report ${report}\nmodel  ${model} (loadModel('${kind}') OK: ${loaded.version})\ntotal ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}

async function cmdVerifyLabels(args: Args): Promise<void> {
  const kind = kindOf(args);
  const dates = selectDates(args);
  const r = await verifyLabels(kind, barDays(dates), { ...pmDeps(), ...hoursRange(args, dates) });
  console.log(formatVerify(r));
}

async function cmdEdgeSim(args: Args): Promise<void> {
  const kind = kindOf(args);
  const dates = selectDates(args);
  const { fromSec = -Infinity, toSec = Infinity } = hoursRange(args, dates);
  const step = num(args, 'step', 5);
  const need = dates.filter((d) => {
    const s = Date.parse(`${d}T00:00:00Z`) / 1000;
    return s + 86_400 > fromSec && s < toSec;
  });
  const all = await loadDataset(kind, need, step, { barsDir: PATHS.bars, cacheDir: PATHS.cache, workers: workersOf(args) });
  const keep = all.meta.map((m, i) => i).filter((i) => all.meta[i]!.tSec >= fromSec && all.meta[i]!.tSec < toSec);
  const ds: Dataset = { X: keep.map((i) => all.X[i]!), y: Uint8Array.from(keep, (i) => all.y[i]!), meta: keep.map((i) => all.meta[i]!) };
  const spec = loadModel(kind);
  const from = dateOf(ds.meta[0]?.tSec ?? 0);
  const to = dateOf(ds.meta.at(-1)?.tSec ?? 0);
  const inSample = overlapsTraining(spec, from, to);
  if (inSample && !args['allow-in-sample']) {
    throw new Error(`${from}..${to} overlaps the training range of ${spec.version} (${spec.trainFrom}..${spec.trainTo}); pass --allow-in-sample to run anyway (every output is labelled IN-SAMPLE)`);
  }
  const tag = inSample ? 'IN-SAMPLE: ' : '';
  console.log(`${tag}edgeSim ${kind} with model ${spec.version}: ${from}..${to} ${ds.meta.length} samples`);
  const r = await edgeSim(kind, ds, spec, pmDeps());
  console.log(formatEdgeSim(r, { inSample }));
  for (const c of r.calls) {
    console.log(
      `  ${tag}${c.slug} ${c.grade.padEnd(2)} ${c.direction.padEnd(4)} p ${c.p.toFixed(3)} +${c.secToPublish}s ask ${c.askAtPublish.toFixed(3)} entry ${c.entryOpt.toFixed(3)}/${c.entryPess.toFixed(3)} → ${c.outcome} pnl ${c.pnlOpt.toFixed(3)}/${c.pnlPess.toFixed(3)}`,
    );
  }
}

const COMMANDS: Record<string, (args: Args) => Promise<void>> = {
  download: cmdDownload,
  bars: cmdBars,
  train: cmdTrain,
  'verify-labels': cmdVerifyLabels,
  'edge-sim': cmdEdgeSim,
};

const [cmd, ...rest] = process.argv.slice(2);
const run = cmd ? COMMANDS[cmd] : undefined;
if (!run) {
  console.error(`usage: tsx src/main.ts <${Object.keys(COMMANDS).join('|')}> [--options]`);
  process.exit(2);
}
run(parseArgs(rest)).catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
