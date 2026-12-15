import { describe, expect, it } from 'vitest';
import { appAccess, practiceView } from '../src/lib/access';

const viewer = (o: Partial<Parameters<typeof appAccess>[0]> = {}) => ({
  configured: true, userId: 'u-1', plan: 'free' as const, isAdmin: false, local: false, ...o,
});

describe('appAccess (/app is paid only)', () => {
  it('an active Pro subscription, an admin or the dev-only local user get in', () => {
    expect(appAccess(viewer({ plan: 'pro' }), null)).toBe('ok');
    expect(appAccess(viewer({ isAdmin: true }), null)).toBe('ok');
    expect(appAccess(viewer({ local: true, plan: 'pro' }), null)).toBe('ok');
  });

  it('signed out → login', () => {
    expect(appAccess(viewer({ userId: null }), null)).toBe('login');
  });

  it('signed in without a subscription → subscribe; one that ended → renew', () => {
    expect(appAccess(viewer(), null)).toBe('subscribe');
    expect(appAccess(viewer(), { plan: 'free', planUntil: null, stripeCustomerId: null })).toBe('subscribe');
    expect(appAccess(viewer(), { plan: 'free', planUntil: null, stripeCustomerId: 'cus_1' })).toBe('renew');
    expect(appAccess(viewer(), { plan: 'pro', planUntil: new Date('2020-01-01'), stripeCustomerId: null })).toBe('renew');
  });

  it('sign-in not configured (and no local user) → setup notice, never a guest feed', () => {
    expect(appAccess(viewer({ configured: false, userId: null }), null)).toBe('setup');
  });
});

describe('practiceView (paper-mode results for admins only)', () => {
  it('admins and the dev-only local user see practice results while not in public mode', () => {
    expect(practiceView({ isAdmin: true }, false)).toBe(true);
    expect(practiceView({ isAdmin: false, local: true }, false)).toBe(true);
  });
  it('never for Pro members or visitors, and never once PUBLIC_MODE is on', () => {
    expect(practiceView({ isAdmin: false, local: false }, false)).toBe(false);
    expect(practiceView({ isAdmin: true }, true)).toBe(false);
    expect(practiceView({ isAdmin: false, local: true }, true)).toBe(false);
  });
});
