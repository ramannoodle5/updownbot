import { BURST_LEVELS, burstLevel, type BurstLevel } from '@dexup/core';

/**
 * The 5m burst slider, kept in this browser: the smallest burst (in normal minutes) a 5m call must
 * have to be shown, sound or be pushed. The bot calls every burst of 1x or more; bigger bursts are
 * rarer and won more often on past windows (BURST_LEVELS).
 */
export const BURST_KEY = 'dexup.burst5m';
export const BURST_MIN = BURST_LEVELS[0]!.z;
export const BURST_MAX = BURST_LEVELS.at(-1)!.z;
export const BURST_STEP = 0.25;
export const DEFAULT_BURST = 1;

/** Stored value → a slider step (1 to 2.5 in 0.25s); anything unreadable is the default. */
export function parseBurst(raw: string | null): number {
  const v = Number(raw);
  if (raw === null || raw === '' || !Number.isFinite(v)) return DEFAULT_BURST;
  const snapped = Math.round(v / BURST_STEP) * BURST_STEP;
  return Math.min(BURST_MAX, Math.max(BURST_MIN, snapped));
}

/** Shown under this slider? Calls without a burst size (15m and model calls) always are. */
export function burstShown(burstZ: number | null | undefined, minBurst: number): boolean {
  return burstZ == null || burstZ + 1e-9 >= minBurst;
}

/** "1.5×" */
export const burstText = (z: number): string => `${Number(z.toFixed(2))}×`;

/** What the slider's setting did on past windows. */
export function levelFor(minBurst: number): BurstLevel {
  return burstLevel(minBurst);
}
