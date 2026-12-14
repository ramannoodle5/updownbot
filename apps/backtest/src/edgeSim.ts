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
import type { Dataset } from './dataset';
import { type Outcome, type PmDeps, type PricePoint, gammaMarket, mapLimit, priceAt, priceHistory } from './polymarket';
import { scoreRow, toEvaluation } from './score';

/** Historical asks are approximated as the price-history price plus this (§7). */
export const ASK_SPREAD = 0.01;
const SHOWN: Grade[] = ['A+', 'A', 'B'];

export interface GradeStats {
  calls: number;
  wins: number;
  losses: number;
  voids: number;
  /** Sum over calls of profit per $1 staked. */
  pnl: number;
}

export interface SimCall {
  slug: string;
  direction: Direction;
  grade: Grade;
  p: number;
  publishedSec: number;
  askAtPublish: number;
  entry: number;
  outcome: Outcome;
  pnl: number;
}

export interface EdgeSimResult {
  kind: MarketKind;
  windows: number;
  simulated: number;
  skippedNoMarket: number;
  skippedNoHistory: number;
  noCall: number;
  byGrade: Record<'A+' | 'A' | 'B', GradeStats>;
  calls: SimCall[];
}

const ask = (hist: PricePoint[], t: number): number | null => {
  const p = priceAt(hist, t);
  return p === null ? null : Math.min(0.99, p + ASK_SPREAD);
};

/**
 * Replays the callout state machine over the dataset's rows for windows with Polymarket price
 * history, using `price + 0.01` as the ask. Entry = the ask 10 s after publish (the live entry is
 * a $100 fill from the book at that time; we only have prices). Outcomes are Polymarket's own.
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
    simulated: 0,
    skippedNoMarket: 0,
    skippedNoHistory: 0,
    noCall: 0,
    byGrade: { 'A+': empty(), A: empty(), B: empty() },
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
      );
      state = step.state;
      const ev = step.events.find((e) => e.type === 'CALLOUT');
      if (ev?.type !== 'CALLOUT') continue;
      const c = ev.call;
      const hist = c.direction === 'UP' ? up : down;
      const entry = ask(hist, c.publishedSec + config.entryDelaySec) ?? c.askAtPublish;
      const cost = entry + takerFee(entry);
      const outcome = market.outcome;
      const pnl = outcome === 'VOID' ? 0.5 / cost - 1 : outcome === c.direction ? 1 / cost - 1 : -1;
      return {
        slug,
        direction: c.direction,
        grade: c.grade,
        p: c.p,
        publishedSec: c.publishedSec,
        askAtPublish: c.askAtPublish,
        entry,
        outcome,
        pnl,
      } satisfies SimCall;
    }
    return 'noCall' as const;
  });

  for (const x of results) {
    if (x === 'noMarket') r.skippedNoMarket++;
    else if (x === 'noHistory') r.skippedNoHistory++;
    else {
      r.simulated++;
      if (x === 'noCall') r.noCall++;
      else if (SHOWN.includes(x.grade)) {
        const g = r.byGrade[x.grade as 'A+' | 'A' | 'B'];
        g.calls++;
        g.pnl += x.pnl;
        if (x.outcome === 'VOID') g.voids++;
        else if (x.outcome === x.direction) g.wins++;
        else g.losses++;
        r.calls.push(x);
      }
    }
  }
  return r;
}

function empty(): GradeStats {
  return { calls: 0, wins: 0, losses: 0, voids: 0, pnl: 0 };
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

export function formatEdgeSim(r: EdgeSimResult): string {
  const lines = [
    `Windows: ${r.windows}, simulated ${r.simulated} (${r.noCall} without a call). Skipped: ${r.skippedNoMarket} not listed or unresolved, ${r.skippedNoHistory} without price history.`,
    '',
    '| Grade | Calls | Win rate | Wins | Losses | Voids | ROI per call |',
    '|---|---|---|---|---|---|---|',
  ];
  const total = empty();
  for (const g of SHOWN) {
    const s = r.byGrade[g as 'A+' | 'A' | 'B'];
    for (const k of Object.keys(total) as (keyof GradeStats)[]) total[k] += s[k];
    lines.push(row(g, s));
  }
  lines.push(row('All', total));
  return lines.join('\n');

  function row(name: string, s: GradeStats): string {
    const decided = s.wins + s.losses;
    return `| ${name} | ${s.calls} | ${decided ? pct(s.wins / decided) : '–'} | ${s.wins} | ${s.losses} | ${s.voids} | ${s.calls ? pct(s.pnl / s.calls) : '–'} |`;
  }
}
