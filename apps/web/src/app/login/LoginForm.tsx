'use client';

import { useSearchParams } from 'next/navigation';
import { useState, type FormEvent } from 'react';
import { buttonClass } from '../../components/ui/Button';
import { createSupabaseBrowser } from '../../lib/supabase/client';

type Status = { kind: 'idle' } | { kind: 'busy' } | { kind: 'sent'; email: string } | { kind: 'error'; message: string };

function callbackUrl(next: string): string {
  const url = new URL('/auth/callback', window.location.origin);
  url.searchParams.set('next', next.startsWith('/') && !next.startsWith('//') ? next : '/app');
  return url.toString();
}

export function LoginForm() {
  const next = useSearchParams().get('next') ?? '/app';
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<Status>({ kind: 'idle' });
  const supabase = createSupabaseBrowser();

  async function sendLink(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setStatus({ kind: 'busy' });
    const { error } = await supabase.auth.signInWithOtp({ email, options: { emailRedirectTo: callbackUrl(next) } });
    setStatus(error ? { kind: 'error', message: error.message } : { kind: 'sent', email });
  }

  async function google() {
    if (!supabase) return;
    setStatus({ kind: 'busy' });
    const { error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: callbackUrl(next) } });
    if (error) setStatus({ kind: 'error', message: error.message });
  }

  if (status.kind === 'sent') {
    return (
      <div role="status" className="rounded-xl border border-accent/40 bg-surface p-5 text-sm leading-relaxed text-text">
        Check your inbox. We sent a sign-in link to <strong>{status.email}</strong>. It works once and expires soon.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <button type="button" onClick={google} disabled={status.kind === 'busy'} className={buttonClass('secondary', 'lg', 'w-full')}>
        <svg viewBox="0 0 24 24" className="size-4" aria-hidden="true">
          <path fill="currentColor" d="M21.6 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.4a4.6 4.6 0 0 1-2 3v2.5h3.2c1.9-1.7 3-4.3 3-7.3Z" />
          <path fill="currentColor" opacity=".8" d="M12 22c2.7 0 5-.9 6.6-2.4l-3.2-2.5c-.9.6-2 1-3.4 1-2.6 0-4.8-1.8-5.6-4.1H3.1v2.6A10 10 0 0 0 12 22Z" />
          <path fill="currentColor" opacity=".6" d="M6.4 14a6 6 0 0 1 0-3.9V7.5H3.1a10 10 0 0 0 0 9.1L6.4 14Z" />
          <path fill="currentColor" opacity=".9" d="M12 5.9c1.5 0 2.8.5 3.8 1.5l2.9-2.9A10 10 0 0 0 3.1 7.5l3.3 2.6C7.2 7.7 9.4 5.9 12 5.9Z" />
        </svg>
        Continue with Google
      </button>
      <div className="flex items-center gap-3 text-xs text-muted">
        <span className="h-px flex-1 bg-border" /> or use your email <span className="h-px flex-1 bg-border" />
      </div>
      <form onSubmit={sendLink} className="flex flex-col gap-3">
        <label htmlFor="email" className="text-sm font-medium text-text">Email</label>
        <input
          id="email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="you@example.com"
          className="h-12 rounded-xl border border-border bg-bg/60 px-4 text-text placeholder:text-muted/60 focus:border-accent focus:outline-none"
        />
        <button type="submit" disabled={status.kind === 'busy'} className={buttonClass('primary', 'lg', 'w-full')}>
          {status.kind === 'busy' ? 'Sending…' : 'Email me a sign-in link'}
        </button>
      </form>
      {status.kind === 'error' ? <p role="alert" className="text-sm text-down">{status.message}</p> : null}
      <p className="text-xs leading-relaxed text-muted">No password needed. New here? The same link creates your account, then you pick a Pro plan.</p>
    </div>
  );
}
