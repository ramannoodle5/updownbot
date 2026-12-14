import { Card } from './ui/Card';

/** Shown instead of auth-dependent UI when Supabase env vars are missing (local dev). */
export function SetupNotice({ what = 'accounts' }: { what?: string }) {
  return (
    <Card className="border-dashed p-6 sm:p-8" role="status">
      <p className="text-xs font-semibold uppercase tracking-wider text-accent-bright">Setup needed</p>
      <h2 className="mt-2 text-xl font-semibold text-text">Configure Supabase to enable {what}</h2>
      <p className="mt-3 text-sm leading-relaxed text-muted">
        Sign-in is turned off because the Supabase keys are not set. Add these to <code className="text-text">apps/web/.env.local</code>{' '}
        (see <code className="text-text">apps/web/.env.example</code>) and restart the server:
      </p>
      <ul className="mt-4 space-y-1.5 font-mono text-xs text-text">
        <li>NEXT_PUBLIC_SUPABASE_URL</li>
        <li>NEXT_PUBLIC_SUPABASE_ANON_KEY</li>
      </ul>
    </Card>
  );
}
