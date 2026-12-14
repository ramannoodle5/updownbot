import 'server-only';
import { cookies } from 'next/headers';
import { planFor } from '../../../engine/src/db/repo.ts';
import { getDb } from './db/client';
import { isAdminUserId, LOCAL_USER_EMAIL, LOCAL_USER_ID, localUserEnabled, supabaseEnv } from './env';
import { createSupabaseServer } from './supabase/server';

export interface SessionPlan {
  userId: string | null;
  plan: 'free' | 'pro';
  isAdmin: boolean;
}

export interface Viewer extends SessionPlan {
  /** False when Supabase env vars are missing: pages show a setup notice. */
  configured: boolean;
  email: string | null;
  /** True for the dev-only local Pro session (LOCAL_USER=pro): not a real subscription. */
  local?: boolean;
}

/** The signed-in user (verified with Supabase), their plan and admin flag (ADMIN_USER_IDS). */
export async function getViewer(): Promise<Viewer> {
  // Always a request-time read, so a prerender never bakes in "signed out" or "not configured".
  await cookies();
  if (localUserEnabled()) {
    return { configured: true, userId: LOCAL_USER_ID, email: LOCAL_USER_EMAIL, plan: 'pro', isAdmin: true, local: true };
  }
  const anon: Viewer = { configured: !!supabaseEnv(), userId: null, email: null, plan: 'free', isAdmin: false };
  const supabase = await createSupabaseServer();
  if (!supabase) return anon;
  const { data, error } = await supabase.auth.getUser();
  const user = data?.user;
  if (error || !user) return anon;
  const db = getDb();
  const plan = db ? await planFor(db, user.id) : 'free';
  const email = user.email ?? null;
  return { configured: true, userId: user.id, email, plan, isAdmin: isAdminUserId(user.id) };
}

export async function getSessionPlan(): Promise<SessionPlan> {
  const v = await getViewer();
  return { userId: v.userId, plan: v.plan, isAdmin: v.isAdmin };
}
