import { calibration, engineStatus } from '../../../../lib/admin';
import { adminDb, noStore } from '../../../../lib/adminGuard';
import { publicMode } from '../../../../lib/env';
import { gateByMarket, gateMissingFill } from '../../../../lib/gate';
import { allCallsForAdmin, getFeedHealth, getHeartbeat } from '../../../../lib/queries/admin';

/** Launch-gate progress per market over all calls (paper mode included), engine status and live calibration. */
export async function GET(): Promise<Response> {
  const a = await adminDb();
  if ('error' in a) return a.error;
  const [calls, feeds, heartbeat] = await Promise.all([allCallsForAdmin(a.db), getFeedHealth(a.db), getHeartbeat(a.db)]);
  const markets = gateByMarket(calls);
  return Response.json(
    {
      engine: engineStatus(feeds, heartbeat, Date.now(), publicMode()),
      markets,
      missingFill: gateMissingFill(markets),
      calibration: calibration(calls),
    },
    { headers: noStore },
  );
}
