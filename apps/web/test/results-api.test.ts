import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { callsToCsv } from '../src/lib/csv';
import { parseResultsQuery } from '../src/lib/resultsQuery';
import { toPublicCall } from '../src/lib/queries/public';
import { scalpResults } from '../src/lib/db/schema';
import { callRow, insertCalls } from './helpers/calls';

describe('parseResultsQuery', () => {
  it('keeps valid filters and drops junk', () => {
    const q = parseResultsQuery(new URLSearchParams('market=15m&grade=A%2B&model=v2&from=2027-01-01&to=2027-01-31&page=3'));
    expect(q.filters).toEqual({
      kind: '15m', grade: 'A+', model: 'v2',
      from: new Date('2027-01-01T00:00:00.000Z'), to: new Date('2027-01-31T23:59:59.999Z'),
    });
    expect(q.page).toBe(3);
    const junk = parseResultsQuery(new URLSearchParams('market=1h&grade=C&from=yesterday&page=-2&model='));
    expect(junk.filters).toEqual({});
    expect(junk.page).toBe(1);
  });

  it('accepts a plain record (page searchParams)', () => {
    expect(parseResultsQuery({ grade: 'B', market: ['5m', '15m'] }).filters).toEqual({ grade: 'B', kind: '5m' });
  });
});

describe('callsToCsv', () => {
  it('has a header and one line per call, with plain numbers', () => {
    const csv = callsToCsv([toPublicCall(callRow({
      id: 'c1', publishedAt: new Date('2027-01-15T14:05:00Z'), kind: '5m', direction: 'UP', grade: 'A+',
      p: 0.72, maxPrice: 0.64, askAtPublish: 0.54, entryFill: 0.55, outcome: 'WIN', pnlUsd: 81.82, reasons: ['a, "quoted"'],
    }))]);
    const [head, line, end] = csv.split('\r\n');
    expect(head).toBe('id,published_at,market,direction,grade,win_chance,worth_it_up_to,ask_at_publish,entry_fill,outcome,pnl_usd,model_version,slug');
    expect(line).toMatch(/^c1,2027-01-15T14:05:00\.000Z,5m,UP,A\+,0\.72,0\.64,0\.54,0\.55,WIN,81\.82,v1,btc-updown-5m-\d+$/);
    expect(end).toBe('');
  });

  it('escapes commas and quotes', () => {
    const csv = callsToCsv([toPublicCall(callRow({ id: 'x,"y"', modelVersion: 'v1' }))]);
    expect(csv.split('\r\n')[1]!.startsWith('"x,""y"""')).toBe(true);
  });
});

describe.skipIf(!process.env.DATABASE_URL)('results API (db)', () => {
  let ctx: Awaited<ReturnType<typeof import('./helpers/tempDb').createTempDb>>;
  beforeAll(async () => {
    ctx = await (await import('./helpers/tempDb')).createTempDb(process.env.DATABASE_URL!);
    await insertCalls(ctx.db, [
      callRow({ id: 'pub-win' }),
      callRow({ id: 'pub-loss', outcome: 'LOSS', pnlUsd: -100, grade: 'B' }),
      callRow({ id: 'paper', public: false }),
      callRow({ id: 'fresh', publishedAt: new Date(Date.now() - 60_000) }),
    ]);
    await ctx.db.insert(scalpResults).values({ calloutId: 'pub-win', ruleId: '5m-a', entry: 0.55, exit: 0.7, reason: 'TP', pnlUsd: 20 });
  });
  afterAll(() => ctx?.close());
  beforeEach(() => {
    vi.resetModules();
    vi.doMock('../src/lib/db/client', () => ({ getDb: () => ctx.db }));
  });
  afterEach(() => vi.doUnmock('../src/lib/db/client'));

  it('GET /api/results returns only public, delayed calls, with no votes or scalp data', async () => {
    const { GET } = await import('../src/app/api/results/route');
    const res = await GET(new Request('http://x/api/results'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.rows.map((r: { id: string }) => r.id).sort()).toEqual(['pub-loss', 'pub-win']);
    expect(body.total).toBe(2);
    expect(body.summary.all).toMatchObject({ n: 2, wins: 1, winRate: 50 });
    const text = JSON.stringify(body);
    expect(text).not.toMatch(/scalp|votes|"public"|5m-a/i);
    expect(text).not.toContain('paper');
    expect(text).not.toContain('fresh');
  });

  it('GET /api/results applies filters', async () => {
    const { GET } = await import('../src/app/api/results/route');
    const body = await (await GET(new Request('http://x/api/results?grade=B'))).json();
    expect(body.rows.map((r: { id: string }) => r.id)).toEqual(['pub-loss']);
  });

  it('GET /api/results/csv downloads the same public rows', async () => {
    const { GET } = await import('../src/app/api/results/csv/route');
    const res = await GET(new Request('http://x/api/results/csv'));
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('content-disposition')).toMatch(/attachment; filename="dexup-results/);
    const csv = await res.text();
    expect(csv).toContain('pub-win');
    expect(csv).not.toContain('paper');
    expect(csv).not.toContain('fresh');
  });
});
