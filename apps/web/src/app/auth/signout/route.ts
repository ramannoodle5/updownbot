import { createSupabaseServer } from '../../../lib/supabase/server';

export async function POST(request: Request) {
  const supabase = await createSupabaseServer();
  await supabase?.auth.signOut();
  return new Response(null, { status: 303, headers: { location: new URL('/', request.url).toString() } });
}
