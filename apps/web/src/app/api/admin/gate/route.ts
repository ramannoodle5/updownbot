import { calibration, engineStatus } from '../../../../lib/admin';
import { adminDb, noStore } from '../../../../lib/adminGuard';
import { publicMode } from '../../../../lib/env';
import { gateStatus } from '../../../../lib/gate';
import { allCallsForAdmin, getFeedHealth, getHeartbeat } from '../../../../lib/queries/admin';

/** Launch-gate progress over all calls (paper mode included), engine status and live calibration. */
export async function GET(_request: Request): Promise<Response> {
  const a = await adminDb();
  if ('error' in a) return a.error;
  const [calls, feeds, heartbeat] = await Promise.all([allCallsForAdmin(a.db), getFeedHealth(a.db), getHeartbeat(a.db)]);
  const grades = gateStatus(calls);
  return Response.json(
    {
      engine: engineStatus(feeds, heartbeat, Date.now(), publicMode()),
      grades,
      missingFill: Object.values(grades).reduce((s, g) => s + g.missingFill, 0),
      calibration: calibration(calls),
    },
    { headers: noStore },
  );
}
