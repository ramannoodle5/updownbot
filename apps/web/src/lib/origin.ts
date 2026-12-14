import { siteOrigin } from './site';

/**
 * CSRF guard for cookie-authenticated POSTs: the Origin header must be this server's origin
 * or the configured site origin. A missing or "null" Origin is refused.
 */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin || origin === 'null') return false;
  return origin === new URL(request.url).origin || origin === siteOrigin();
}

export function forbiddenOrigin(): Response {
  return Response.json({ error: 'cross-site request refused' }, { status: 403 });
}
