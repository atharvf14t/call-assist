import { NextResponse } from 'next/server';
import { getContextOrNull } from '@/lib/context';

export const dynamic = 'force-dynamic';

/** Active (and just-finished) calls with their event history, for the Live Calls page. */
export async function GET() {
  const ctx = await getContextOrNull();
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const recentCutoff = new Date(Date.now() - 10 * 60_000).toISOString();
  const calls = await ctx.store.select('calls', {
    where: { organization_id: ctx.org.id },
    gte: { started_at: recentCutoff },
    orderBy: ['started_at', 'desc'],
    limit: 10,
  });
  const ids = calls.map((c) => c.id);
  const events = ids.length
    ? await ctx.store.select('call_events', {
        where: { call_id: ids },
        orderBy: ['ts', 'asc'],
        limit: 2000,
      })
    : [];
  return NextResponse.json({ orgId: ctx.org.id, calls, events });
}
