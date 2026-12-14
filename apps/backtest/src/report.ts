import { FEATURE_NAMES, type Grade, config } from '@dexup/core';
import { calibrationTable, reliabilityAscii } from './calibrate';
import { dateOf } from './dataset';
import { CAVEAT, formatEdgeSim } from './edgeSim';
import { scoreRow } from './score';
import { fmtRate } from './stats';
import type { FoldResult, WalkForwardResult } from './walkForward';

const GRADES: Grade[] = ['A+', 'A', 'B', 'C', 'D'];
const SHOWN = new Set<Grade>(['A+', 'A', 'B']);
const UNIT_ADJ = { day: 'daily', week: 'weekly', month: 'monthly' } as const;

const pct = (v: number) => (Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : '–');
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

interface Scored {
  slug: string;
  tSec: number;
  pUp: number;
  grade: Grade;
  win: boolean;
  /** label: 1 = up */
  y: number;
}

/** "N windows over M days" for a set of scored rows. */
const extent = (rows: Scored[]) =>
  `${plural(new Set(rows.map((x) => x.slug)).size, 'window')} over ${plural(new Set(rows.map((x) => dateOf(x.tSec))).size, 'day')}`;

/** Grade and hit of every test row (hit = the called direction matches the label). */
function scoreFold(f: FoldResult): Scored[] {
  return f.test.X.map((x, i) => {
    const s = scoreRow(f.spec, x);
    const y = f.test.y[i]!;
    const m = f.test.meta[i]!;
    return { slug: m.slug, tSec: m.tSec, pUp: s.pUp, grade: s.grade, win: (s.pUp >= 0.5 ? 1 : 0) === y, y };
  });
}

function foldStats(f: FoldResult): { logLoss: number; brier: number; acc: number } {
  let ll = 0;
  let br = 0;
  let acc = 0;
  f.pUp.forEach((p, i) => {
    const y = f.test.y[i]!;
    const q = Math.min(1 - 1e-6, Math.max(1e-6, p));
    ll -= y ? Math.log(q) : Math.log(1 - q);
    br += (p - y) ** 2;
    if ((p >= 0.5 ? 1 : 0) === y) acc++;
  });
  const n = f.pUp.length || 1;
  return { logLoss: ll / n, brier: br / n, acc: acc / n };
}

const rateRow = (name: string, rows: Scored[]) => `| ${name} | ${rows.length} | ${fmtRate(rows.filter((x) => x.win).length, rows.length)} |`;

export function renderReport(r: WalkForwardResult): string {
  const out: string[] = [];
  const add = (...l: string[]) => out.push(...l);
  const u = r.unit;
  add(
    `# Walk-forward report: ${r.kind}`,
    '',
    `> ${CAVEAT}`,
    '',
    `- Data: ${r.dates[0]} to ${r.dates[r.dates.length - 1]} (${plural(r.dates.length, 'day')}), ${r.rows} samples every ${r.sampleEverySec} s inside [start+${config.earliestSec}, end−${config.cutoffSec[r.kind]}]. Windows whose start or end TWAP span has fewer than 30 traded seconds are skipped.`,
    `- Label: exchange twap60(end) ≥ twap60(start) (Binance futures bars). Features use only bars before the sample second.`,
    `- Folds: ${UNIT_ADJ[u]}; for each test ${u}, train on every ${u} before the calibration ${u}, calibrate on the ${u} just before the test ${u}, then test.`,
    `- Training: logistic, l2 ${r.train.l2}, ${r.train.epochs} epochs, lr ${r.train.lr}; isotonic calibration on raw scores (blocks ≥ 200 samples and ≥ 20 windows, rates shrunk (k+1)/(n+2)); output clamped to [${config.pClamp.lo}, ${config.pClamp.hi}].`,
    `- Intervals: win rates carry a Wilson 95% interval. Samples within a window are strongly correlated, so per-sample intervals are too narrow.`,
    '',
    '## Folds',
    '',
  );
  if (!r.folds.length) add('No fold: fewer than three periods of data.', '');
  else {
    add('| Test | Train rows | Calib rows | Test rows | Log loss | Brier | Accuracy |', '|---|---|---|---|---|---|---|');
    for (const f of r.folds) {
      const s = foldStats(f);
      add(`| ${f.fold.test} | ${f.nTrain} | ${f.nCalib} | ${f.test.X.length} | ${s.logLoss.toFixed(4)} | ${s.brier.toFixed(4)} | ${pct(s.acc)} |`);
    }
    add('');

    const scored = r.folds.flatMap(scoreFold);
    add(
      '## Out-of-sample win rate by grade',
      '',
      '### Every sample (diagnostic only, not tradeable)',
      '',
      `${extent(scored)}. Every sample of a window is counted, so this overstates the evidence; it is not a trading result.`,
      '',
      '| Grade | Samples | Win rate (95% CI) |',
      '|---|---|---|',
    );
    for (const g of GRADES) add(rateRow(g, scored.filter((x) => x.grade === g)));
    add(rateRow('All', scored), '');

    // First sample per window that reaches a shown grade = the call (grade gate only, no worth-it filter).
    const first = new Map<string, Scored | null>();
    for (const x of scored) {
      if (!first.has(x.slug)) first.set(x.slug, null);
      if (first.get(x.slug) === null && SHOWN.has(x.grade)) first.set(x.slug, x);
    }
    const calls = [...first.values()].filter((x): x is Scored => x !== null);
    add(
      '### One call per window (first sample reaching B or better; no price filter; diagnostic only, not tradeable)',
      '',
      `${extent(scored)}; ${calls.length} with a call. No price or edge filter is applied: see the edge simulation for tradeable numbers.`,
      '',
      '| Grade | Calls | Win rate (95% CI) |',
      '|---|---|---|',
    );
    for (const g of ['A+', 'A', 'B'] as Grade[]) add(rateRow(g, calls.filter((x) => x.grade === g)));
    add(rateRow('All', calls), '');

    const t = calibrationTable(scored.map((x) => x.pUp), scored.map((x) => x.y));
    add(
      '## Calibration (deciles of calibrated P(up), out of sample)',
      '',
      `${extent(scored)}.`,
      '',
      '| Decile | P range | n | Mean P(up) | Up rate |',
      '|---|---|---|---|---|',
    );
    t.forEach((row, k) =>
      add(`| ${k + 1} | ${row.n ? `${row.lo.toFixed(3)}–${row.hi.toFixed(3)}` : '–'} | ${row.n} | ${row.n ? row.meanP.toFixed(3) : '–'} | ${row.n ? row.hitRate.toFixed(3) : '–'} |`),
    );
    add('', '```', reliabilityAscii(t), '```', '');
  }

  add('## Edge simulation (Polymarket price history + 0.01 as the ask)', '');
  add(r.edge ? formatEdgeSim(r.edge) : 'Not run.', '');

  const f = r.final;
  const top = f.weights
    .map((w, i) => ({ name: FEATURE_NAMES[i]!, w }))
    .sort((a, b) => Math.abs(b.w) - Math.abs(a.w))
    .slice(0, 10);
  add(
    '## Final model',
    '',
    `- Version \`${f.version}\`, trained on ${f.trainFrom} to ${f.trainTo}: weights fit on all ${r.rows} samples; isotonic map (${f.calib?.x.length ?? 0} knots) fit on cross-fitted predictions (each ${u} predicted by a model trained without it). Edge simulations over these dates are in-sample.`,
    `- Bias ${f.bias.toFixed(4)}. Largest weights: ${top.map((t) => `${t.name} ${t.w.toFixed(3)}`).join(', ')}.`,
    '',
  );
  return out.join('\n');
}
