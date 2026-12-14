import { dayHash } from '@dexup/core/node';
import { describe, expect, it } from 'vitest';
import type { CalloutRow } from '../src/db/repo.ts';
import {
  type DailyHashRow, type GithubClient, HASHED_FIELDS, dayFile, githubClient, hashRows, msUntilNextRun, startHashPublisher,
} from '../src/hashPublisher.ts';
import { calloutRow } from './fixtures/calloutRow.ts';

const at = (iso: string) => Date.parse(iso);

function setup(opts: { last: DailyHashRow | null; nowIso: string; github?: GithubClient | null }) {
  const days: Record<string, CalloutRow[]> = {
    '2026-12-14': [
      calloutRow({ id: 'b', outcome: 'WIN', resolvedAt: new Date(at('2026-12-14T10:00:00Z')), pnlUsd: 80 }),
      calloutRow({ id: 'a' }), // still pending at 00:05: included as published
    ],
  };
  const inserted: DailyHashRow[] = [];
  const urls: [string, string][] = [];
  const puts: [string, string, string][] = [];
  const logs: string[] = [];
  let last = opts.last;
  const stored: DailyHashRow[] = opts.last ? [opts.last] : [];
  const github: GithubClient | null =
    opts.github === undefined
      ? {
          putFile: async (path, content, message) => {
            puts.push([path, content, message]);
            return `https://github.com/o/r/blob/main/${path}`;
          },
        }
      : opts.github;
  const pub = startHashPublisher({
    lastDailyHash: async () => last,
    calloutsForDay: async (day) => days[day] ?? [],
    insertDailyHash: async (row) => {
      inserted.push(row);
      stored.push({ ...row });
      last = row;
    },
    unpublishedHashes: async () => stored.filter((r) => r.githubUrl === null),
    setDailyHashUrl: async (day, url) => {
      urls.push([day, url]);
      for (const r of stored) if (r.day === day) r.githubUrl = url;
      if (last?.day === day) last = { ...last, githubUrl: url };
    },
    github,
    nowMs: () => at(opts.nowIso),
    schedule: false,
    log: (m) => void logs.push(m),
  });
  return { pub, days, inserted, urls, puts, logs };
}

/** dayHash('GENESIS', hashRows([calloutRow()])); also reproduced independently with Python per HASHES.md. Must never change. */
const PINNED_HASH = '8904c81b8b78cede4035089767505a434dc512e5ddadfdfcbae384c92467e469';

const last13: DailyHashRow = { day: '2026-12-13', prevHash: 'h12', hash: 'h13', count: 1, githubUrl: 'u13' };

