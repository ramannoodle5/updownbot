import {
  type Direction,
  type Grade,
  type MarketKind,
  type ModelSpec,
  config,
  initWindow,
  stepWindow,
  takerFee,
  windowFor,
} from '@dexup/core';
import { type Dataset, dateOf } from './dataset';
import { type Outcome, type PmDeps, type PricePoint, bucketPrice, gammaMarket, mapLimit, priceAt, priceHistory } from './polymarket';
import { scoreRow, toEvaluation } from './score';
import { bootstrapMean, fmtRate, quantiles } from './stats';

/** Historical asks are approximated as the price-history price plus this (§7). */
export const ASK_SPREAD = 0.01;
export const CAVEAT = 'Backtest ROI is an estimate, not a customer number. Real ROI comes from paper-mode fills.';
const SHOWN = ['A+', 'A', 'B'] as const;
type Shown = (typeof SHOWN)[number];

export interface SimCall {
  slug: string;
  direction: Direction;
  grade: Grade;
  p: number;
  publishedSec: number;
  /** Seconds from window start to publish. */
  secToPublish: number;
  askAtPublish: number;
  /** Optimistic entry: last closed one-minute bucket at publish + 10 s, plus the spread. */
  entryOpt: number;
  /** Pessimistic entry: the bucket containing publish + 10 s (may include later moves), plus the spread. */
  entryPess: number;
  outcome: Outcome;
  /** Profit per $1 staked at each entry. */
  pnlOpt: number;
  pnlPess: number;
}

export interface EdgeSimResult {
  kind: MarketKind;
  windows: number;
  /** Distinct UTC dates of the simulated windows (skipped ones excluded). */
  days: string[];
  simulated: number;
  skippedNoMarket: number;
  skippedNoHistory: number;
  noCall: number;
  /** Calls dropped because no fresh entry price existed at publish + 10 s. */
  noEntry: number;
  /** Published A+/A/B calls (at most one per window). */
  calls: SimCall[];
}

const withSpread = (p: number | null): number | null => (p === null ? null : Math.min(0.99, p + ASK_SPREAD));
const ask = (hist: PricePoint[], t: number) => withSpread(priceAt(hist, t));

const pnlOf = (entry: number, outcome: Outcome, direction: Direction): number => {
  const cost = entry + takerFee(entry);
  return outcome === 'VOID' ? 0.5 / cost - 1 : outcome === direction ? 1 / cost - 1 : -1;
};

/**
 * Replays the callout state machine over the dataset's rows for windows with Polymarket price
 * history, using `price + 0.01` as the ask (prices older than 60 s count as missing). Each call
 * gets two entries 10 s after publish: optimistic (the last closed one-minute bucket) and
 * pessimistic (the bucket containing that moment). Outcomes are Polymarket's own.
 * Profit per $1: win → 1/(entry+fee) − 1, loss → −1, VOID (50/50) → 0.5/(entry+fee) − 1.
 * Windows not listed on Gamma, unresolved, or without history are skipped and counted.
 */
