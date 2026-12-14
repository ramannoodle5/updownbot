import type { Direction, PublishedCall } from '@dexup/core';
import type { Outcome } from './live';

/** "CALL: DOWN". */
export function callHeadline(dir: Direction): string {
  return `CALL: ${dir}`;
}

/** "$47,269.12": the price to beat, to the cent (UP wins on a tie, so cents matter). */
export function usdPrice(n: number): string {
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** "12:25 AM" in the viewer's own time zone (`timeZone` is for tests). */
export function localTime(sec: number, timeZone?: string): string {
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', ...(timeZone ? { timeZone } : {}) }).format(sec * 1000);
}

/** UP wins at or above the price to beat (Polymarket's rule), DOWN strictly below. */
export function sideWords(dir: Direction): string {
  return dir === 'UP' ? 'AT OR ABOVE' : 'BELOW';
}

/** The call in one plain sentence: "Bitcoin finishes BELOW $47,269.12 at 12:25 AM". */
export function callSentence(c: Pick<PublishedCall, 'direction' | 'priceToBeat' | 'window'>, timeZone?: string): string {
  return `Bitcoin finishes ${sideWords(c.direction)} ${usdPrice(c.priceToBeat)} at ${localTime(c.window.end, timeZone)}`;
}

/** "Won", "Lost", "Void (paid 50¢ a share)". */
export function outcomeWord(o: Outcome): string {
  return o === 'WIN' ? 'Won' : o === 'LOSS' ? 'Lost' : 'Void (paid 50¢ a share)';
}
