import { NextResponse } from 'next/server';
import { repo } from '@estate/shared';
import { getContextOrNull } from '@/lib/context';
import { getEnv } from '@/lib/env';

export const dynamic = 'force-dynamic';

/** Purchases a Twilio number and points its voice webhook at the voice server. */
export async function POST(req: Request) {
  const ctx = await getContextOrNull();
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (ctx.role === 'member')
    return NextResponse.json({ error: 'Only owners can buy numbers.' }, { status: 403 });
  const { phoneNumber } = (await req.json().catch(() => ({}))) as { phoneNumber?: string };
  if (!phoneNumber || !/^\+1\d{10}$/.test(phoneNumber))
    return NextResponse.json({ error: 'Invalid phone number.' }, { status: 400 });
  if (await repo.phone(ctx.store, ctx.org.id))
    return NextResponse.json({ error: 'This workspace already has a number.' }, { status: 409 });
  const env = getEnv();

  let sid: string | null = null;
  if (env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && !env.FORCE_MOCK) {
    const voice = env.VOICE_SERVER_URL.replace(/\/$/, '');
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/IncomingPhoneNumbers.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          PhoneNumber: phoneNumber,
          VoiceUrl: `${voice}/twilio/voice`,
          VoiceMethod: 'POST',
          StatusCallback: `${voice}/twilio/status`,
          StatusCallbackMethod: 'POST',
          FriendlyName: `EstateLine ${ctx.org.name}`.slice(0, 64),
        }),
      },
    );
    if (!res.ok)
      return NextResponse.json(
        { error: `Twilio refused the purchase: ${(await res.text()).slice(0, 200)}` },
        { status: 502 },
      );
    sid = ((await res.json()) as { sid: string }).sid;
  }
  const row = await ctx.store.insert('phone_numbers', {
    organization_id: ctx.org.id,
    e164: phoneNumber,
    twilio_sid: sid,
    forward_to_number: ctx.org.owner_phone,
  });
  return NextResponse.json({ ok: true, number: row.e164, mock: !sid });
}
