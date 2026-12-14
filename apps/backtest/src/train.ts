export interface TrainOptions {
  /** L2 penalty on the standardized weights (bias is not penalized). */
  l2: number;
  epochs: number;
  lr: number;
}

export const DEFAULT_TRAIN: TrainOptions = { l2: 1e-3, epochs: 400, lr: 0.5 };

/**
 * Logistic regression by full-batch gradient descent on standardized features. Loss: mean log loss
 * + l2/2·‖w‖². The scaling is folded back, so the returned weights apply to raw features.
 * Zero-variance features get weight 0.
 */
export function trainLogistic(
  X: ArrayLike<number>[],
  y: ArrayLike<number>,
  opts: TrainOptions,
): { weights: number[]; bias: number } {
  const n = X.length;
  const d = n ? X[0]!.length : 0;
  if (n === 0) return { weights: [], bias: 0 };

  const mean = new Float64Array(d);
  const sd = new Float64Array(d);
  for (const x of X) for (let j = 0; j < d; j++) mean[j]! += x[j]! / n;
  for (const x of X) for (let j = 0; j < d; j++) sd[j]! += (x[j]! - mean[j]!) ** 2 / n;
  const active: boolean[] = [];
  for (let j = 0; j < d; j++) {
    sd[j] = Math.sqrt(sd[j]!);
    active.push(sd[j]! > 1e-12);
  }
  // Standardize once into a flat row-major matrix.
  const Z = new Float64Array(n * d);
  for (let i = 0; i < n; i++) {
    const x = X[i]!;
    for (let j = 0; j < d; j++) Z[i * d + j] = active[j] ? (x[j]! - mean[j]!) / sd[j]! : 0;
  }

  const w = new Float64Array(d);
  let b = 0;
  const g = new Float64Array(d);
  for (let epoch = 0; epoch < opts.epochs; epoch++) {
    g.fill(0);
    let gb = 0;
    for (let i = 0; i < n; i++) {
      let z = b;
      const off = i * d;
      for (let j = 0; j < d; j++) z += w[j]! * Z[off + j]!;
      const err = 1 / (1 + Math.exp(-z)) - y[i]!;
      gb += err;
      for (let j = 0; j < d; j++) g[j]! += err * Z[off + j]!;
    }
    b -= (opts.lr * gb) / n;
    for (let j = 0; j < d; j++) w[j]! -= opts.lr * (g[j]! / n + opts.l2 * w[j]!);
  }

  const weights: number[] = [];
  let bias = b;
  for (let j = 0; j < d; j++) {
    const wj = active[j] ? w[j]! / sd[j]! : 0;
    weights.push(wj);
    bias -= wj * mean[j]!;
  }
  return { weights, bias };
}
