import type { PublicCall } from './queries/public';
import { cents, marketLabel, usd, utc } from './format';

const RESULT_MARK = { WIN: '✅', LOSS: '❌' } as const;

/** The words on a share card. The image draws ▲/▼, → and ✅/❌ as shapes; this is the text equivalent. */
export function cardText(c: PublicCall) {
  const arrow = c.direction === 'UP' ? '▲' : '▼';
  const entry = c.entryFill ?? c.askAtPublish;
  const outcome = c.outcome ?? 'PENDING';
  const mark = c.outcome === 'WIN' || c.outcome === 'LOSS' ? ` ${RESULT_MARK[c.outcome]}` : '';
  return {
    header: `Bitcoin Up or Down · ${c.kind === '15m' ? '15-min' : '5-min'}`,
    affiliation: 'Not affiliated with Polymarket',
    market: marketLabel(c.kind),
    headline: `${marketLabel(c.kind)} · ${arrow} ${c.direction} · ${c.grade}`,
    result: `Entry ${cents(entry)} → ${outcome}${mark}`,
    entry: cents(entry),
    outcome,
    pnl: c.pnlUsd === null ? null : `${usd(c.pnlUsd)} on a $100 stake`,
    time: utc(c.publishedAt),
  };
}
