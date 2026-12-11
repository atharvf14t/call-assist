import { NextResponse } from 'next/server';
import { getContextOrNull } from '@/lib/context';
import { getEnv } from '@/lib/env';

export const dynamic = 'force-dynamic';

/** Lists available US local numbers by area code (demo mode returns sample numbers). */
export async function GET(req: Request) {
  const ctx = await getContextOrNull();
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const area = (new URL(req.url).searchParams.get('areaCode') ?? '').replace(/\D/g, '').slice(0, 3);
  if (area.length !== 3)
    return NextResponse.json({ error: 'Enter a 3-digit area code.' }, { status: 400 });
  const env = getEnv();
  if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN || env.FORCE_MOCK) {
    return NextResponse.json({
      mock: true,
      numbers: [1, 2, 3, 4].map((i) => ({
        phoneNumber: `+1${area}555${String(200 + i * 17).padStart(4, '0')}`,
        friendly: `(${area}) 555-${String(200 + i * 17).padStart(4, '0')}`,
        locality: 'Demo',
      })),
    });
  }
  const res = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/AvailablePhoneNumbers/US/Local.json?AreaCode=${area}&VoiceEnabled=true&PageSize=6`,
    {
      headers: {
        Authorization: `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString('base64')}`,
      },
    },
  );
  if (!res.ok)
    return NextResponse.json(
      { error: `Twilio error (${res.status}). Check your credentials.` },
      { status: 502 },
    );
  const j = (await res.json()) as {
    available_phone_numbers: {
      phone_number: string;
      friendly_name: string;
      locality: string | null;
      region: string | null;
    }[];
  };
  return NextResponse.json({
    numbers: j.available_phone_numbers.map((n) => ({
      phoneNumber: n.phone_number,
      friendly: n.friendly_name,
      locality: [n.locality, n.region].filter(Boolean).join(', '),
    })),
  });
}
