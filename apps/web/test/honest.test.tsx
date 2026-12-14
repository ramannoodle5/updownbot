// @vitest-environment jsdom
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { HeroChart } from '../src/components/HeroChart';
import { RecentCalls } from '../src/components/RecentCalls';
import { RecentResults } from '../src/components/dash/RecentResults';
import { EMPTY_RECORD } from '../src/lib/copy';

afterEach(cleanup);

// The repo root (Vitest runs from there; jsdom gives import.meta.url a non-file scheme).
const ROOT = existsSync(join(process.cwd(), 'apps/web')) ? process.cwd() : join(process.cwd(), '../..');

describe('nothing in the UI is fake', () => {
  it('the empty record says so plainly', () => {
    expect(EMPTY_RECORD).toBe('No settled calls yet. The public record starts at launch.');
  });

  it('hero chart: no data → an honest empty state, never a sample line', () => {
    const { container } = render(<HeroChart bars={[]} calls={[]} />);
    expect(screen.getByText(/No Bitcoin price data yet/)).toBeTruthy();
    expect(container.querySelector('svg')).toBeNull();
    expect(screen.queryByText(/sample/i)).toBeNull();
  });

  it('hero chart: real 1m closes are drawn', () => {
    const bars = Array.from({ length: 60 }, (_, i) => ({ t: 1_800_000_000 + i * 60, c: 100_000 + i }));
    render(<HeroChart bars={bars} calls={[]} />);
    expect(screen.getByRole('img', { name: /Bitcoin price, last hour/ })).toBeTruthy();
  });

  it('landing and dashboard call lists show the empty record message', () => {
    render(<RecentCalls calls={[]} />);
    expect(screen.getByText(EMPTY_RECORD)).toBeTruthy();
    cleanup();
    render(<RecentResults results={[]} kind="5m" />);
    expect(screen.getByText(EMPTY_RECORD)).toBeTruthy();
  });

  it('the demo seed is never run by Docker, compose or npm scripts', () => {
    const files = [
      'apps/web/Dockerfile', 'apps/engine/Dockerfile', 'package.json', 'apps/web/package.json', 'apps/engine/package.json',
      ...readdirSync(ROOT).filter((f) => /^docker-compose.*\.ya?ml$/.test(f)),
      ...(existsSync(join(ROOT, 'deploy')) ? readdirSync(join(ROOT, 'deploy')).map((f) => `deploy/${f}`) : []),
    ].filter((f) => existsSync(join(ROOT, f)) && !f.endsWith('/'));
    expect(files.length).toBeGreaterThan(3);
    for (const f of files) {
      let text = '';
      try {
        text = readFileSync(join(ROOT, f), 'utf8');
      } catch {
        continue; // a directory
      }
      expect(text, f).not.toMatch(/seed-demo/);
    }
  });
});
