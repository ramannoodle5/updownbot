import 'server-only';
import { getSessionPlan } from './auth';
import { getDb, type WebDb } from './db/client';

/** For admin API routes: the DB if the caller is an admin, else a 403 (or 503 without a DB). */
export async function adminDb(): Promise<{ db: WebDb } | { error: Response }> {
  const { isAdmin } = await getSessionPlan();
  if (!isAdmin) return { error: Response.json({ error: 'forbidden' }, { status: 403 }) };
  const db = getDb();
  if (!db) return { error: Response.json({ error: 'database not configured' }, { status: 503 }) };
  return { db };
}

export const noStore = { 'cache-control': 'no-store' };
