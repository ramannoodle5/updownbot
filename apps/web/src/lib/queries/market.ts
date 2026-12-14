import 'server-only';
import { desc } from 'drizzle-orm';
import type { WebDb } from '../db/client';
import { bars1m } from '../db/schema';

export interface MiniBar {
  t: number;
  c: number;
}

/** Last `n` one-minute BTC closes, oldest first (for the landing mini chart). */
export async function recentBars(db: WebDb, n: number): Promise<MiniBar[]> {
  const rows = await db.select({ t: bars1m.t, c: bars1m.c }).from(bars1m).orderBy(desc(bars1m.t)).limit(n);
  return rows.reverse();
}
