import Link from 'next/link';
import { getViewer } from '../lib/auth';
import { Button } from './ui/Button';

/** "Log in" for visitors, "App" for signed-in users. Rendered inside a Suspense boundary. */
export async function NavAuth() {
  const viewer = await getViewer();
  if (viewer.userId) {
    return (
      <div className="flex items-center gap-1">
        <Link href="/account" className="hidden rounded-lg px-3 py-2 text-sm font-medium text-muted hover:text-text sm:inline">
          Account
        </Link>
        <Button href="/app" size="sm">App</Button>
      </div>
    );
  }
  return <LoginButton />;
}

export function LoginButton() {
  return <Button href="/login" size="sm" variant="secondary">Log in</Button>;
}
