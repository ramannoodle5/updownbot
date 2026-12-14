import { barsCacheSec, candlesIn24h, createTtlCache, parseBarsQuery, type BarsHistory } from '../../../lib/bars';
import { getDb } from '../../../lib/db/client';
import { barsHistory } from '../../../lib/queries/market';

/** One full 24 h query per interval (4 keys) per cache period, however many viewers; limits are sliced from it. */
const cache = createTtlCache<BarsHistory>();

/**
 * Public BTC candles for the chart: `?interval=1m|5m|15m|1h&limit=n`, the last 24 h at most (limit
 * ≤ 1440). Built from the engine's stored 1m bars; no sign-in needed.
 */
export async function GET(request: Request): Promise<Response> {
  const q = parseBarsQuery(new URL(request.url).searchParams);
  if (!q) return Response.json({ error: 'interval must be 1m, 5m, 15m or 1h' }, { status: 400 });
  const db = getDb();
  if (!db) return Response.json({ error: 'database not configured' }, { status: 503 });
  const ttl = barsCacheSec(q.interval);
  try {
    const full = await cache.get(q.interval, ttl * 1000, () =>
      barsHistory(db, q.interval, candlesIn24h(q.interval), Math.floor(Date.now() / 1000)),
    );
    const data: BarsHistory = q.limit >= full.bars.length ? full : { ...full, bars: full.bars.slice(-q.limit) };
    return Response.json(data, { headers: { 'cache-control': `public, max-age=${ttl}, s-maxage=${ttl}` } });
  } catch (err) {
    console.error('api/bars: query failed', err);
    return Response.json({ error: 'bars unavailable' }, { status: 503 });
  }
}
