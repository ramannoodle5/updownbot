import { FEATURE_NAMES, type Grade, config } from '@dexup/core';
import { calibrationTable, reliabilityAscii } from './calibrate';
import { formatEdgeSim } from './edgeSim';
import { scoreRow } from './score';
import type { FoldResult, WalkForwardResult } from './walkForward';

const GRADES: Grade[] = ['A+', 'A', 'B', 'C', 'D'];
const SHOWN = new Set<Grade>(['A+', 'A', 'B']);

const pct = (v: number) => (Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : '–');

interface Scored {
  slug: string;
  pUp: number;
  grade: Grade;
  win: boolean;
  /** label: 1 = up */
  y: number;
}

/** Grade and hit of every test row (hit = the called direction matches the label). */
function scoreFold(f: FoldResult): Scored[] {
  return f.test.X.map((x, i) => {
    const s = scoreRow(f.spec, x);
    const y = f.test.y[i]!;
    return { slug: f.test.meta[i]!.slug, pUp: s.pUp, grade: s.grade, win: (s.pUp >= 0.5 ? 1 : 0) === y, y };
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

export function renderReport(r: WalkForwardResult): string {
  const out: string[] = [];
  const add = (...l: string[]) => out.push(...l);
  add(
    `# Walk-forward report: ${r.kind}`,
    '',
    `- Data: ${r.dates[0]} to ${r.dates[r.dates.length - 1]} (${r.dates.length} days), ${r.rows} samples every ${r.sampleEverySec} s inside [start+${config.earliestSec}, end−${config.cutoffSec[r.kind]}]`,
    `- Label: exchange twap60(end) ≥ twap60(start) (Binance futures bars). Features use only bars before the sample second.`,
    `- Folds: ${r.unit === 'day' ? 'daily' : 'monthly'}; train on all earlier ${r.unit}s, calibrate on the ${r.unit} before the test ${r.unit}.`,
    `- Training: logistic, l2 ${r.train.l2}, ${r.train.epochs} epochs, lr ${r.train.lr}; isotonic calibration.`,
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
    add('## Out-of-sample win rate by grade', '', '### Every sample', '', '| Grade | Samples | Win rate |', '|---|---|---|');
    for (const g of GRADES) {
      const s = scored.filter((x) => x.grade === g);
      add(`| ${g} | ${s.length} | ${pct(s.filter((x) => x.win).length / s.length)} |`);
    }
    add(`| All | ${scored.length} | ${pct(scored.filter((x) => x.win).length / scored.length)} |`, '');

    // First sample per window that reaches a shown grade = the call (grade gate only, no worth-it filter).
    const first = new Map<string, Scored | null>();
    for (const x of scored) {
      if (!first.has(x.slug)) first.set(x.slug, null);
      if (first.get(x.slug) === null && SHOWN.has(x.grade)) first.set(x.slug, x);
    }
    const calls = [...first.values()].filter((x): x is Scored => x !== null);
    add(
      '### One call per window (first sample reaching B or better; no price filter)',
      '',
      '| Grade | Calls | Win rate |',
      '|---|---|---|',
    );
    for (const g of ['A+', 'A', 'B'] as Grade[]) {
      const s = calls.filter((x) => x.grade === g);
      add(`| ${g} | ${s.length} | ${pct(s.filter((x) => x.win).length / s.length)} |`);
    }
    add(`| All | ${calls.length} | ${pct(calls.filter((x) => x.win).length / calls.length)} |`, '', `Windows: ${first.size}, with a call: ${calls.length}.`, '');

    const t = calibrationTable(scored.map((x) => x.pUp), scored.map((x) => x.y));
    add('## Calibration (deciles of calibrated P(up), out of sample)', '', '| Decile | P range | n | Mean P(up) | Up rate |', '|---|---|---|---|---|');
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
    `- Version \`${f.version}\`: weights fit on all ${r.rows} samples; isotonic map (${f.calib?.x.length ?? 0} knots) fit on cross-fitted predictions (each ${r.unit} predicted by a model trained without it).`,
    `- Bias ${f.bias.toFixed(4)}. Largest weights: ${top.map((t) => `${t.name} ${t.w.toFixed(3)}`).join(', ')}.`,
    '',
  );
  return out.join('\n');
}
