import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(tsx?|mdx?)$/.test(n) ? [p] : [];
  });
}

/** Wording from the old Free tier that must not come back (DexUp is paid only; Plan 'free' in code means "no subscription"). */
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

const ROOTS = {
  'web src': join(__dirname, '..', 'src'),
  'web e2e': join(__dirname, '..', 'e2e'),
  core: join(__dirname, '..', '..', '..', 'packages', 'core', 'src'),
};

describe('no Free plan anywhere users or code can see it', () => {
  for (const [name, root] of Object.entries(ROOTS)) {
    it(`no ${name} file mentions the old free tier`, () => {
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
  }

  it('README and .env.example describe no free or delayed feed', () => {
    const repo = join(__dirname, '..', '..', '..');
    const hits: string[] = [];
    for (const f of ['README.md', '.env.example']) {
      const text = readFileSync(join(repo, f), 'utf8');
      for (const re of [...BANNED, /delayed feed/i, /15-minute-delayed/i]) {
        const m = text.match(re);
        if (m) hits.push(`${f}: "${m[0]}"`);
      }
    }
    expect(hits).toEqual([]);
  });
});
