// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GradeBadge } from '../src/components/ui/GradeBadge';
import { Countdown, formatMmSs } from '../src/components/ui/Countdown';
import { Disclaimer, DISCLAIMER_TEXT } from '../src/components/ui/Disclaimer';
import { DirectionPill } from '../src/components/ui/DirectionPill';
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
    expect(el.textContent).toContain('▼');
  });

  it('UP is violet with an up triangle', () => {
    render(<DirectionPill dir="UP" />);
    const el = screen.getByText('UP').closest('[data-dir]')!;
    expect(el.className).toContain('text-accent-bright');
    expect(el.textContent).toContain('▲');
  });
});

describe('Stat', () => {
  it('renders label and tabular value', () => {
    render(<Stat label="Win rate" value="66.7%" />);
    expect(screen.getByText('Win rate')).toBeTruthy();
    expect(screen.getByText('66.7%').className).toContain('tabular-nums');
  });
});

describe('PlanCards', () => {
  const prices = { pro_monthly: null, pro_yearly: null };
  it('free or signed-out visitors get the checkout forms', () => {
    const { container } = render(<PlanCards prices={prices} plan="free" />);
    expect(container.querySelectorAll('form[action="/api/checkout"]').length).toBe(2);
    expect(screen.queryByText('Manage subscription')).toBeNull();
  });

  it('a Pro user gets "Manage subscription" (billing portal) instead of a second checkout', () => {
    const { container } = render(<PlanCards prices={prices} plan="pro" />);
    expect(container.querySelector('form[action="/api/checkout"]')).toBeNull();
    const btn = screen.getByRole('button', { name: 'Manage subscription' });
    expect(btn.closest('form')?.getAttribute('action')).toBe('/api/portal');
  });
});
