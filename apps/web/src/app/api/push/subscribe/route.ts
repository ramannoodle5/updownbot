import { and, eq } from 'drizzle-orm';
import { getSessionPlan } from '../../../../lib/auth';
import { getDb } from '../../../../lib/db/client';
import { pushSubscriptions } from '../../../../lib/db/schema';
import { forbiddenOrigin, sameOrigin } from '../../../../lib/origin';
import { parsePushBody } from '../../../../lib/pushSub';

const noStore = { 'cache-control': 'no-store' };

/** Body: `{ subscription: PushSubscriptionJSON, aPlusOnly: boolean, minBurst?: number }`. Signed-in Pro (or admin) only, same origin. */
export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return forbiddenOrigin();
  const viewer = await getSessionPlan();
  if (!viewer.userId) return Response.json({ error: 'sign in first' }, { status: 401, headers: noStore });
  if (viewer.plan !== 'pro' && !viewer.isAdmin) return Response.json({ error: 'push alerts are for Pro' }, { status: 403, headers: noStore });
  const sub = parsePushBody(await request.json().catch(() => null));
  if (!sub) return Response.json({ error: 'bad subscription' }, { status: 400, headers: noStore });
  const db = getDb();
  if (!db) return Response.json({ error: 'database not configured' }, { status: 503, headers: noStore });
  await db.insert(pushSubscriptions)
    .values({ userId: viewer.userId, endpoint: sub.endpoint, keys: sub.keys, aPlusOnly: sub.aPlusOnly, minBurst: sub.minBurst })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { userId: viewer.userId, keys: sub.keys, aPlusOnly: sub.aPlusOnly, minBurst: sub.minBurst },
    });
  return Response.json({ ok: true }, { headers: noStore });
}

/** Body: `{ endpoint }`. Removes this browser's subscription (only the caller's own), same origin. */
export async function DELETE(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return forbiddenOrigin();
  const viewer = await getSessionPlan();
  if (!viewer.userId) return Response.json({ error: 'sign in first' }, { status: 401, headers: noStore });
  const body = (await request.json().catch(() => null)) as { endpoint?: unknown } | null;
  if (typeof body?.endpoint !== 'string') return Response.json({ error: 'endpoint required' }, { status: 400, headers: noStore });
  const db = getDb();
  if (!db) return Response.json({ error: 'database not configured' }, { status: 503, headers: noStore });
  await db.delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.endpoint, body.endpoint), eq(pushSubscriptions.userId, viewer.userId)));
  return Response.json({ ok: true }, { headers: noStore });
}
