import { NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { googleAuthUrl, repo } from '@estate/shared';
import { getContextOrNull } from '@/lib/context';
import { getCaps, getEnv } from '@/lib/env';

export const dynamic = 'force-dynamic';

const safeNext = (n: string | null) =>
  n && n.startsWith('/') && !n.startsWith('//') ? n : '/settings';

/** Starts Google Calendar OAuth (or links a demo calendar when Google credentials are not configured). */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const next = safeNext(url.searchParams.get('next'));
  const ctx = await getContextOrNull();
  if (!ctx) return NextResponse.redirect(new URL('/login', url));
  if (ctx.role === 'member') return NextResponse.redirect(new URL(`${next}?error=owner_only`, url));
  const env = getEnv();

  if (!getCaps().google) {
    const existing = await repo.calendar(ctx.store, ctx.org.id);
    if (!existing)
      await ctx.store.insert('calendar_connections', {
        organization_id: ctx.org.id,
        provider: 'google',
        account_email: 'demo.agent@gmail.com',
        calendar_id: 'primary',
        encrypted_refresh_token: 'mock',
      });
    return NextResponse.redirect(new URL(`${next}?calendar=connected`, url));
  }
  const nonce = randomBytes(16).toString('hex');
  const res = NextResponse.redirect(
    googleAuthUrl({
      clientId: env.GOOGLE_CLIENT_ID!,
      redirectUri: `${env.NEXT_PUBLIC_APP_URL}/api/google/callback`,
      state: nonce,
    }),
  );
  res.cookies.set('g_oauth', JSON.stringify({ nonce, org: ctx.org.id, next }), {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.NEXT_PUBLIC_APP_URL.startsWith('https'),
    maxAge: 600,
    path: '/api/google',
  });
  return res;
}
