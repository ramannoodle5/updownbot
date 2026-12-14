import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The web UI draws its icons with components/ui/Icon.tsx, never emoji or Unicode symbols.
 * Scans every .tsx and .ts under apps/web/src, outside comments (chart canvas markers included). The
 * one exception is lib/card.ts: plain share/X post text, which cannot draw an icon.
 */
const BANNED = /[✅❌➖✓✗⚠⚡▲▼▸◀▶↗→←]/u;
const SRC = fileURLToPath(new URL('../src', import.meta.url));

/** Plain-text post copy (share text, meta description, alt text): no icon can be drawn there. */
const PLAIN_TEXT_FILES = new Set([join('lib', 'card.ts')]);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return sourceFiles(p);
    return /\.tsx?$/.test(e.name) && !e.name.endsWith('.d.ts') && !PLAIN_TEXT_FILES.has(relative(SRC, p)) ? [p] : [];
  });
}

/** Drops block comments (JSX `{/* … *\/}` included, newlines kept so line numbers hold) and line comments. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, '')).replace(/(^|[\s;{}(),])\/\/.*$/gm, '$1');
}

describe('no emoji or symbol icons in the web UI', () => {
  it('the comment stripper keeps code and drops comments', () => {
    expect(stripComments('a // ✓ note\nb /* ▲ */ c {/* ✗ */}')).toBe('a \nb  c {}');
    expect(BANNED.test(stripComments("const s = '✓';"))).toBe(true);
    expect(BANNED.test(stripComments("const u = 'https://x.test'; // →"))).toBe(false);
  });

  it('no .ts or .tsx file under apps/web/src (except lib/card.ts) uses ✅ ❌ ➖ ✓ ✗ ⚠ ⚡ ▲ ▼ ▸ ◀ ▶ ↗ → ←', () => {
    const files = sourceFiles(SRC);
    expect(files.length).toBeGreaterThan(20);
    const hits: string[] = [];
    for (const f of files) {
      stripComments(readFileSync(f, 'utf8')).split('\n').forEach((line, i) => {
        if (BANNED.test(line)) hits.push(`${relative(SRC, f)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(hits).toEqual([]);
  });
});
