import { loadCallerContext, renderPrompt, repo, sleep, TOOL_DEFS, type Call } from '@estate/shared';
import type { AppContext } from './app-context';
import { activeCalls, CallRuntime } from './call-session';
import type { IncomingCall, SessionSetup, VoiceProvider } from './providers';

/** Maps an OpenAI "incoming call" webhook to the call row the Twilio webhook created. Stateless: survives restarts. */
export async function resolveCall(ctx: AppContext, incoming: IncomingCall): Promise<Call | null> {
  const byId = incoming.headers['x-callid'];
  if (byId) {
    const c = await repo.call(ctx.store, byId);
    if (c) return c;
  }
  const sid = incoming.headers['x-callsid'];
  if (sid) {
    const c = await repo.callBySid(ctx.store, sid);
    if (c) return c;
  }
  // Header-less fallback: the freshest ringing call from this caller.
  if (incoming.from) {
    const since = new Date(Date.now() - 30_000).toISOString();
    const rows = await ctx.store.select('calls', {
      where: { status: 'ringing', from_number: incoming.from },
      gte: { started_at: since },
      orderBy: ['started_at', 'desc'],
      limit: 1,
    });
    if (rows[0]) return rows[0];
  }
  return null;
}

async function flagAiFailed(ctx: AppContext, call: Call, message: string): Promise<void> {
  const row = await repo.call(ctx.store, call.id);
  await ctx.store.update(
    'calls',
    { id: call.id },
    {
      extracted_data: {
        ...(row?.extracted_data ?? {}),
        ai_failed: true,
        ai_error: message.slice(0, 300),
      },
    },
  );
}

/**
 * Accept the call and attach the sideband. Any failure leaves the SIP leg failing, so Twilio's <Dial action> forwards the
 * caller to the agent (then voicemail). Budget: CONNECT_TIMEOUT_MS to get a working AI session.
 */
export async function handleIncomingCall(
  ctx: AppContext,
  provider: VoiceProvider,
  incoming: IncomingCall,
): Promise<CallRuntime | null> {
  const log = ctx.log.child({ sessionId: incoming.sessionId, provider: provider.name });
  const call = await resolveCall(ctx, incoming);
  if (!call) {
    log.warn({ from: incoming.from }, 'incoming AI call matches no known Twilio call; rejecting');
    await provider.reject(incoming, 603).catch(() => undefined);
    return null;
  }
  if (activeCalls.has(call.id)) {
    log.warn({ callId: call.id }, 'duplicate incoming event for an active call; ignoring');
    return null;
  }
  const clog = log.child({ callId: call.id, orgId: call.organization_id });
  let accepted = false;
  try {
    const [org, cfg] = await Promise.all([
      repo.org(ctx.store, call.organization_id),
      repo.config(ctx.store, call.organization_id),
    ]);
    if (!org || !cfg) throw new Error('organization or assistant config missing');
    const { lead, lastCallSummary } = await loadCallerContext(
      ctx.app.svc,
      org.id,
      call.from_number,
    );
    const prompt = renderPrompt({ org, cfg, lead, lastCallSummary });
    const setup: SessionSetup = {
      voiceInstructions: prompt.voice,
      backendInstructions: prompt.backend,
      combinedInstructions: prompt.combined,
      openingLine: prompt.openingLine,
      voice: cfg.voice || ctx.env.LIVE_VOICE,
      tools: TOOL_DEFS,
    };

    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), ctx.env.CONNECT_TIMEOUT_MS);
    try {
      await provider.accept(incoming, setup, abort.signal);
      accepted = true;
    } finally {
      clearTimeout(timer);
    }

    const runtime = new CallRuntime({ ctx, provider, call, incoming, org, cfg, lead });
    await Promise.race([
      runtime.start(),
      sleep(ctx.env.CONNECT_TIMEOUT_MS).then(() =>
        Promise.reject(new Error('sideband attach timed out')),
      ),
    ]);
    clog.info({ returning: Boolean(lead) }, 'AI session live');
    return runtime;
  } catch (err) {
    clog.error(
      { err: String(err), accepted },
      'could not start AI session; falling back to the agent',
    );
    await flagAiFailed(ctx, call, String(err)).catch(() => undefined);
    if (accepted) await provider.hangup(incoming).catch(() => undefined);
    else await provider.reject(incoming, 503).catch(() => undefined);
    return null;
  }
}
