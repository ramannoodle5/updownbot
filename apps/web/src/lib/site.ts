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

/** Canonical site URL (no trailing slash). Blank or invalid env falls back to localhost. */
export function siteUrl(): string {
  return (configuredSite()?.href ?? DEFAULT_SITE).replace(/\/$/, '');
}

/** Origin of the configured site, or null when it is not configured. */
export function siteOrigin(): string | null {
  return configuredSite()?.origin ?? null;
}

/** Host shown on share cards, e.g. "dexup.app"; plain "dexup" until the site URL is configured. */
export function siteHost(): string {
  return configuredSite()?.host ?? 'dexup';
}
