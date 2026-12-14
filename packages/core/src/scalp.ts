import type { ScalpRule } from './types';
import { takerFee } from './market';

export interface ScalpPos {
  rule: ScalpRule;
  callId: string;
  entry: number;
  entrySec: number;
  exit: number | null;
  exitSec: number | null;
  reason: 'tp' | 'sl' | 'time' | 'settle' | null;
}

const EPS = 1e-9;

export function openScalp(rule: ScalpRule, callId: string, entry: number, entrySec: number): ScalpPos {
  return { rule, callId, entry, entrySec, exit: null, exitSec: null, reason: null };
}

/** Advance one tick. Pure: returns the same object if closed or nothing happened. */
export function stepScalp(
  pos: ScalpPos,
  bid: number | null,
  nowSec: number,
  windowEnd: number,
  settledWin: boolean | null,
): ScalpPos {
  if (pos.exit !== null) return pos;
  const close = (exit: number, reason: NonNullable<ScalpPos['reason']>): ScalpPos => ({
    ...pos,
    exit,
    exitSec: nowSec,
    reason,
  });
  if (nowSec >= windowEnd) {
    return settledWin === null ? pos : close(settledWin ? 1 : 0, 'settle');
  }
  if (bid !== null) {
    if (bid >= pos.entry + pos.rule.tp - EPS) return close(bid, 'tp');
    if (bid <= pos.entry - pos.rule.sl + EPS) return close(bid, 'sl');
  }
  if (nowSec - pos.entrySec >= pos.rule.maxHoldSec && bid !== null) return close(bid, 'time');
  return pos;
}

export function scalpPnl(
  pos: ScalpPos,
  stakeUsd = 100,
  fee: (price: number) => number = takerFee,
): number {
  if (pos.exit === null) throw new Error('scalpPnl: position is still open');
  if (!(pos.entry > 0)) throw new Error('scalpPnl: entry must be > 0');
  const shares = stakeUsd / pos.entry;
  const exitFee = pos.reason === 'settle' ? 0 : fee(pos.exit) * shares;
  return shares * pos.exit - stakeUsd - fee(pos.entry) * shares - exitFee;
}
