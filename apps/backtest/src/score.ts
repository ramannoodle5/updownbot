import { type Direction, type Evaluation, type Grade, INDICATORS, type ModelSpec, config, gradeOf, predictUp } from '@dexup/core';

export interface RowScore {
  pUp: number;
  direction: Direction;
  p: number;
  /** Indicators voting with the direction (|vote| ≥ minVoteAbs). */
  agree: number;
  grade: Grade;
}

const NV = INDICATORS.length; // FEATURE_NAMES starts with the indicator votes, in INDICATORS order

/** Core evaluate() from a stored feature row (same p, direction, agreement and grade, graded for spec.kind). */
export function scoreRow(spec: ModelSpec, x: ArrayLike<number>): RowScore {
  const pUp = predictUp(spec, Array.from(x));
  const direction: Direction = pUp >= 0.5 ? 'UP' : 'DOWN';
  const sign = direction === 'UP' ? 1 : -1;
  let agree = 0;
  for (let j = 0; j < NV; j++) if (x[j]! * sign >= config.minVoteAbs) agree++;
  const p = Math.max(pUp, 1 - pUp);
  return { pUp, direction, p, agree, grade: gradeOf(p, agree / NV, spec.kind) };
}

/** The Evaluation the state machine needs (reasons and votes are not stored, so left empty). */
export function toEvaluation(s: RowScore): Evaluation {
  return { ...s, total: NV, reasons: [], votes: {} };
}
