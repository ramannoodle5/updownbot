import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KEEP_1M_SEC, KEEP_1S_SEC, PRUNE_EVERY_MS, startPruner } from '../src/pruner.ts';
import { MAX_BARS } from '../src/runner.ts';

describe('startPruner', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('keeps at least the bars the runner warms up from, and runs hourly', () => {
    expect(KEEP_1S_SEC).toBe(6 * 3600);
    expect(KEEP_1S_SEC).toBeGreaterThanOrEqual(MAX_BARS);
    expect(PRUNE_EVERY_MS).toBe(3_600_000);
  });

  it('keeps 25 h of 1m bars: the chart’s 24 h plus the 1 h the backfill re-checks', () => {
    expect(KEEP_1M_SEC).toBe(25 * 3600);
  });

  it('prunes 1m bars older than 25 h in the same hourly run, and a 1m failure does not stop the 1s prune', async () => {
    const now = 1_800_000_000;
    const log = vi.fn();
    const prune = vi.fn(async (_c: number) => {});
    const prune1m = vi.fn().mockRejectedValueOnce(new Error('locked')).mockResolvedValue(undefined);
    const p = startPruner({ prune, prune1m, nowSec: () => now, log });
    await vi.advanceTimersByTimeAsync(0);
    expect(prune).toHaveBeenLastCalledWith(now - KEEP_1S_SEC);
    expect(prune1m).toHaveBeenLastCalledWith(now - KEEP_1M_SEC);
    expect(log.mock.calls[0]![0]).toMatch(/bars_1m.*locked/);
    await vi.advanceTimersByTimeAsync(PRUNE_EVERY_MS);
    expect(prune1m).toHaveBeenCalledTimes(2);
    expect(prune).toHaveBeenCalledTimes(2);
    p.stop();
  });

  it('prunes once at start, then every hour, with cutoff = now - keep', async () => {
    let now = 1_800_000_000;
    const prune = vi.fn(async (_cutoff: number) => {});
    const p = startPruner({ prune, nowSec: () => now, log: () => {} });
    await vi.advanceTimersByTimeAsync(0);
    expect(prune).toHaveBeenCalledTimes(1);
    expect(prune).toHaveBeenLastCalledWith(now - KEEP_1S_SEC);

    now += 3600;
    await vi.advanceTimersByTimeAsync(PRUNE_EVERY_MS - 1);
    expect(prune).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(prune).toHaveBeenCalledTimes(2);
    expect(prune).toHaveBeenLastCalledWith(now - KEEP_1S_SEC);

    p.stop();
    await vi.advanceTimersByTimeAsync(PRUNE_EVERY_MS * 3);
    expect(prune).toHaveBeenCalledTimes(2);
  });

  it('logs a failure and keeps going (logs nothing on success)', async () => {
    const log = vi.fn();
    const prune = vi.fn().mockRejectedValueOnce(new Error('db down')).mockResolvedValue(undefined);
    const p = startPruner({ prune, nowSec: () => 1_800_000_000, log });
    await vi.advanceTimersByTimeAsync(0);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toMatch(/prune.*db down/);
    await vi.advanceTimersByTimeAsync(PRUNE_EVERY_MS);
    expect(prune).toHaveBeenCalledTimes(2);
    expect(log).toHaveBeenCalledTimes(1);
    p.stop();
  });

  it('skips a run while the previous prune is still in flight', async () => {
    let release!: () => void;
    const prune = vi.fn(() => new Promise<void>((r) => (release = r)));
    const p = startPruner({ prune, nowSec: () => 1_800_000_000, log: () => {} });
    await vi.advanceTimersByTimeAsync(PRUNE_EVERY_MS);
    expect(prune).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(PRUNE_EVERY_MS);
    expect(prune).toHaveBeenCalledTimes(2);
    p.stop();
  });
});
