import { holdVsScalp } from '../../../../lib/admin';
import { adminDb, noStore } from '../../../../lib/adminGuard';
import { allCallsForAdmin, allScalps } from '../../../../lib/queries/admin';

/** Hold vs shadow-scalp P&L per grade × market. Admin only (spec §5.8). */
export async function GET(_request: Request): Promise<Response> {
  const a = await adminDb();
  if ('error' in a) return a.error;
  const [calls, scalps] = await Promise.all([allCallsForAdmin(a.db), allScalps(a.db)]);
  return Response.json({ rows: holdVsScalp(calls, scalps) }, { headers: noStore });
}
