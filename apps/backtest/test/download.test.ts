import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aggTradesUrl, dateRange, downloadDay } from '../src/download';

const bytes = Buffer.from('PK fake zip bytes');
const sha = createHash('sha256').update(bytes).digest('hex');

function stubFetch(checksum: string, calls: string[]): typeof fetch {
  return (async (url: string | URL | Request) => {
    const u = String(url);
    calls.push(u);
    if (u.endsWith('.CHECKSUM')) return new Response(`${checksum}  BTCUSDT-aggTrades-2026-12-12.zip\n`);
    return new Response(bytes);
  }) as typeof fetch;
}

describe('download', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'dexup-dl-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('builds the binance.vision URLs', () => {
    expect(aggTradesUrl('futures', '2026-12-12')).toBe(
      'https://data.binance.vision/data/futures/um/daily/aggTrades/BTCUSDT/BTCUSDT-aggTrades-2026-12-12.zip',
    );
    expect(aggTradesUrl('spot', '2026-12-12')).toBe(
      'https://data.binance.vision/data/spot/daily/aggTrades/BTCUSDT/BTCUSDT-aggTrades-2026-12-12.zip',
    );
  });

  it('lists dates inclusively', () => {
    expect(dateRange('2026-11-29', '2026-12-02')).toEqual(['2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02']);
  });

  it('downloads, verifies the checksum and writes the zip', async () => {
    const calls: string[] = [];
    const r = await downloadDay('futures', '2026-12-12', dir, stubFetch(sha, calls));
    expect(r).toBe('downloaded');
    expect(readFileSync(join(dir, 'futures', 'BTCUSDT-aggTrades-2026-12-12.zip'))).toEqual(bytes);
    expect(calls).toHaveLength(2);
  });

  it('rejects a checksum mismatch and leaves no file behind', async () => {
    const calls: string[] = [];
    await expect(downloadDay('futures', '2026-12-12', dir, stubFetch('0'.repeat(64), calls), { retryDelayMs: 1 })).rejects.toThrow(/checksum/i);
    expect(calls).toHaveLength(8); // a mismatch may be a truncated transfer: retried 3 times
    expect(existsSync(join(dir, 'futures', 'BTCUSDT-aggTrades-2026-12-12.zip'))).toBe(false);
    expect(existsSync(join(dir, 'futures', 'BTCUSDT-aggTrades-2026-12-12.zip.part'))).toBe(false);
  });

  it('retries failed requests up to 3 times, with a timeout signal on every fetch', async () => {
    const calls: string[] = [];
    const signals: unknown[] = [];
    let zipTries = 0;
    const f = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push(String(url));
      signals.push(init?.signal);
      if (String(url).endsWith('.CHECKSUM')) return new Response(`${sha}  x.zip\n`);
      if (++zipTries < 3) return zipTries === 1 ? new Response('busy', { status: 503 }) : Promise.reject(new Error('socket hang up'));
      return new Response(bytes);
    }) as typeof fetch;
    expect(await downloadDay('futures', '2026-12-12', dir, f, { retryDelayMs: 1 })).toBe('downloaded');
    expect(zipTries).toBe(3);
    expect(signals.every((s) => s instanceof AbortSignal)).toBe(true);

    let n = 0;
    const down = (async () => {
      n++;
      return new Response('busy', { status: 503 });
    }) as typeof fetch;
    await expect(downloadDay('spot', '2026-12-12', dir, down, { retryDelayMs: 1 })).rejects.toThrow(/503/);
    expect(n).toBe(4); // first try + 3 retries
  });

  it('retries a 200 response that has no body (a dropped transfer, not a client error)', async () => {
    let zipTries = 0;
    const f = (async (url: string | URL | Request) => {
      if (String(url).endsWith('.CHECKSUM')) return new Response(`${sha}  x.zip\n`);
      return ++zipTries === 1 ? new Response(null, { status: 200 }) : new Response(bytes);
    }) as typeof fetch;
    expect(await downloadDay('futures', '2026-12-11', dir, f, { retryDelayMs: 1 })).toBe('downloaded');
    expect(zipTries).toBe(2);
  });

  it('skips files already present without fetching', async () => {
    mkdirSync(join(dir, 'spot'), { recursive: true });
    writeFileSync(join(dir, 'spot', 'BTCUSDT-aggTrades-2026-12-12.zip'), bytes);
    const calls: string[] = [];
    expect(await downloadDay('spot', '2026-12-12', dir, stubFetch(sha, calls))).toBe('skipped');
    expect(calls).toHaveLength(0);
  });
});
