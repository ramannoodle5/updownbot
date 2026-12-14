const DEFAULT_SITE = 'http://localhost:3000';

/** NEXT_PUBLIC_SITE_URL as a URL, or null when blank or invalid. */
function configuredSite(): URL | null {
  const raw = process.env.NEXT_PUBLIC_SITE_URL?.trim();
  if (!raw) return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

let warned = false;

/**
 * Canonical site URL (no trailing slash). Blank or invalid env falls back to localhost; in production
 * that is a misconfiguration (links in Stripe redirects and share posts would point at localhost), so it
 * is logged loudly, once per process. It does not throw: `next build` runs with NODE_ENV=production.
 */
export function siteUrl(): string {
  const site = configuredSite();
  if (!site && process.env.NODE_ENV === 'production' && !warned) {
    warned = true;
    console.error('[CONFIG] NEXT_PUBLIC_SITE_URL is unset or invalid in production: links fall back to http://localhost:3000. Set it to the public site URL.');
  }
  return (site?.href ?? DEFAULT_SITE).replace(/\/$/, '');
}

/** Origin of the configured site, or null when it is not configured. */
export function siteOrigin(): string | null {
  return configuredSite()?.origin ?? null;
}

/** Host shown on share cards, e.g. "dexup.app"; plain "dexup" until the site URL is configured. */
export function siteHost(): string {
  return configuredSite()?.host ?? 'dexup';
}
