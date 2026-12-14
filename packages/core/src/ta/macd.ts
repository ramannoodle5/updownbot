import { ema } from './ema';

export function macd(x: number[], fast = 12, slow = 26, sig = 9): { macd: number[]; signal: number[]; hist: number[] } {
  const f = ema(x, fast);
  const s = ema(x, slow);
  const m = x.map((_, i) => f[i]! - s[i]!);
  const signal = ema(m, sig);
  const hist = m.map((v, i) => v - signal[i]!);
  return { macd: m, signal, hist };
}