export async function edgeSim(
  kind: MarketKind,
  ds: Dataset,
  spec: ModelSpec,
  deps: PmDeps & { concurrency?: number } = {},
): Promise<EdgeSimResult> {
  const rowsBySlug = new Map<string, number[]>();
  ds.meta.forEach((m, i) => {
    const list = rowsBySlug.get(m.slug);
    if (list) list.push(i);
    else rowsBySlug.set(m.slug, [i]);
  });
  const r: EdgeSimResult = {
    kind,
    windows: rowsBySlug.size,
    days: [],
    simulated: 0,
    skippedNoMarket: 0,
    skippedNoHistory: 0,
    noCall: 0,
    noEntry: 0,
    calls: [],
  };

  const results = await mapLimit([...rowsBySlug.entries()], deps.concurrency ?? 4, async ([slug, rows]) => {
    const w = windowFor(kind, ds.meta[rows[0]!]!.tSec);
    const market = await gammaMarket(slug, deps);
    if (!market || market.outcome === null) return 'noMarket' as const;
    const [up, down] = await Promise.all([
      priceHistory(market.upTokenId, w.start - 120, w.end + 60, deps),
      priceHistory(market.downTokenId, w.start - 120, w.end + 60, deps),
    ]);
    if (!up?.length || !down?.length) return 'noHistory' as const;

    let state = initWindow(w);
    for (const i of rows) {
      const tSec = ds.meta[i]!.tSec;
      const step = stepWindow(
        state,
        {
          nowSec: tSec,
          feedsHealthy: true,
          priceToBeat: 0, // only recorded on the call; the label already fixes the strike
          eval: toEvaluation(scoreRow(spec, ds.X[i]!)),
          askUp: ask(up, tSec),
          askDown: ask(down, tSec),
          bidCalled: null,
        },
        spec.version,
        'grades', // the model graded A+/A/B: this simulator tunes the grade tables
      );
      state = step.state;
      const ev = step.events.find((e) => e.type === 'CALLOUT');
      if (ev?.type !== 'CALLOUT') continue;
      const c = ev.call;
      if (!(SHOWN as readonly Grade[]).includes(c.grade)) return 'noCall' as const;
      const hist = c.direction === 'UP' ? up : down;
      const at = c.publishedSec + config.entryDelaySec;
      const entryOpt = ask(hist, at);
      const entryPess = withSpread(bucketPrice(hist, at));
      if (entryOpt === null || entryPess === null) return 'noEntry' as const;
      const outcome = market.outcome;
      return {
        slug,
        direction: c.direction,
        grade: c.grade,
        p: c.p,
        publishedSec: c.publishedSec,
        secToPublish: c.publishedSec - w.start,
        askAtPublish: c.askAtPublish,
        entryOpt,
        entryPess,
        outcome,
        pnlOpt: pnlOf(entryOpt, outcome, c.direction),
        pnlPess: pnlOf(entryPess, outcome, c.direction),
      } satisfies SimCall;
    }
    return 'noCall' as const;
  });

  const entries = [...rowsBySlug.values()];
  const days = new Set<string>();
  for (const [i, x] of results.entries()) {
    if (x === 'noMarket') r.skippedNoMarket++;
    else if (x === 'noHistory') r.skippedNoHistory++;
    else {
      r.simulated++;
      days.add(dateOf(windowFor(kind, ds.meta[entries[i]![0]!]!.tSec).start));
      if (x === 'noCall') r.noCall++;
      else if (x === 'noEntry') r.noEntry++;
      else r.calls.push(x);
    }
  }
  r.days = [...days].sort();
  return r;
}

/** Concatenates per-fold results (folds test disjoint windows). */
export function mergeEdge(kind: MarketKind, list: EdgeSimResult[]): EdgeSimResult {
  const out: EdgeSimResult = { kind, windows: 0, days: [], simulated: 0, skippedNoMarket: 0, skippedNoHistory: 0, noCall: 0, noEntry: 0, calls: [] };
  for (const e of list) {
    for (const k of ['windows', 'simulated', 'skippedNoMarket', 'skippedNoHistory', 'noCall', 'noEntry'] as const) out[k] += e[k];
    out.days.push(...e.days);
    out.calls.push(...e.calls);
  }
  out.days = [...new Set(out.days)].sort();
  return out;
}

export interface GradeSummary {
  calls: number;
  wins: number;
  losses: number;
  voids: number;
  /** Mean profit per $1 staked, and its window-level bootstrap 90% interval. */
  roiOpt: number;
  roiPess: number;
  ciOpt: [number, number];
  ciPess: [number, number];
}

