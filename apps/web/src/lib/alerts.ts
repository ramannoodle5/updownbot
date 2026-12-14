/** Alert settings, kept in this browser. */
export interface AlertPrefs {
  sound: boolean;
  push: boolean;
  aPlusOnly: boolean;
}

/** Everything is opt-in: no sound until the user turns it on. */
export const DEFAULT_PREFS: AlertPrefs = { sound: false, push: false, aPlusOnly: false };
const KEY = 'dexup.alerts';

export function loadPrefs(): AlertPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<AlertPrefs> | null;
    if (!raw || typeof raw !== 'object') return DEFAULT_PREFS;
    const pick = (k: keyof AlertPrefs) => (typeof raw[k] === 'boolean' ? raw[k] : DEFAULT_PREFS[k]);
    return { sound: pick('sound'), push: pick('push'), aPlusOnly: pick('aPlusOnly') };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(p: AlertPrefs): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(p));
  } catch {
    // Private mode or storage full: settings last for this tab only.
  }
}

/** Play the in-tab sound for a new call of this grade? */
export function shouldAlert(p: AlertPrefs, grade: string): boolean {
  return p.sound && (!p.aPlusOnly || grade === 'A+');
}

/** base64url VAPID public key → bytes for `pushManager.subscribe`. */
export function vapidKeyBytes(b64url: string): Uint8Array<ArrayBuffer> {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
