/** A browser push subscription as stored in `push_subscriptions`. */
export interface PushSub {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  aPlusOnly: boolean;
}

const MAX_ENDPOINT = 2048;
const MAX_KEY = 512;

const okKey = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_KEY;

/** Validates `{ subscription: PushSubscriptionJSON, aPlusOnly?: boolean }`; null when malformed. */
export function parsePushBody(body: unknown): PushSub | null {
  if (!body || typeof body !== 'object') return null;
  const { subscription, aPlusOnly } = body as { subscription?: unknown; aPlusOnly?: unknown };
  if (!subscription || typeof subscription !== 'object') return null;
  const { endpoint, keys } = subscription as { endpoint?: unknown; keys?: unknown };
  if (typeof endpoint !== 'string' || endpoint.length > MAX_ENDPOINT) return null;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (!keys || typeof keys !== 'object') return null;
  const { p256dh, auth } = keys as { p256dh?: unknown; auth?: unknown };
  if (!okKey(p256dh) || !okKey(auth)) return null;
  return { endpoint, keys: { p256dh, auth }, aPlusOnly: aPlusOnly === true };
}
