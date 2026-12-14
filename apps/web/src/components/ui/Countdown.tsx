'use client';

import { useEffect, useState } from 'react';
import { cn } from '../../lib/cn';

/** Seconds → "mm:ss" (clamped at 00:00). */
export function formatMmSs(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const mm = Math.floor(s / 60);
  const ss = s % 60;
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

/** Live countdown to a unix time (seconds). Turns rose in the last 60 s, unless `calm`. */
export function Countdown({ toSec, className, calm }: { toSec: number; className?: string; calm?: boolean }) {
  // "Now" is read in an effect so the server render never bakes in a time.
  const [nowSec, setNowSec] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNowSec(Date.now() / 1000);
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, []);

  const left = nowSec === null ? null : Math.max(0, toSec - nowSec);
  const urgent = !calm && left !== null && left < 60;
  return (
    <span role="timer" aria-live="off" className={cn('tabular-nums font-semibold', urgent ? 'text-down' : 'text-text', className)}>
      {left === null ? '--:--' : formatMmSs(left)}
    </span>
  );
}
