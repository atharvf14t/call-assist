import { NextResponse } from 'next/server';
import { executeTool } from '@estate/shared';
import { getContextOrNull } from '@/lib/context';
import { demoSessions } from '@/lib/voice-demo';

export const maxDuration = 30;
export const dynamic = 'force-dynamic';

/** Runs one assistant tool for an in-browser voice demo, against the org's real data. */
export async function POST(req: Request) {
  const ctx = await getContextOrNull();
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as {
    demoId?: string;
    name?: string;
    args?: string;
  };
  const entry = body.demoId ? demoSessions.get(body.demoId) : undefined;
  if (!entry || entry.orgId !== ctx.org.id || !body.name)
    return NextResponse.json({ error: 'Unknown demo session' }, { status: 404 });
  entry.at = Date.now();
  const args = typeof body.args === 'string' ? body.args.slice(0, 20_000) : '{}';
  try {
    const result = await Promise.race([
      executeTool(entry.s.ctx, body.name, args),
      new Promise<never>((_, rej) => setTimeout(() => rej(new Error('tool timeout')), 20_000)),
    ]);
    return NextResponse.json({
      output: JSON.stringify(result),
      result,
      state: {
        showings: entry.s.state.showingIds.length,
        leadSaved: Boolean(entry.s.state.leadId),
        ended: entry.s.state.ended,
        outcome: entry.s.state.outcome,
      },
    });
  } catch (e) {
    const err = { error: 'tool_failed', note: e instanceof Error ? e.message : 'Tool failed' };
    return NextResponse.json({ output: JSON.stringify(err), result: err, state: null });
  }
}
