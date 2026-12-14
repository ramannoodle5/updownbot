import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The web UI draws its icons with components/ui/Icon.tsx, never emoji or Unicode symbols.
 * Scans every .tsx under apps/web/src, outside comments. Plain-text outputs are .ts files and so out
 * of scope on purpose: share/X post text (lib/card.ts), chart canvas markers (lib/chartData.ts), CSV.
 */
const BANNED = /[✅❌➖✓✗⚠⚡▲▼▸◀▶↗→←]/u;
const SRC = fileURLToPath(new URL('../src', import.meta.url));

function tsxFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return tsxFiles(p);
    return e.name.endsWith('.tsx') ? [p] : [];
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

  it('no .tsx file under apps/web/src uses ✅ ❌ ➖ ✓ ✗ ⚠ ⚡ ▲ ▼ ▸ ◀ ▶ ↗ → ←', () => {
    const files = tsxFiles(SRC);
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
