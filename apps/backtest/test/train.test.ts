import { describe, expect, it } from 'vitest';
import { trainLogistic } from '../src/train';

/** Deterministic PRNG (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const sigmoid = (z: number) => 1 / (1 + Math.exp(-z));

describe('trainLogistic', () => {
  it('recovers a known separable rule (y = x0 > 0)', () => {
    const r = rng(1);
    const X: Float64Array[] = [];
    const y: number[] = [];
    for (let i = 0; i < 2000; i++) {
      // x0 decides; x1 is noise on a very different scale; x2 is constant (zero variance).
      const row = Float64Array.from([r() * 2 - 1, (r() - 0.5) * 500, 3]);
      X.push(row);
      y.push(row[0]! > 0 ? 1 : 0);
    }
    const { weights, bias } = trainLogistic(X, Uint8Array.from(y), { l2: 1e-3, epochs: 300, lr: 0.5 });
    expect(weights).toHaveLength(3);
    expect(weights[0]).toBeGreaterThan(0);
    expect(Math.abs(weights[1]!)).toBeLessThan(Math.abs(weights[0]!) / 100);
    expect(weights[2]).toBe(0);
    const acc = X.filter((x, i) => (sigmoid(bias + weights.reduce((s, w, j) => s + w * x[j]!, 0)) >= 0.5 ? 1 : 0) === y[i]).length / X.length;
    expect(acc).toBeGreaterThan(0.95);
  });

  it('folds the standardization back into raw-scale weights', () => {
    const r = rng(7);
    const X: Float64Array[] = [];
    const y: number[] = [];
    for (let i = 0; i < 4000; i++) {
      const x0 = 100 + r() * 10; // mean 105, not centred
      X.push(Float64Array.from([x0]));
      y.push(r() < sigmoid(0.8 * (x0 - 105)) ? 1 : 0);
    }
    const { weights, bias } = trainLogistic(X, Uint8Array.from(y), { l2: 0, epochs: 2000, lr: 1 });
    expect(weights[0]).toBeGreaterThan(0.5);
    expect(weights[0]).toBeLessThan(1.1);
    // decision boundary near x0 = 105 on the raw scale
    expect(-bias / weights[0]!).toBeGreaterThan(104);
    expect(-bias / weights[0]!).toBeLessThan(106);
  });

  it('shrinks weights as l2 grows', () => {
    const r = rng(3);
    const X: Float64Array[] = [];
    const y: number[] = [];
    for (let i = 0; i < 1000; i++) {
      const x = Float64Array.from([r() * 2 - 1]);
      X.push(x);
      y.push(r() < sigmoid(2 * x[0]!) ? 1 : 0);
    }
    const lo = trainLogistic(X, Uint8Array.from(y), { l2: 0, epochs: 500, lr: 0.5 });
    const hi = trainLogistic(X, Uint8Array.from(y), { l2: 1, epochs: 500, lr: 0.5 });
    expect(Math.abs(hi.weights[0]!)).toBeLessThan(Math.abs(lo.weights[0]!));
  });
});
