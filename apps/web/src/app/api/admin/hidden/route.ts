import { adminDb, noStore } from '../../../../lib/adminGuard';
import { lastHidden } from '../../../../lib/queries/admin';

/** The last 100 hidden (C/D or not-worth-it) signals. */
export async function GET(_request: Request): Promise<Response> {
  const a = await adminDb();
  if ('error' in a) return a.error;
  return Response.json({ rows: await lastHidden(a.db, 100) }, { headers: noStore });
}
