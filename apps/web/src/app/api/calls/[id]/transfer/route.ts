import { NextResponse } from 'next/server';
import { repo } from '@estate/shared';
import { getContextOrNull } from '@/lib/context';
import { getEnv } from '@/lib/env';
import { recordCallEvent } from '@estate/shared';

export const dynamic = 'force-dynamic';

/** "Take over / transfer": asks the voice server to bridge the live call to the agent's phone. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await getContextOrNull();
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const call = await repo.call(ctx.store, id);
  if (!call || call.organization_id !== ctx.org.id)
    return NextResponse.json({ error: 'Call not found' }, { status: 404 });
  if (call.status !== 'in_progress')
    return NextResponse.json({ error: 'This call has already ended.' }, { status: 409 });
  const env = getEnv();

  const simulated =
    ctx.mode === 'mock' || call.twilio_call_sid?.startsWith('CAsim') || !env.INTERNAL_API_SECRET;
  if (simulated) {
    await recordCallEvent(ctx.app, ctx.org.id, id, 'transfer', {
      reason: 'Agent took over from the dashboard (simulated)',
      by: ctx.user.name,
    });
    await ctx.admin.update('calls', { id }, { outcome: 'transferred' });
    return NextResponse.json({ ok: true, simulated: true });
  }
  const res = await fetch(`${env.VOICE_SERVER_URL}/internal/calls/${id}/transfer`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.INTERNAL_API_SECRET}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ by: ctx.user.name }),
    signal: AbortSignal.timeout(10_000),
  }).catch((e) => ({ ok: false, status: 502, text: async () => String(e) }) as unknown as Response);
  if (!res.ok)
    return NextResponse.json(
      { error: `Voice server refused the transfer: ${await res.text()}` },
      { status: 502 },
    );
  return NextResponse.json({ ok: true });
}
