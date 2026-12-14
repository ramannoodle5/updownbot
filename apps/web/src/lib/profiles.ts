import { eq } from 'drizzle-orm';
import type { WebDb } from './db/client';
import { profiles } from './db/schema';
import type { PlanChange } from './payments/provider';

export type Profile = typeof profiles.$inferSelect;

export async function getProfile(db: WebDb, userId: string): Promise<Profile | null> {
  const r = await db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
  return r[0] ?? null;
}

/** Applies a webhook plan change. Keeps the stored customer id when the change has none. */
export async function savePlan(db: WebDb, change: PlanChange): Promise<void> {
  const set = {
    plan: change.plan,
    planUntil: change.until,
    ...(change.customerId ? { stripeCustomerId: change.customerId } : {}),
  };
  await db.insert(profiles).values({ userId: change.userId, ...set })
    .onConflictDoUpdate({ target: profiles.userId, set });
}
