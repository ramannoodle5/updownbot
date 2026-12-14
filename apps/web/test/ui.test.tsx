// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GradeBadge } from '../src/components/ui/GradeBadge';
import { Countdown, formatMmSs } from '../src/components/ui/Countdown';
import { Disclaimer, DISCLAIMER_TEXT } from '../src/components/ui/Disclaimer';
import { DirectionPill } from '../src/components/ui/DirectionPill';
import { Icon, ICON_NAMES } from '../src/components/ui/Icon';
import { Stat } from '../src/components/ui/Stat';
import { PlanCards } from '../src/components/PlanCards';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('GradeBadge', () => {
  it('GradeBadge renders text A+', () => {
    render(<GradeBadge grade="A+" />);
    const el = screen.getByText('A+');
    expect(el).toBeTruthy();
    expect(el.getAttribute('data-grade')).toBe('A+');
    expect(el.className).toContain('glow');
  });

  it('A is solid and B is outlined', () => {
    render(<><GradeBadge grade="A" /><GradeBadge grade="B" /></>);
    expect(screen.getByText('A').className).toContain('bg-accent');
    expect(screen.getByText('B').className).toContain('border-accent');
    expect(screen.getByText('B').className).not.toContain('bg-accent ');
  });

  it('has an accessible label', () => {
    render(<GradeBadge grade="B" />);
    expect(screen.getByLabelText('Grade B')).toBeTruthy();
  });
});

describe('Countdown', () => {
  it('Countdown formats 125 as 02:05', () => {
    expect(formatMmSs(125)).toBe('02:05');
    expect(formatMmSs(0)).toBe('00:00');
    expect(formatMmSs(-4)).toBe('00:00');
    expect(formatMmSs(3599)).toBe('59:59');
  });

  it('renders mm:ss until the target and turns rose in the last 60 s', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000_000 * 1000));
    render(<Countdown toSec={1_000_000 + 125} />);
    const el = screen.getByRole('timer');
    expect(el.textContent).toBe('02:05');
    expect(el.className).not.toContain('text-down');
    act(() => { vi.advanceTimersByTime(66_000); });
    expect(el.textContent).toBe('00:59');
    expect(el.className).toContain('text-down');
  });
});

describe('Disclaimer', () => {
  it('Disclaimer contains exact text', () => {
    const exact = "Not financial advice. Prediction markets are risky. Past results don't guarantee future results.";
    expect(DISCLAIMER_TEXT).toBe(exact);
    const { container } = render(<Disclaimer />);
    expect(container.textContent).toContain(exact);
  });
});

describe('DirectionPill', () => {
  it("DirectionPill DOWN has text 'DOWN' and the rose class", () => {
    render(<DirectionPill dir="DOWN" />);
    const el = screen.getByText('DOWN').closest('[data-dir]')!;
    expect(el.getAttribute('data-dir')).toBe('DOWN');
    expect(el.className).toContain('text-down');
    expect(el.querySelector('svg[data-icon="arrowDown"]')).toBeTruthy();
  });

  it('UP is violet with the up arrow icon', () => {
    render(<DirectionPill dir="UP" />);
    const el = screen.getByText('UP').closest('[data-dir]')!;
    expect(el.className).toContain('text-accent-bright');
    expect(el.querySelector('svg[data-icon="arrowUp"]')).toBeTruthy();
  });
});

