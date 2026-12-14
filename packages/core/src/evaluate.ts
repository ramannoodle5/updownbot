import config from './config';
import type { FeatureContext } from './indicators/context';
import { INDICATORS } from './indicators/registry';
import { buildFeatures, computeVotes, predictUp } from './model';
import type { ModelSpec } from './model';

export type Grade = 'A+' | 'A' | 'B' | 'C' | 'D';
export type Direction = 'UP' | 'DOWN';

export interface Evaluation {
  pUp: number;
  direction: Direction;
  p: number;
  agree: number;
  total: number;
  grade: Grade;
  reasons: string[];
  votes: Record<string, number>;
}

const GROUP_SIZE: Record<string, number> = {};
for (const i of INDICATORS) GROUP_SIZE[i.group] = (GROUP_SIZE[i.group] ?? 0) + 1;

/** Grade cutoffs for a market (per-market override, else the shared table). */
export function gradeRules(kind?: '5m' | '15m'): Record<'A+' | 'A' | 'B', { minP: number; minAgree: number }> {
  return (kind && config.gradesByKind[kind]) || config.grades;
}

export function gradeOf(p: number, agreeFrac: number, kind?: '5m' | '15m'): Grade {
  const g = gradeRules(kind);
  if (p >= g['A+'].minP && agreeFrac >= g['A+'].minAgree) return 'A+';
  if (p >= g.A.minP && agreeFrac >= g.A.minAgree) return 'A';
  if (p >= g.B.minP && agreeFrac >= g.B.minAgree) return 'B';
  return p < config.dCutoffP ? 'D' : 'C';
}

/** Per-indicator ranking weight: |own weight| + |group weight| / group size (V0 has only group weights). */
function rankWeights(spec: ModelSpec): Record<string, number> {
  const w = (name: string): number => {
    const i = spec.featureNames.indexOf(name);
    return i >= 0 ? Math.abs(spec.weights[i]!) : 0;
  };
  const out: Record<string, number> = {};
  for (const i of INDICATORS) out[i.id] = w(i.id) + w(`g_${i.group}`) / GROUP_SIZE[i.group]!;
  return out;
}

export function evaluate(ctx: FeatureContext, spec: ModelSpec): Evaluation {
  const votes = computeVotes(ctx);
  const pUp = predictUp(spec, buildFeatures(ctx, votes));
  const direction: Direction = pUp >= 0.5 ? 'UP' : 'DOWN';
  const p = Math.max(pUp, 1 - pUp);
  const sign = direction === 'UP' ? 1 : -1;
  const weights = rankWeights(spec);

  const agreeing = INDICATORS.filter((i) => votes[i.id]! * sign >= config.minVoteAbs);
  const agree = agreeing.length;
  const reasons = agreeing
    .map((i) => ({ i, score: weights[i.id]! * Math.abs(votes[i.id]!) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ i }) => (direction === 'UP' ? i.reasonUp : i.reasonDown));

  // Graded with the cutoffs of the window's own market (5m and 15m are tuned separately).
  const grade = gradeOf(p, agree / INDICATORS.length, ctx.window.kind);
  return { pUp, direction, p, agree, total: INDICATORS.length, grade, reasons, votes };
}
