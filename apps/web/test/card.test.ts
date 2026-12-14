import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cardText } from '../src/lib/card';
import { callRow, insertCalls } from './helpers/calls';
import { toPublicCall } from '../src/lib/queries/public';

const ctx = { params: (id: string) => ({ params: Promise.resolve({ id }) }) };

function pngSize(buf: ArrayBuffer): { w: number; h: number } {
  const v = new DataView(buf);
  return { w: v.getUint32(16), h: v.getUint32(20) };
}

describe('cardText', () => {
  it('header names the market, not Polymarket; footer says not affiliated', () => {
    const t = cardText(toPublicCall(callRow({ kind: '15m' })));
    expect(t.header).toBe('Bitcoin Up or Down · 15-min');
    expect(t.header).not.toMatch(/polymarket/i);
    expect(t.affiliation).toBe('Not affiliated with Polymarket');
    expect(cardText(toPublicCall(callRow({ kind: '5m' }))).header).toBe('Bitcoin Up or Down · 5-min');
  });

  it('reads like the spec example', () => {
    const t = cardText(toPublicCall(callRow({ kind: '5m', direction: 'UP', grade: 'A+', entryFill: 0.55, outcome: 'WIN' })));
    expect(t.headline).toBe('BTC 5m · ▲ UP · A+');
    expect(t.result).toBe('Entry 55¢ → WIN ✅');
  });

  it('DOWN loss on 15m; entry falls back to the publish ask', () => {
    const t = cardText(toPublicCall(callRow({
      kind: '15m', direction: 'DOWN', grade: 'B', entryFill: null, askAtPublish: 0.47, outcome: 'LOSS', pnlUsd: -100,
    })));
    expect(t.headline).toBe('BTC 15m · ▼ DOWN · B');
    expect(t.result).toBe('Entry 47¢ → LOSS ❌');
  });
});

describe('GET /api/card/[id] (mocked data)', () => {
  let call: ReturnType<typeof toPublicCall> | null = null;
  beforeEach(() => {
    vi.resetModules();
    vi.doMock('../src/lib/db/client', () => ({ getDb: () => ({}) }));
    vi.doMock('../src/lib/queries/public', async (orig) => ({
      ...(await orig<typeof import('../src/lib/queries/public')>()),
      getPublicCall: async () => call,
    }));
  });
  afterEach(() => {
    vi.doUnmock('../src/lib/db/client');
    vi.doUnmock('../src/lib/queries/public');
  });

  it('card 404 for pending call', async () => {
    call = toPublicCall(callRow({ outcome: null, pnlUsd: null, resolvedAt: null }));
    const { GET } = await import('../src/app/api/card/[id]/route');
    expect((await GET(new Request('http://x/api/card/c'), ctx.params('c'))).status).toBe(404);
  });

  it('card 404 for non-public (the data layer hides it)', async () => {
    call = null;
    const { GET } = await import('../src/app/api/card/[id]/route');
    expect((await GET(new Request('http://x/api/card/c'), ctx.params('c'))).status).toBe(404);
  });

  it('card 200 image/png for settled public call', async () => {
    call = toPublicCall(callRow());
    const { GET } = await import('../src/app/api/card/[id]/route');
    const res = await GET(new Request('http://x/api/card/c'), ctx.params('c'));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    const buf = await res.arrayBuffer();
    expect(new Uint8Array(buf).slice(1, 4)).toEqual(new Uint8Array([0x50, 0x4e, 0x47])); // "PNG"
    expect(pngSize(buf)).toEqual({ w: 1200, h: 675 });
  }, 30_000);
});

describe.skipIf(!process.env.DATABASE_URL)('GET /api/card/[id] (db)', () => {
  let db: Awaited<ReturnType<typeof import('./helpers/tempDb').createTempDb>>;
  beforeAll(async () => {
    db = await (await import('./helpers/tempDb')).createTempDb(process.env.DATABASE_URL!);
    await insertCalls(db.db, [
      callRow({ id: 'settled' }),
      callRow({ id: 'pending', outcome: null, pnlUsd: null, resolvedAt: null }),
      callRow({ id: 'hidden', public: false }),
      callRow({ id: 'fresh', publishedAt: new Date(Date.now() - 60_000) }), // window still open
    ]);
  });
  afterAll(() => db?.close());
  beforeEach(() => {
    vi.resetModules();
    vi.doMock('../src/lib/db/client', () => ({ getDb: () => db.db }));
  });
  afterEach(() => vi.doUnmock('../src/lib/db/client'));

  it.each([
    ['settled', 200],
    ['pending', 404],
    ['hidden', 404],
    ['fresh', 404],
    ['nope', 404],
  ])('%s → %i', async (id, status) => {
    const { GET } = await import('../src/app/api/card/[id]/route');
    expect((await GET(new Request(`http://x/api/card/${id}`), ctx.params(id))).status).toBe(status);
  }, 30_000);
});
