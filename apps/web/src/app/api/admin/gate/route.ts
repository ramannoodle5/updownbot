import { calibration } from '../../../../lib/admin';
import { adminDb, noStore } from '../../../../lib/adminGuard';
import { publicMode } from '../../../../lib/env';
import { gateStatus } from '../../../../lib/gate';
import { allCallsForAdmin } from '../../../../lib/queries/admin';

/** Launch-gate progress over all calls (paper mode included), plus live calibration. */
export async function GET(_request: Request): Promise<Response> {
  const a = await adminDb();
  if ('error' in a) return a.error;
  const calls = await allCallsForAdmin(a.db);
  return Response.json(
    { publicMode: publicMode(), grades: gateStatus(calls), calibration: calibration(calls) },
    { headers: noStore },
  );
}
