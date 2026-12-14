import 'server-only';
import { sql } from 'drizzle-orm';
import type { WebDb } from '../db/client';
import { INTERVAL_SEC, candlesIn24h, type BarsHistory, type HistoryInterval, type OHLCV } from '../bars';

export interface MiniBar {
  t: number;
  c: number;
}

/**
 * The last `limit` candles (at most 24 h) of BTC, built in Postgres from bars_1m: first open, max
 * high, min low, last close, summed taker buy/sell volume. Candles are aligned to UTC multiples of
 * the interval; the newest may still be forming. `through` is the end of the newest stored minute,
 * so the caller knows which live 1s bars to fold on top.
 */
export async function barsHistory(db: WebDb, interval: HistoryInterval, limit: number, nowSec: number): Promise<BarsHistory> {
  const sec = INTERVAL_SEC[interval];
  const n = Math.max(1, Math.min(limit, candlesIn24h(interval)));
  const since = (Math.floor(nowSec / sec) - (n - 1)) * sec;
  const rows = await db.execute<{ bt: number; o: number; h: number; l: number; c: number; buy: number; sell: number; last: number }>(sql`
    SELECT (t / ${sec}::int) * ${sec}::int AS bt,
           (array_agg(o ORDER BY t))[1] AS o, max(h) AS h, min(l) AS l, (array_agg(c ORDER BY t DESC))[1] AS c,
           sum(buy_vol) AS buy, sum(sell_vol) AS sell, max(t) AS last
      FROM bars_1m
     WHERE t >= ${since}::int AND t <= ${nowSec}::int
     GROUP BY 1
     ORDER BY 1`);
  const list = [...rows];
  const bars: OHLCV[] = list.map((r) => ({
    t: Number(r.bt), o: Number(r.o), h: Number(r.h), l: Number(r.l), c: Number(r.c), buyVol: Number(r.buy), sellVol: Number(r.sell),
  }));
  const last = list.length ? Math.max(...list.map((r) => Number(r.last))) : null;
  return { interval, bars, through: last === null ? null : last + 60 };
}

/** Last hour of one-minute BTC closes, oldest first (the landing hero chart). */
export async function recentBars(db: WebDb, nowSec: number): Promise<MiniBar[]> {
  const h = await barsHistory(db, '1m', 60, nowSec);
  return h.bars.map((b) => ({ t: b.t, c: b.c }));
}
