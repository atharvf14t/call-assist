import { NextResponse } from 'next/server';
import { repo, startAssistantSession, TOOL_DEFS } from '@estate/shared';
import { getContextOrNull } from '@/lib/context';
import { getEnv } from '@/lib/env';
import { demoSessions, sweepDemoSessions } from '@/lib/voice-demo';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

const GREETING_PREFIX =
  'Greet the caller now in English. Say the following opening, naturally and exactly in substance, including the AI disclosure and any recording notice, then pause and listen: ';

/**
 * Starts an in-browser GPT-Live voice session (WebRTC). GPT-Live has no ephemeral client keys, so the browser sends its
 * SDP offer here; we attach the org's real prompt + tools and exchange it with OpenAI using the server-side key.
 */
export async function POST(req: Request) {
  const ctx = await getContextOrNull();
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const env = getEnv();
  if (!env.OPENAI_API_KEY)
    return NextResponse.json(
      { error: 'Voice demo needs OPENAI_API_KEY in your .env file.' },
      { status: 503 },
    );

  const body = (await req.json().catch(() => ({}))) as { sdp?: string; callerPhone?: string };
  if (typeof body.sdp !== 'string' || !body.sdp.trim() || body.sdp.length > 64_000)
    return NextResponse.json({ error: 'An SDP offer is required' }, { status: 400 });

  sweepDemoSessions();
  const cfg = await repo.config(ctx.app.svc.store, ctx.org.id);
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

  const session = {
    model: env.LIVE_MODEL,
    instructions: s.prompt.voice,
    audio: { output: { voice: cfg?.voice || env.LIVE_VOICE } },
    input: [
      {
        type: 'message',
        role: 'developer',
        content: [{ type: 'input_text', text: GREETING_PREFIX + `"${s.prompt.openingLine}"` }],
      },
    ],
    delegation: {
      type: 'responses',
      responses: {
        model: env.LIVE_BACKEND_MODEL,
        instructions: s.prompt.backend,
        tools: TOOL_DEFS.map((t) => ({
          type: 'function',
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        })),
        tool_choice: 'auto',
        parallel_tool_calls: false,
      },
    },
  };

  const create = (sess: Record<string, unknown>) =>
    fetch('https://api.openai.com/v1/live/sessions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.OPENAI_API_KEY}`,
        'Content-Type': 'application/json',
        ...(env.OPENAI_PROJECT_ID ? { 'OpenAI-Project': env.OPENAI_PROJECT_ID } : {}),
      },
      body: JSON.stringify({ session: sess, transport: { type: 'webrtc', sdp: body.sdp } }),
      signal: AbortSignal.timeout(15_000),
    });

  let greeted = true;
  let res = await create(session).catch(() => null);
  if (res && res.status === 400) {
    // Some accounts reject the up-front greeting input; retry without it (the assistant then waits for the caller).
    const firstError = await res
      .clone()
      .text()
      .catch(() => '');
    if (/\binput\b/i.test(firstError)) {
      const { input: _omit, ...withoutInput } = session;
      void _omit;
      greeted = false;
      res = await create(withoutInput).catch(() => null);
    }
  }
  if (!res) return NextResponse.json({ error: 'Could not reach OpenAI.' }, { status: 502 });
  if (!res.ok) {
    const text = (await res.text()).slice(0, 400);
    console.error('voice demo: live session creation failed', res.status, text);
    return NextResponse.json(
      { error: `OpenAI rejected the voice session (${res.status}). ${text}` },
      { status: res.status === 401 ? 502 : res.status },
    );
  }
  const out = (await res.json()) as { session?: { id?: string }; transport?: { sdp?: string } };
  if (!out.transport?.sdp)
    return NextResponse.json({ error: 'OpenAI returned no SDP answer.' }, { status: 502 });

  const demoId = crypto.randomUUID();
  demoSessions.set(demoId, { s, orgId: ctx.org.id, at: Date.now() });
  return NextResponse.json(
    {
      demoId,
      sessionId: out.session?.id ?? null,
      sdp: out.transport.sdp,
      greeted,
      model: env.LIVE_MODEL,
      voice: cfg?.voice || env.LIVE_VOICE,
    },
    { status: 201 },
  );
}

/** Ends a demo (frees tool state). */
export async function DELETE(req: Request) {
  const ctx = await getContextOrNull();
  if (!ctx) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const id = new URL(req.url).searchParams.get('id') ?? '';
  const e = demoSessions.get(id);
  if (e && e.orgId === ctx.org.id) demoSessions.delete(id);
  return NextResponse.json({ ok: true });
}
