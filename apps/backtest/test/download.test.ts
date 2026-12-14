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
    await expect(downloadDay('futures', '2026-12-12', dir, stubFetch('0'.repeat(64), []))).rejects.toThrow(/checksum/i);
    expect(existsSync(join(dir, 'futures', 'BTCUSDT-aggTrades-2026-12-12.zip'))).toBe(false);
    expect(existsSync(join(dir, 'futures', 'BTCUSDT-aggTrades-2026-12-12.zip.part'))).toBe(false);
  });

  it('skips files already present without fetching', async () => {
    mkdirSync(join(dir, 'spot'), { recursive: true });
    writeFileSync(join(dir, 'spot', 'BTCUSDT-aggTrades-2026-12-12.zip'), bytes);
    const calls: string[] = [];
    expect(await downloadDay('spot', '2026-12-12', dir, stubFetch(sha, calls))).toBe('skipped');
    expect(calls).toHaveLength(0);
  });
});
