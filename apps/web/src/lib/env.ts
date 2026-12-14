/** Supabase public config, or null when it is not set (dev without keys). */
export function supabaseEnv(): { url: string; anonKey: string } | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  return url && anonKey ? { url, anonKey } : null;
}

/** Supabase user ids from ADMIN_USER_IDS (comma separated; the engine reads the same variable). */
export function adminUserIds(): string[] {
  return (process.env.ADMIN_USER_IDS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isAdminUserId(userId: string | null | undefined): boolean {
  return !!userId && adminUserIds().includes(userId);
}

/** `PUBLIC_MODE=true` publishes callouts; anything else is paper mode (admin-only). */
export function publicMode(): boolean {
  return process.env.PUBLIC_MODE === 'true';
}

/** Only same-site paths are allowed as post-login destinations. */
export function safeNext(next: string | null | undefined, fallback = '/app'): string {
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : fallback;
}

/** Fixed identity of the dev-only local session (LOCAL_USER=pro). Never a real Supabase user. */
export const LOCAL_USER_ID = '00000000-0000-0000-0000-000000000001';
export const LOCAL_USER_EMAIL = 'owner@localhost';

/**
 * True when the dev-only local Pro session is active: LOCAL_USER=pro, not production, and Supabase not
 * configured. In production LOCAL_USER is ignored with a loud warning.
 */
export function localUserEnabled(): boolean {
  if (process.env.LOCAL_USER !== 'pro') return false;
  if (process.env.NODE_ENV === 'production') {
    console.warn('[SECURITY] LOCAL_USER is set in production and is being IGNORED. Remove it from this environment.');
    return false;
  }
  return !supabaseEnv();
}
