import { adminDb, noStore } from '../../../../lib/adminGuard';
import { forbiddenOrigin, sameOrigin } from '../../../../lib/origin';
import { getKillSwitch, setKillSwitch } from '../../../../lib/queries/admin';

export async function GET(_request: Request): Promise<Response> {
  const a = await adminDb();
  if ('error' in a) return a.error;
  return Response.json({ on: await getKillSwitch(a.db) }, { headers: noStore });
}

/** Body: { "on": true | false } as application/json, same-origin only. The engine stops publishing while it is on. */
export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return forbiddenOrigin();
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    return Response.json({ error: 'expected application/json' }, { status: 415 });
  }
  const a = await adminDb();
  if ('error' in a) return a.error;
  const body = (await request.json().catch(() => null)) as { on?: unknown } | null;
  if (typeof body?.on !== 'boolean') return Response.json({ error: 'body must be { "on": boolean }' }, { status: 400 });
  await setKillSwitch(a.db, body.on);
  return Response.json({ on: await getKillSwitch(a.db) }, { headers: noStore });
}
