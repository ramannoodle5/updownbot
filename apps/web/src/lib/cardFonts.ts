import 'server-only';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

type Weight = 400 | 700 | 800;
type OgFont = { name: string; data: ArrayBuffer; weight: Weight; style: 'normal' };

// Literal paths so the bundler traces exactly these files. `next start` runs in apps/web;
// tests run from the repo root, hence the second candidate.
const SOURCES: Record<Weight, () => string[]> = {
  400: () => [
    join(process.cwd(), 'assets/fonts/inter-latin-400-normal.woff'),
    join(process.cwd(), 'apps/web/assets/fonts/inter-latin-400-normal.woff'),
  ],
  700: () => [
    join(process.cwd(), 'assets/fonts/inter-latin-700-normal.woff'),
    join(process.cwd(), 'apps/web/assets/fonts/inter-latin-700-normal.woff'),
  ],
  800: () => [
    join(process.cwd(), 'assets/fonts/inter-latin-800-normal.woff'),
    join(process.cwd(), 'apps/web/assets/fonts/inter-latin-800-normal.woff'),
  ],
};

async function readFirst(paths: string[]): Promise<ArrayBuffer | null> {
  for (const path of paths) {
    try {
      const buf = await readFile(path);
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
    } catch {
      // try the next location
    }
  }
  return null;
}

let cached: Promise<OgFont[]> | undefined;

/** Inter (OFL, vendored in apps/web/assets/fonts). Falls back to the built-in font if missing. */
export function cardFonts(): Promise<OgFont[]> {
  cached ??= Promise.all(
    ([400, 700, 800] as const).map(async (weight) => {
      const data = await readFirst(SOURCES[weight]());
      return data ? ({ name: 'Inter', data, weight, style: 'normal' } as OgFont) : null;
    }),
  ).then((list) => list.filter((f): f is OgFont => f !== null));
  return cached;
}
