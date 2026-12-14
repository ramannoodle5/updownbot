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
