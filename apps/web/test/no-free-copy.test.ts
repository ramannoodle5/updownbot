import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?|mdx?)$/.test(n) ? [p] : [];
  });
}

/** Wording from the old Free tier that must not come back (DexUp is paid only). */
const BANNED = [
  /free (account|plan|feed|tier|members?|users?|version|trial)/i,
  /on free\b/i,
  /free to watch/i,
  /everything in free/i,
  /15 minutes (late|later|after (it|they) (is|are) posted)/i,
  /15 min late/i,
  /free delay/i,
  /freeDelaySec/,
];

describe('no Free plan in the web app', () => {
  it('no source file mentions the old free tier', () => {
    const root = join(__dirname, '..', 'src');
    const hits: string[] = [];
    for (const f of files(root)) {
      const text = readFileSync(f, 'utf8');
      for (const re of BANNED) {
        const m = text.match(re);
        if (m) hits.push(`${f.slice(root.length + 1)}: "${m[0]}"`);
      }
    }
    expect(hits).toEqual([]);
  });
});