describe('Icon', () => {
  it('is decorative (aria-hidden) without a label, an img with one; logo-style strokes, no fill', () => {
    const { container, rerender } = render(<Icon name="lock" className="size-4" />);
    const svg = container.querySelector('svg')!;
    expect(svg.getAttribute('aria-hidden')).toBe('true');
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg.getAttribute('fill')).toBe('none');
    expect(svg.getAttribute('stroke')).toBe('currentColor');
    expect(svg.getAttribute('stroke-linecap')).toBe('round');
    expect(svg.getAttribute('stroke-linejoin')).toBe('round');
    expect(Number(svg.getAttribute('stroke-width'))).toBeGreaterThanOrEqual(2.5);
    expect(Number(svg.getAttribute('stroke-width'))).toBeLessThanOrEqual(3);
    expect(svg.getAttribute('class')).toContain('size-4');
    rerender(<Icon name="check" label="won" />);
    expect(screen.getByRole('img', { name: 'won' })).toBeTruthy();
  });

  it('sizes to 1em unless a size class is given (then that class alone sets the size)', () => {
    const { container, rerender } = render(<Icon name="lock" />);
    expect(container.querySelector('svg')!.getAttribute('class')).toContain('size-[1em]');
    rerender(<Icon name="lock" className="size-9 sm:size-10" />);
    expect(container.querySelector('svg')!.getAttribute('class')).not.toContain('size-[1em]');
    rerender(<Icon name="lock" className="text-down mt-0.5" />);
    expect(container.querySelector('svg')!.getAttribute('class')).toContain('size-[1em]');
  });

  it('has the whole set', () => {
    expect(ICON_NAMES).toEqual([
      'arrowUp', 'arrowDown', 'check', 'x', 'minus', 'alert', 'bolt', 'lock', 'clock', 'externalLink', 'chevronRight', 'chevronLeft', 'arrowRight',
    ]);
    for (const name of ICON_NAMES) {
      const { container, unmount } = render(<Icon name={name} />);
      expect(container.querySelectorAll('path').length).toBeGreaterThan(0);
      unmount();
    }
  });
});

describe('Stat', () => {
  it('renders label and tabular value', () => {
    render(<Stat label="Win rate" value="66.7%" />);
    expect(screen.getByText('Win rate')).toBeTruthy();
    expect(screen.getByText('66.7%').className).toContain('tabular-nums');
  });
});

describe('PlanCards (paid only)', () => {
  const prices = { pro_monthly: null, pro_yearly: null, founding: null };
  const keys = (c: HTMLElement) =>
    [...c.querySelectorAll('form[action="/api/checkout"] input[name="priceKey"]')].map((i) => (i as HTMLInputElement).value);

  it('only Pro monthly and Pro yearly: no Free plan, no $0, no hard-coded price', () => {
    const { container } = render(<PlanCards prices={prices} plan="free" />);
    expect(keys(container)).toEqual(['pro_monthly', 'pro_yearly']);
    expect(container.textContent).not.toMatch(/\bfree\b/i);
    expect(container.textContent).not.toContain('$0');
    expect(container.textContent).not.toMatch(/\$\d/);
    expect(screen.getAllByText('Price shown at checkout').length).toBe(2);
    expect(screen.queryByText(/Founding member/)).toBeNull();
  });

  it('prices come from Stripe; yearly shows the saving', () => {
    const { container } = render(<PlanCards prices={{
      pro_monthly: { amount: 2900, currency: 'usd', interval: 'month' },
      pro_yearly: { amount: 29000, currency: 'usd', interval: 'year' },
      founding: null,
    }} />);
    expect(container.textContent).toContain('$29');
    expect(container.textContent).toContain('$290');
    expect(container.textContent).toContain('save 17%');
  });

  it('the founding card appears only when offered (STRIPE_PRICE_FOUNDING set)', () => {
    const { container } = render(<PlanCards prices={prices} founding />);
    expect(keys(container)).toEqual(['pro_monthly', 'pro_yearly', 'founding']);
    expect(screen.getByText('Founding member, locked for life')).toBeTruthy();
    expect(screen.getByText(/first 100 members/)).toBeTruthy();
  });

  it('a Pro user gets "Manage subscription" (billing portal) instead of a second checkout', () => {
    const { container } = render(<PlanCards prices={prices} plan="pro" />);
    expect(container.querySelector('form[action="/api/checkout"]')).toBeNull();
    const btn = screen.getAllByRole('button', { name: 'Manage subscription' })[0]!;
    expect(btn.closest('form')?.getAttribute('action')).toBe('/api/portal');
  });
});
