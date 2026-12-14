'use client';

import { useEffect, useState } from 'react';
import { formatTodayStats, todayStats, type TodayRow } from '../../lib/dash';

/** "A+ 9/11 · A 14/20 · B 6/10": today's (UTC) public calls, wins / settled. */
export function TodayStats({ rows, nowSec }: { rows: TodayRow[]; nowSec?: number }) {
  // "Now" is read after mount so the server render never bakes in a day.
  const [clock, setClock] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setClock(Math.floor(Date.now() / 1000));
    tick();
    const id = setInterval(tick, 60_000);
    return () => clearInterval(id);
  }, []);
  const now = nowSec ?? clock;
  return (
    <div>
      <p className="text-xs font-medium uppercase tracking-wider text-muted">Today <span className="normal-case tracking-normal">(UTC, wins / settled)</span></p>
      <p className="mt-1.5 tabular-nums text-sm font-semibold text-text">{now === null ? '—' : formatTodayStats(todayStats(rows, now))}</p>
    </div>
  );
}
