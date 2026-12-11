import { NextResponse } from 'next/server';
import { startAssistantSession, type AssistantSession } from '@estate/shared';
import { getContextOrNull } from '@/lib/context';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

// Session objects hold tool state + LLM history; keep them in memory per simulator conversation.
const sessions = ((
  globalThis as unknown as { __estateSim?: Map<string, { s: AssistantSession; at: number }> }
).__estateSim ??= new Map());

/** Text-mode assistant: same prompt, same tool handlers (against real data), no phone call. */
export async function POST(req: Request) {
  const ctx = await getContextOrNull();
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const body = (await req.json()) as {
    sessionId: string;
    message?: string;
    callerPhone?: string;
    reset?: boolean;
  };
  const key = `${ctx.org.id}:${body.sessionId}`;
  for (const [k, v] of sessions) if (Date.now() - v.at > 30 * 60_000) sessions.delete(k);
  if (body.reset) sessions.delete(key);
  let entry = sessions.get(key);
  if (!entry) {
    const s = await startAssistantSession({
      svc: ctx.app.svc,
      llm: ctx.app.llm,
      embedder: ctx.app.embedder,
      orgId: ctx.org.id,
      callId: null,
      callerPhone: body.callerPhone || '+15125550123',
      textModel: ctx.app.env.ASSISTANT_TEXT_MODEL,
      hooks: { transfer: async () => undefined },
    });
    entry = { s, at: Date.now() };
    sessions.set(key, entry);
    if (!body.message)
      return NextResponse.json({ opening: s.prompt.openingLine, mock: ctx.app.llm.mock });
  }
  entry.at = Date.now();
  if (!body.message)
    return NextResponse.json({ opening: entry.s.prompt.openingLine, mock: ctx.app.llm.mock });
  try {
    const reply = await entry.s.reply(body.message);
    return NextResponse.json({
      ...reply,
      state: {
        leadId: entry.s.state.leadId,
        outcome: entry.s.state.outcome,
        showings: entry.s.state.showingIds.length,
      },
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : 'Assistant error' },
      { status: 500 },
    );
  }
}
