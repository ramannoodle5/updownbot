import config from './config';
import type { FeatureContext, Group } from './indicators/context';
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
  total: 31;
  grade: Grade;
  reasons: string[];
  votes: Record<string, number>;
}

const MIN_VOTE = 0.1;
const V0_GROUP_WEIGHT: Record<Group, number> = { flow: 0.4, trend: 0.2, momentum: 0.2, vol: 0.2 };

export function gradeOf(p: number, agreeFrac: number): Grade {
  const g = config.grades;
  if (p >= g['A+'].minP && agreeFrac >= g['A+'].minAgree) return 'A+';
  if (p >= g.A.minP && agreeFrac >= g.A.minAgree) return 'A';
  if (p >= g.B.minP && agreeFrac >= g.B.minAgree) return 'B';
  return p < 0.52 ? 'D' : 'C';
}

/** Per-indicator ranking weight: V0 uses group weight / group size, trained specs use their own weights. */
function rankWeights(spec: ModelSpec): Record<string, number> {
  const w = (name: string): number => {
    const i = spec.featureNames.indexOf(name);
    return i >= 0 ? Math.abs(spec.weights[i]!) : 0;
  };
  const size: Record<string, number> = {};
  for (const i of INDICATORS) size[i.group] = (size[i.group] ?? 0) + 1;
  const isV0 = spec.calib === null && INDICATORS.every((i) => w(i.id) === 0);
  const out: Record<string, number> = {};
  for (const i of INDICATORS) {
    out[i.id] = isV0
      ? V0_GROUP_WEIGHT[i.group] / size[i.group]!
      : w(i.id) + w(`g_${i.group}`) / size[i.group]!;
  }
  return out;
}

export function evaluate(ctx: FeatureContext, spec: ModelSpec): Evaluation {
  const votes = computeVotes(ctx);
  const pUp = predictUp(spec, buildFeatures(ctx, votes));
  const direction: Direction = pUp >= 0.5 ? 'UP' : 'DOWN';
  const p = Math.max(pUp, 1 - pUp);
  const sign = direction === 'UP' ? 1 : -1;
  const weights = rankWeights(spec);

  const agreeing = INDICATORS.filter((i) => votes[i.id]! * sign >= MIN_VOTE);
  const agree = agreeing.length;
  const reasons = agreeing
    .map((i) => ({ i, score: weights[i.id]! * Math.abs(votes[i.id]!) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 3)
    .map(({ i }) => (direction === 'UP' ? i.reasonUp : i.reasonDown));

  return { pUp, direction, p, agree, total: 31, grade: gradeOf(p, agree / 31), reasons, votes };
}
