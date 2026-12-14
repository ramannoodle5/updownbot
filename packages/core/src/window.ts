import type { MarketKind, MarketWindow } from './types';

export function windowLenSec(kind: MarketKind): 300 | 900 {
  return kind === '5m' ? 300 : 900;
}

export function windowFor(kind: MarketKind, tsSec: number): MarketWindow {
  const len = windowLenSec(kind);
  const start = Math.floor(tsSec / len) * len;
  return { kind, start, end: start + len, slug: `btc-updown-${kind}-${start}` };
}
