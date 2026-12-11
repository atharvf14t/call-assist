import { NextResponse } from 'next/server';
import { exchangeGoogleCode, repo } from '@estate/shared';
import { getContextOrNull } from '@/lib/context';
import { getEnv } from '@/lib/env';

export const dynamic = 'force-dynamic';

/** OAuth redirect target: validates state, stores the refresh token encrypted (AES-256-GCM). */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const cookie = req.headers
    .get('cookie')
    ?.split(/;\s*/)
    .find((c) => c.startsWith('g_oauth='));
  let saved: { nonce: string; org: string; next: string } | null = null;
  try {
    saved = cookie ? JSON.parse(decodeURIComponent(cookie.slice(8))) : null;
  } catch {
    saved = null;
  }
  const back = (q: string) => {
    const r = NextResponse.redirect(new URL(`${saved?.next ?? '/settings'}?${q}`, url));
    r.cookies.delete({ name: 'g_oauth', path: '/api/google' });
    return r;
  };

  const ctx = await getContextOrNull();
  if (!ctx) return NextResponse.redirect(new URL('/login', url));
  if (url.searchParams.get('error')) return back('calendar=denied');
  const code = url.searchParams.get('code');
  if (!saved || !code || url.searchParams.get('state') !== saved.nonce || saved.org !== ctx.org.id)
    return back('calendar=invalid_state');
  const env = getEnv();
  try {
    const { encryptedRefreshToken, email } = await exchangeGoogleCode(
      {
        clientId: env.GOOGLE_CLIENT_ID!,
        clientSecret: env.GOOGLE_CLIENT_SECRET!,
        redirectUri: `${env.NEXT_PUBLIC_APP_URL}/api/google/callback`,
        encryptionKey: env.ENCRYPTION_KEY!,
      },
      code,
    );
    const existing = await repo.calendar(ctx.store, ctx.org.id);
    // Writes go through the privileged store: the token column is not readable/writable by user clients.
    if (existing)
      await ctx.admin.update(
        'calendar_connections',
        { id: existing.id },
        { encrypted_refresh_token: encryptedRefreshToken, account_email: email },
      );
    else
      await ctx.admin.insert('calendar_connections', {
        organization_id: ctx.org.id,
        provider: 'google',
        account_email: email,
        calendar_id: 'primary',
        encrypted_refresh_token: encryptedRefreshToken,
      });
    return back('calendar=connected');
  } catch (e) {
    ctx.app.svc.log.error({ err: String(e) }, 'google oauth callback failed');
    return back('calendar=failed');
  }
}
