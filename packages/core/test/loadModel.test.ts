import { describe, expect, it, vi } from 'vitest';

// Simulate a checkout without models/*.json.
vi.mock('node:fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs')>()),
  readFileSync: () => {
    throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  },
}));

const { loadModel } = await import('../src/node');
const { FEATURE_NAMES } = await import('../src/model');

describe('loadModel without a model file', () => {
  it('falls back to V0', () => {
    const m = loadModel('5m');
    expect(m.version).toBe('v0-5m');
    expect(m.weights).toHaveLength(FEATURE_NAMES.length);
  });
});
