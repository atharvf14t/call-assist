import { NextResponse, after } from 'next/server';
import { simulateCall, SCENARIOS, type Scenario } from '@estate/shared';
import { getContextOrNull } from '@/lib/context';

export const maxDuration = 120;
export const dynamic = 'force-dynamic';

/** Starts a fake inbound call through the full pipeline and returns its id immediately; the call plays out in the background. */
export async function POST(req: Request) {
  const ctx = await getContextOrNull();
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { scenario?: string; pace?: number };
  const scenario = SCENARIOS.includes(body.scenario as Scenario)
    ? (body.scenario as Scenario)
    : undefined;

  let resolveId!: (id: string) => void;
  let rejectId!: (e: unknown) => void;
  const idPromise = new Promise<string>((res, rej) => ((resolveId = res), (rejectId = rej)));
  const run = simulateCall(ctx.app, {
    orgId: ctx.org.id,
    scenario,
    pace: body.pace ?? 1,
    onCreated: resolveId,
  }).catch((e) => {
    ctx.app.svc.log.error({ err: String(e) }, 'simulateCall failed');
    rejectId(e);
  });
  after(() => run);
  try {
    return NextResponse.json({ callId: await idPromise });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Simulation failed' },
      { status: 400 },
    );
  }
}
