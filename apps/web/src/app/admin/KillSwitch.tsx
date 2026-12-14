'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { buttonClass } from '../../components/ui/Button';

/** Toggles engine_state.kill_switch through the admin API, after a confirm. */
export function KillSwitch({ on }: { on: boolean }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function toggle() {
    const next = !on;
    if (!window.confirm(next ? 'Stop all new callouts now?' : 'Resume posting callouts?')) return;
    start(async () => {
      setError(null);
      const res = await fetch('/api/admin/killswitch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ on: next }),
      });
      if (!res.ok) setError(`Failed (${res.status})`);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <button
        type="button"
        onClick={toggle}
        disabled={pending}
        className={buttonClass(on ? 'secondary' : 'primary', 'sm', on ? undefined : 'bg-down hover:bg-down/90 text-white')}
      >
        {pending ? 'Saving…' : on ? 'Resume callouts' : 'Stop all callouts'}
      </button>
      {error && <span className="text-sm text-down" role="alert">{error}</span>}
    </div>
  );
}
