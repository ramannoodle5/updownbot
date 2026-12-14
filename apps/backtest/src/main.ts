import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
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
import {
  type Metrics, NEAR_TIE_ROI, RESULT_HEADER, SHOWN, type Thresholds, type TuneWindow, distZByTimeLeft, fmtTable, metrics, prepareWindows,
  resultRows, sharedDefaults, simulate, tune,
} from './tune';
import { type FoldUnit, overlapsTraining, subset, trainAndCalibrate, walkForward } from './walkForward';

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

/**
 * Per-market thresholds, out of sample. A tuning model is trained on the days before --calib-from
 * and calibrated on [--calib-from, --valid-from); thresholds are chosen on [--valid-from,
 * --test-from) and only reported on the days from --test-from on (never used to choose).
 */
async function cmdTune(args: Args): Promise<void> {
  const kinds: MarketKind[] = str(args, 'kind', 'both') === 'both' ? ['5m', '15m'] : [kindOf(args)];
  const all = availableDates(PATHS.bars);
  const calibFrom = str(args, 'calib-from');
  const validFrom = str(args, 'valid-from');
  const testFrom = str(args, 'test-from');
  const to = str(args, 'to', all.at(-1));
  const split = {
    train: all.filter((d) => d < calibFrom),
    calib: all.filter((d) => d >= calibFrom && d < validFrom),
    valid: all.filter((d) => d >= validFrom && d < testFrom),
    test: all.filter((d) => d >= testFrom && d <= to),
  };
  for (const [k, v] of Object.entries(split)) if (!v.length) throw new Error(`no ${k} days`);
  const step = num(args, 'step', 5);
  const runDate = new Date().toISOString().slice(0, 10);
  const md: string[] = [
    `# Per-market thresholds (tune, ${runDate})`, '',
    `> Backtest ROI is an estimate, not a customer number. Real ROI comes from paper-mode fills.`, '',
    `Command: \`npm run -w @dexup/backtest tune -- --calib-from ${calibFrom} --valid-from ${validFrom} --test-from ${testFrom} --to ${to}\``, '',
    `- Tuning model: trained on ${split.train[0]}..${split.train.at(-1)}, isotonic calibration on ${split.calib[0]}..${split.calib.at(-1)}.`,
    `- Validation (thresholds chosen here): ${split.valid[0]}..${split.valid.at(-1)}. Test (reported only): ${split.test[0]}..${split.test.at(-1)}.`,
    '- Edge sim as `edge-sim`: ask = Polymarket 1-minute price + 0.01, entry 10 s after publish; ROI per $1 per call, pessimistic = the bucket containing the entry moment.',
    `- Choice: maximise the validation pessimistic ROI of the (B cutoff, minEdge) cell, smoothed over its grid neighbours, subject to ≥ 30 calls/week, B-or-better win rate ≥ 60%, and each grade's validation win rate inside its band (A+ ≥ 70%, A 64–70%, B 58–64%; each grade ≥ 10 calls). Cells within ${(NEAR_TIE_ROI * 100).toFixed(1)} points of the best smoothed ROI count as a tie and the one closest to the shared B cutoff and minEdge wins. A/A+ are then as close to the shared cutoffs as the bands allow (and win rates must rank A+ ≥ A ≥ B).`,
    '',
  ];
  const json: Record<string, unknown> = { runDate, split, kinds: {} };
  for (const kind of kinds) {
    const t0 = Date.now();
    const ds = await loadDataset(kind, [...split.train, ...split.calib, ...split.valid, ...split.test], step, {
      barsDir: PATHS.bars, cacheDir: PATHS.cache, workers: workersOf(args),
    });
    const spec = trainAndCalibrate(kind, subset(ds, split.train), subset(ds, split.calib), DEFAULT_TRAIN, `${kind}-tune-${calibFrom}`);
    const deps = pmDeps();
    const valid = await prepareWindows(kind, subset(ds, split.valid), spec, deps);
    const test = await prepareWindows(kind, subset(ds, split.test), spec, deps);
    const res = tune(kind, valid.windows);
    const before = sharedDefaults();
    const days = (w: TuneWindow[]) => new Set(w.map((x) => x.day)).size;
    const line = (label: string, w: TuneWindow[], th: Thresholds) => {
      const r = simulate(w, th);
      return { label, m: metrics(r.calls, days(w)), calls: r.calls, noEntry: r.noEntry };
    };
    const runs = [
      line('validation, before (shared)', valid.windows, before), line('validation, after', valid.windows, res.chosen),
      line('test, before (shared)', test.windows, before), line('test, after', test.windows, res.chosen),
    ];
    const fmtM = (m: Metrics) => `${m.n} calls (${m.perWeek.toFixed(0)}/week), win ${m.decided ? `${(m.win * 100).toFixed(1)}%` : '–'}, ROI pess ${(m.roiPess * 100).toFixed(1)}%`;
    console.log(`${kind}: ${valid.windows.length} validation windows (${valid.skipped} skipped), ${test.windows.length} test windows (${test.skipped} skipped); band mode ${res.bandMode}`);
    console.log(`  chosen: ${fmtTable(res.chosen.grades)}; minEdge ${res.chosen.minEdge}`);
    for (const r of runs) console.log(`  ${r.label.padEnd(28)} ${fmtM(r.m)}`);
    md.push(`## ${kind}`, '',
      `${valid.windows.length} validation windows over ${days(valid.windows)} days (${valid.skipped} skipped: not listed, unresolved or no price history); ${test.windows.length} test windows over ${days(test.windows)} days (${test.skipped} skipped).`, '',
      `- Before (shared): ${fmtTable(before.grades)}; minEdge ${before.minEdge}.`,
      `- After (${kind}): ${fmtTable(res.chosen.grades)}; minEdge ${res.chosen.minEdge}. Band check: **${res.bandMode}**${res.bandMode === 'strict' ? ' (every grade inside its band on validation)' : res.bandMode === 'lower' ? ' (no cell put every grade inside its band; band floors and grade order held)' : ' (nothing feasible: shared defaults kept)'}.`,
      res.candidate ? `- Chosen cell: validation ROI pess ${(res.candidate.m.roiPess * 100).toFixed(1)}% (smoothed ${(res.candidate.smoothRoi * 100).toFixed(1)}%), ${res.candidate.m.n} calls, win ${(res.candidate.m.win * 100).toFixed(1)}%.` : '',
      '', '| Run | Summary |', '|---|---|', ...runs.map((r) => `| ${r.label} | ${fmtM(r.m)}; ${r.noEntry} without an entry price |`), '');
    for (const r of runs) md.push(`### ${kind} ${r.label}`, '', ...RESULT_HEADER, ...resultRows(r.calls), '');
    md.push(`### ${kind}: top validation cells (B cutoff, minEdge)`, '', '| B minP | B agree | minEdge | Calls | Win | ROI pess | Smoothed |', '|---|---|---|---|---|---|---|',
      ...res.ranked.map((c) => `| ${c.bMinP.toFixed(2)} | ${c.bAgree} | ${c.minEdge.toFixed(2)} | ${c.m.n} | ${(c.m.win * 100).toFixed(1)}% | ${(c.m.roiPess * 100).toFixed(1)}% | ${(c.smoothRoi * 100).toFixed(1)}% |`), '');
    const dz = distZByTimeLeft(subset(ds, split.train));
    md.push(`### ${kind}: distZ horizon check (training days)`, '', 'One-feature logistic slope of the label on distZ per third of the time left; equal slopes mean the √(time left) scaling fits. Sign accuracy = how often sign(distZ) is the outcome.', '',
      '| Time left | Samples | Slope | Sign accuracy |', '|---|---|---|---|', ...dz.map((r) => `| ${r.label} | ${r.n} | ${r.slope.toFixed(3)} | ${(r.acc * 100).toFixed(1)}% |`), '');
    (json.kinds as Record<string, unknown>)[kind] = {
      chosen: res.chosen, bandMode: res.bandMode, before,
      runs: runs.map((r) => ({ label: r.label, ...r.m, noEntry: r.noEntry })),
      bandsValid: Object.fromEntries(SHOWN.map((s) => [s, res.bandsValid[s]])), distZ: dz,
      model: { version: spec.version, train: [split.train[0], split.train.at(-1)], calib: [split.calib[0], split.calib.at(-1)] },
    };
    console.log(`  ${kind} done in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  }
  mkdirSync(PATHS.reports, { recursive: true });
  const base = join(PATHS.reports, `tune-${runDate}`);
  writeFileSync(`${base}.md`, md.join('\n'));
  writeFileSync(`${base}.json`, `${JSON.stringify(json, null, 2)}\n`);
  console.log(`report ${base}.md\njson   ${base}.json`);
}

const COMMANDS: Record<string, (args: Args) => Promise<void>> = {
  tune: cmdTune,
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