describe('hashPublisher', () => {
  it('chains prevHash from last day; GitHub client called with path hashes/2026-12-14.txt', async () => {
    const s = setup({ last: last13, nowIso: '2026-12-15T00:05:00Z' });
    await s.pub.publishDue();
    const rows = s.days['2026-12-14']!;
    const hash = dayHash('h13', hashRows(rows));
    expect(s.inserted).toEqual([{ day: '2026-12-14', prevHash: 'h13', hash, count: 2, githubUrl: null }]);
    expect(s.puts).toEqual([['hashes/2026-12-14.txt', dayFile(hash, 'h13', 2), 'DexUp daily hash 2026-12-14']]);
    expect(dayFile(hash, 'h13', 2)).toBe(`hash: ${hash}\nprev: h13\ncount: 2\n`);
    expect(s.urls).toEqual([['2026-12-14', 'https://github.com/o/r/blob/main/hashes/2026-12-14.txt']]);

    await s.pub.publishDue(); // idempotent
    expect(s.inserted).toHaveLength(1);
  });

  it('hashes exactly the documented field list, so schema changes cannot alter old hashes', () => {
    expect(HASHED_FIELDS).toEqual([
      'id', 'kind', 'slug', 'windowStart', 'windowEnd', 'publishedAt', 'direction', 'grade', 'p', 'agree', 'reasons',
      'askAtPublish', 'maxPrice', 'edge', 'priceToBeat', 'modelVersion', 'votes', 'public', 'entryFill', 'entryFillAt',
    ]);
    const row = calloutRow();
    expect(Object.keys(hashRows([row])[0]!).sort()).toEqual([...HASHED_FIELDS].sort());
    const withNewColumn = { ...row, someFutureColumn: 'x' } as CalloutRow;
    expect(dayHash('p', hashRows([withNewColumn]))).toBe(dayHash('p', hashRows([row])));
    // Pinned value: changing the field list or canonical form breaks this on purpose.
    expect(dayHash('GENESIS', hashRows([row]))).toBe(PINNED_HASH);
  });

  it('the hash covers calls as published, not their outcomes', () => {
    const pending = calloutRow();
    const settled = { ...pending, outcome: 'LOSS' as const, resolvedAt: new Date(), pnlUsd: -101 };
    expect(dayHash('p', hashRows([pending]))).toBe(dayHash('p', hashRows([settled])));
    const h = hashRows([pending])[0] as Record<string, unknown>;
    expect(h.publishedAt).toBeInstanceOf(Date);
    expect(h).not.toHaveProperty('outcome');
    expect(h).toHaveProperty('entryFill', 0.52);
  });

  it('first day starts from GENESIS; before 00:05 UTC nothing new is due', async () => {
    const early = setup({ last: last13, nowIso: '2026-12-15T00:04:59Z' });
    await early.pub.publishDue();
    expect(early.inserted).toEqual([]);

    const first = setup({ last: null, nowIso: '2026-12-15T09:00:00Z' });
    await first.pub.publishDue();
    expect(first.inserted.map((r) => [r.day, r.prevHash])).toEqual([['2026-12-14', 'GENESIS']]);
  });

  it('catches up missed days in order', async () => {
    const s = setup({ last: { ...last13, day: '2026-12-12' }, nowIso: '2026-12-15T00:06:00Z' });
    await s.pub.publishDue();
    expect(s.inserted.map((r) => [r.day, r.count])).toEqual([['2026-12-13', 0], ['2026-12-14', 2]]);
    expect(s.inserted[1]!.prevHash).toBe(s.inserted[0]!.hash);
  });

  it('retries the GitHub commit for every stored day without a URL, oldest first', async () => {
    const s = setup({ last: null, nowIso: '2026-12-15T00:05:00Z' });
    const orphan = (day: string): DailyHashRow => ({ day, prevHash: 'x', hash: `h-${day}`, count: 0, githubUrl: null });
    const extra = [orphan('2026-12-10'), orphan('2026-12-11')];
    const pub = startHashPublisher({
      lastDailyHash: async () => ({ ...orphan('2026-12-14'), githubUrl: 'u' }),
      calloutsForDay: async () => [],
      insertDailyHash: async () => {},
      unpublishedHashes: async () => extra,
      setDailyHashUrl: async (day, url) => void s.urls.push([day, url]),
      github: { putFile: async (path) => { s.puts.push([path, '', '']); return `https://x/${path}`; } },
      nowMs: () => at('2026-12-15T00:05:00Z'),
      schedule: false,
      log: () => {},
    });
    await pub.publishDue();
    expect(s.puts.map(([p]) => p)).toEqual(['hashes/2026-12-10.txt', 'hashes/2026-12-11.txt']);
    expect(s.urls.map(([d]) => d)).toEqual(['2026-12-10', '2026-12-11']);
  });

  it('without GitHub config the hash is stored in the DB only; a failed commit is retried next run', async () => {
    const off = setup({ last: last13, nowIso: '2026-12-15T00:05:00Z', github: null });
    await off.pub.publishDue();
    expect(off.inserted).toHaveLength(1);
    expect(off.urls).toEqual([]);
    expect(off.logs.some((l) => /DB only/.test(l))).toBe(true);

    let fail = true;
    const puts: string[] = [];
    const flaky = setup({
      last: last13,
      nowIso: '2026-12-15T00:05:00Z',
      github: {
        putFile: async (path) => {
          puts.push(path);
          if (fail) throw new Error('github 502');
          return 'https://x/' + path;
        },
      },
    });
    await flaky.pub.publishDue();
    expect(flaky.urls).toEqual([]);
    fail = false;
    await flaky.pub.publishDue();
    expect(flaky.inserted).toHaveLength(1);
    expect(puts).toEqual(['hashes/2026-12-14.txt', 'hashes/2026-12-14.txt']);
    expect(flaky.urls).toEqual([['2026-12-14', 'https://x/hashes/2026-12-14.txt']]);
  });

  it('next run is at 00:05 UTC', () => {
    expect(msUntilNextRun(at('2026-12-15T00:04:00Z'))).toBe(60_000);
    expect(msUntilNextRun(at('2026-12-15T00:05:00Z'))).toBe(86_400_000);
    expect(msUntilNextRun(at('2026-12-15T23:00:00Z'))).toBe(65 * 60_000);
  });
});

describe('githubClient', () => {
  it('PUTs base64 content to the contents API and returns html_url', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchStub = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      if (init.method === 'GET') return new Response('{"message":"Not Found"}', { status: 404 });
      return new Response(JSON.stringify({ content: { html_url: 'https://github.com/o/r/blob/main/hashes/2026-12-14.txt' } }), { status: 201 });
    }) as typeof fetch;
    const gh = githubClient({ token: 'tok', repo: 'o/r', fetch: fetchStub });
    const url = await gh.putFile('hashes/2026-12-14.txt', 'hash: x\n', 'msg');
    expect(url).toBe('https://github.com/o/r/blob/main/hashes/2026-12-14.txt');
    const put = calls.find((c) => c.init.method === 'PUT')!;
    expect(put.url).toBe('https://api.github.com/repos/o/r/contents/hashes/2026-12-14.txt');
    expect((put.init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(JSON.parse(put.init.body as string)).toEqual({ message: 'msg', content: Buffer.from('hash: x\n').toString('base64') });
  });

  it('an existing identical file is reused; a different one is an error', async () => {
    const existing = (content: string) =>
      (async (_url: string, init: RequestInit) => {
        if (init.method === 'GET') {
          return new Response(JSON.stringify({ content: Buffer.from(content).toString('base64'), sha: 's', html_url: 'https://h' }), { status: 200 });
        }
        throw new Error('no PUT expected');
      }) as typeof fetch;
    expect(await githubClient({ token: 't', repo: 'o/r', fetch: existing('same\n') }).putFile('p.txt', 'same\n', 'm')).toBe('https://h');
    await expect(githubClient({ token: 't', repo: 'o/r', fetch: existing('other\n') }).putFile('p.txt', 'same\n', 'm')).rejects.toThrow(/differs/);
  });
});