/** Per-grade and overall stats. Each call is its own window, so the bootstrap resamples windows. */
export function summarize(calls: SimCall[]): Record<Shown | 'All', GradeSummary> {
  const one = (list: SimCall[]): GradeSummary => {
    const opt = list.map((c) => c.pnlOpt);
    const pess = list.map((c) => c.pnlPess);
    const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN);
    return {
      calls: list.length,
      wins: list.filter((c) => c.outcome !== 'VOID' && c.outcome === c.direction).length,
      losses: list.filter((c) => c.outcome !== 'VOID' && c.outcome !== c.direction).length,
      voids: list.filter((c) => c.outcome === 'VOID').length,
      roiOpt: mean(opt),
      roiPess: mean(pess),
      ciOpt: bootstrapMean(opt, 1000, 0.9, 1),
      ciPess: bootstrapMean(pess, 1000, 0.9, 2),
    };
  };
  return {
    'A+': one(calls.filter((c) => c.grade === 'A+')),
    A: one(calls.filter((c) => c.grade === 'A')),
    B: one(calls.filter((c) => c.grade === 'B')),
    All: one(calls),
  };
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const roi = (v: number, ci: [number, number]) => (Number.isNaN(v) ? '–' : `${pct(v)} (${(ci[0] * 100).toFixed(1)} to ${pct(ci[1])})`);

/** Applies the IN-SAMPLE label to every line of a markdown block (table separators excepted). */
export function labelInSample(md: string): string {
  return md
    .split('\n')
    .map((l) => {
      if (!l.trim() || /^\|[-| ]+\|$/.test(l)) return l;
      if (l.startsWith('|')) return l.replace(/^\| /, '| IN-SAMPLE ');
      // Inside the blockquote marker, so the caveat stays a blockquote.
      if (l.startsWith('>')) return l.replace(/^>\s?/, '> IN-SAMPLE: ');
      return `IN-SAMPLE: ${l}`;
    })
    .join('\n');
}

export function formatEdgeSim(r: EdgeSimResult, o: { inSample?: boolean } = {}): string {
  const s = summarize(r.calls);
  const nDays = r.days.length;
  const tp = r.calls.map((c) => c.secToPublish);
  const [min, p25, med, p75, max] = quantiles(tp, [0, 0.25, 0.5, 0.75, 1]);
  const lines = [
    `> ${CAVEAT}`,
    '',
    `${r.windows} windows: simulated ${r.simulated} over ${nDays} ${nDays === 1 ? 'day' : 'days'} (${r.noCall} without an A+/A/B call, ${r.noEntry} calls without a fresh entry price). Skipped: ${r.skippedNoMarket} not listed or unresolved, ${r.skippedNoHistory} without price history.`,
    '',
    'Asks are the one-minute price + 0.01; a price more than 60 s past its bucket close counts as missing. Entry 10 s after publish: **ROI optimistic** uses the last closed bucket, **ROI pessimistic** the bucket containing that moment. Win rate: Wilson 95% interval (voids excluded). ROI: mean profit per $1 per call with a window-level bootstrap 90% interval (1000 resamples).',
    '',
    `| Grade | Calls | Win rate (95% CI) | Wins | Losses | Voids | ROI optimistic (90% CI) | ROI pessimistic (90% CI) |`,
    '|---|---|---|---|---|---|---|---|',
  ];
  for (const g of [...SHOWN, 'All'] as const) {
    const x = s[g];
    lines.push(`| ${g} | ${x.calls} | ${fmtRate(x.wins, x.wins + x.losses)} | ${x.wins} | ${x.losses} | ${x.voids} | ${roi(x.roiOpt, x.ciOpt)} | ${roi(x.roiPess, x.ciPess)} |`);
  }
  lines.push('');
  if (tp.length) {
    lines.push(`Time to publish (seconds after window start, n = ${tp.length}): min ${min} s, p25 ${p25} s, median ${med} s, p75 ${p75} s, max ${max} s.`, '');
    const bin = r.kind === '5m' ? 30 : 60;
    const counts = new Map<number, number>();
    for (const t of tp) counts.set(Math.floor(t / bin) * bin, (counts.get(Math.floor(t / bin) * bin) ?? 0) + 1);
    lines.push('| Published at | Calls | |', '|---|---|---|');
    for (const [k, n] of [...counts.entries()].sort((a, b) => a[0] - b[0])) {
      lines.push(`| ${k}–${k + bin - 1} s | ${n} | ${'#'.repeat(Math.max(1, Math.round((n / tp.length) * 40)))} |`);
    }
  } else {
    lines.push('Time to publish: no calls.');
  }
  const md = lines.join('\n');
  return o.inSample ? labelInSample(md) : md;
}
