import type { Metadata } from 'next';
import { Suspense } from 'react';
import { SetupNotice } from '../../components/SetupNotice';
import { Card } from '../../components/ui/Card';
import { supabaseEnv } from '../../lib/env';
import { LoginForm } from './LoginForm';

export const metadata: Metadata = { title: 'Log in' };

export default function LoginPage() {
  return (
    <div className="mx-auto flex max-w-md flex-col px-5 py-16 sm:py-24">
      <h1 className="text-3xl font-bold tracking-tight text-text">Log in to DexUp</h1>
      <p className="mt-2 text-muted">See callouts, manage your plan and get alerts.</p>
      <div className="mt-8">
        {supabaseEnv() ? (
          <Card className="p-6 sm:p-7">
            <Suspense fallback={<div className="h-64" />}>
              <LoginForm />
            </Suspense>
          </Card>
        ) : (
          <SetupNotice what="sign-in" />
        )}
      </div>
    </div>
  );
}
