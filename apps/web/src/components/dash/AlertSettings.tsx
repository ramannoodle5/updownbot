'use client';

import { useState } from 'react';
import type { AlertPrefs } from '../../lib/alerts';
import { cn } from '../../lib/cn';
import { disablePush, enablePush, pushSupported } from '../../lib/pushClient';
import { useClientValue } from '../../lib/useStored';

function Toggle({ label, hint, on, disabled, onChange }: {
  label: string; hint?: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void;
}) {
  return (
    <label className={cn('flex items-start justify-between gap-4 py-2', disabled && 'opacity-60')}>
      <span>
        <span className="block text-sm text-text">{label}</span>
        {hint ? <span className="block text-xs text-muted">{hint}</span> : null}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!on)}
        className={cn(
          'relative mt-0.5 h-6 w-11 shrink-0 rounded-full border transition-colors disabled:cursor-not-allowed',
          on ? 'border-accent bg-accent' : 'border-border bg-surface-2',
        )}
      >
        <span className={cn('absolute top-0.5 h-4.5 w-4.5 rounded-full bg-text transition-all', on ? 'left-[22px]' : 'left-0.5')} />
      </button>
    </label>
  );
}

/** Sound in this tab, web push (works with the site closed) and an A+-only filter for both. */
export function AlertSettings({ prefs, onChange, minBurst = 1 }: { prefs: AlertPrefs; onChange: (p: AlertPrefs) => void; minBurst?: number }) {
  const canPush = useClientValue(pushSupported, false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const setPush = async (on: boolean, aPlusOnly = prefs.aPlusOnly) => {
    setBusy(true);
    setError(null);
    try {
      if (on) await enablePush(aPlusOnly, minBurst);
      else await disablePush();
      onChange({ ...prefs, push: on, aPlusOnly });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <p className="text-xs font-medium uppercase tracking-wider text-muted">Alerts</p>
      <div className="mt-1 divide-y divide-border/70">
        <Toggle label="Sound" hint="Plays while this tab is open" on={prefs.sound} onChange={(sound) => onChange({ ...prefs, sound })} />
        <Toggle
          label="Push notifications"
          hint={canPush ? 'Arrive even with the site closed' : 'Not available in this browser or server'}
          on={prefs.push && canPush}
          disabled={!canPush || busy}
          onChange={(on) => void setPush(on)}
        />
        <Toggle
          label="A+ only"
          hint="Only alert for the strongest calls"
          on={prefs.aPlusOnly}
          disabled={busy}
          onChange={(aPlusOnly) => (prefs.push && canPush ? void setPush(true, aPlusOnly) : onChange({ ...prefs, aPlusOnly }))}
        />
      </div>
      {error ? <p role="status" className="mt-2 text-xs text-down">{error}</p> : null}
    </div>
  );
}
