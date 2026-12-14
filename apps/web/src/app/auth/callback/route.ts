import { NextResponse, type NextRequest } from 'next/server';
import { safeNext } from '../../../lib/env';
import { createSupabaseServer } from '../../../lib/supabase/server';

/** Magic-link / Google OAuth return: exchange the code for a session cookie, then continue. */
export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get('code');
  const next = safeNext(request.nextUrl.searchParams.get('next'));
  const supabase = await createSupabaseServer();
  if (!supabase || !code) return NextResponse.redirect(new URL('/login', request.url));
  const { error } = await supabase.auth.exchangeCodeForSession(code);
  return NextResponse.redirect(new URL(error ? '/login?error=link' : next, request.url));
}
