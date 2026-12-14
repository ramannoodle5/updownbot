/**
 * Win-rate band of each shown grade (spec §5.4): what the grade means to a customer. Fixed for every
 * market; the per-market p cutoffs are tuned so each grade lands in its band, never the reverse.
 */
export const GRADE_BANDS = {
  'A+': [0.7, 1],
  A: [0.64, 0.7],
  B: [0.58, 0.64],
} as const satisfies Record<'A+' | 'A' | 'B', readonly [number, number]>;
