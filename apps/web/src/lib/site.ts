/** Canonical site URL (no trailing slash). */
export function siteUrl(): string {
  return (process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:3000').replace(/\/$/, '');
}

/** Host shown on share cards, e.g. "dexup.app"; plain "dexup" until the site URL is configured. */
export function siteHost(): string {
  const raw = process.env.NEXT_PUBLIC_SITE_URL;
  if (!raw) return 'dexup';
  try {
    return new URL(raw).host;
  } catch {
    return 'dexup';
  }
}
