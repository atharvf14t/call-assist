import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import {
  decideAdmission,
  isWithinBusinessHours,
  normalizePhone,
  processCompletedCall,
  repo,
  validateTwilioSignature,
  type Call,
  type PhoneNumber,
} from '@estate/shared';
import type { AppContext } from '../app-context';
import { activeCalls } from '../call-session';
import type { VoiceProvider } from '../providers';
import { storeRecording } from '../recordings';
import * as twiml from '../twiml';

type Params = Record<string, string>;
const xml = (reply: FastifyReply, body: string) => reply.type('text/xml').send(body);

export function registerTwilioRoutes(
  app: FastifyInstance,
  ctx: AppContext,
  provider: VoiceProvider | null,
): void {
  const base = ctx.env.PUBLIC_VOICE_URL.replace(/\/$/, '');
  const warnedNoToken = { v: false };

  /** Verifies X-Twilio-Signature against PUBLIC_VOICE_URL + the exact request path/query. Returns the params or null (already replied 403). */
  function verified(req: FastifyRequest, reply: FastifyReply): Params | null {
    const params = Object.fromEntries(
      Object.entries((req.body ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
    );
    if (!ctx.canVerifyTwilio) {
      if (ctx.env.APP_ENV === 'production') {
        reply.code(503).send('Twilio auth token not configured');
        return null;
      }
      if (!warnedNoToken.v) {
        warnedNoToken.v = true;
        ctx.log.warn(
          'TWILIO_AUTH_TOKEN not set: skipping Twilio signature checks (development only)',
        );
      }
      return params;
    }
    const sig = req.headers['x-twilio-signature'];
    const ok = validateTwilioSignature(
      ctx.env.TWILIO_AUTH_TOKEN!,
      base + req.url,
      params,
      typeof sig === 'string' ? sig : undefined,
    );
    if (!ok) {
      ctx.log.warn({ path: req.url, ip: req.ip }, 'rejected Twilio webhook: bad signature');
      reply.code(403).send('Invalid signature');
      return null;
    }
    return params;
  }

  const forwardNumber = (phone: PhoneNumber | null, orgPhone: string | null) =>
    phone?.forward_to_number ?? orgPhone ?? null;

  const voicemailTwiml = (call: Call, orgName: string) =>
    twiml.response(
      twiml.voicemail({
        prompt: `You've reached ${orgName}. We can't take your call right now. Please leave your name, number and a short message after the tone, and we'll get back to you.`,
        actionUrl: `${base}/twilio/voicemail-done`,
        recordingCallbackUrl: `${base}/twilio/recording?kind=voicemail&callId=${call.id}`,
      }),
    );

  // ───────────────────────── inbound call
  app.post('/twilio/voice', async (req, reply) => {
    const p = verified(req, reply);
    if (!p) return;
    const log = ctx.log.child({ callSid: p.CallSid });
    const to = normalizePhone(p.To) ?? p.To;
    const from = normalizePhone(p.From) ?? p.From ?? null;
    const phone = to ? await repo.phoneByNumber(ctx.store, to) : null;
    if (!phone) {
      log.warn({ to }, 'call to a number that is not assigned to any organization');
      return xml(
        reply,
        twiml.response(twiml.say('Sorry, this number is not in service. Goodbye.'), twiml.hangup()),
      );
    }
    const [org, cfg] = await Promise.all([
      repo.org(ctx.store, phone.organization_id),
      repo.config(ctx.store, phone.organization_id),
    ]);
    if (!org || !cfg) {
      log.error({ orgId: phone.organization_id }, 'organization or assistant config missing');
      return xml(
        reply,
        twiml.response(
          twiml.say('Sorry, we are unable to take your call right now. Please try again later.'),
          twiml.hangup(),
        ),
      );
    }

    // Idempotent on CallSid: a Twilio retry must not create a second call or a second AI session.
    let call = p.CallSid ? await repo.callBySid(ctx.store, p.CallSid) : null;
    const admission = await decideAdmission({
      store: ctx.store,
      org,
      cfg,
      maxDailySpendUsd: ctx.env.MAX_DAILY_SPEND_USD,
    });
    const forwardTo = forwardNumber(phone, org.owner_phone);
    let mode = admission.mode;
    let reason: string = admission.reason;
    if (mode === 'ai' && !provider) {
      mode = 'forward';
      reason = 'no_openai';
    }
    if (mode === 'forward' && !forwardTo) {
      mode = 'voicemail';
      reason = `${reason}_no_forward_number`;
    }
    const afterHours = !isWithinBusinessHours(org.business_hours, org.timezone);

    if (!call) {
      call = await ctx.store.insert('calls', {
        organization_id: org.id,
        twilio_call_sid: p.CallSid ?? null,
        from_number: from,
        to_number: to,
        started_at: new Date().toISOString(),
        status: mode === 'ai' ? 'ringing' : mode === 'forward' ? 'forwarded' : 'voicemail',
        transcript: [],
        extracted_data: { admission: reason },
        after_hours: afterHours,
        agent_unavailable: false,
      });
    }
    log.info({ callId: call.id, orgId: org.id, mode, reason }, 'inbound call routed');

    if (mode === 'ai' && provider) {
      return xml(
        reply,
        twiml.response(
          twiml.dialSip({
            sipUri: provider.sipUri(),
            headers: { 'x-callsid': p.CallSid ?? '', 'x-callid': call.id, 'x-org': org.id },
            actionUrl: `${base}/twilio/dial-action`,
            record: cfg.recording_enabled,
            recordingCallbackUrl: `${base}/twilio/recording?kind=call`,
            callerId: from ?? undefined,
            timeout: Math.max(10, Math.ceil(ctx.env.CONNECT_TIMEOUT_MS / 1000) + 5),
          }),
        ),
      );
    }
    if (mode === 'forward' && forwardTo) {
      return xml(
        reply,
        twiml.response(
          twiml.dialNumber({
            number: forwardTo,
            callerId: from ?? to,
            timeout: 25,
            actionUrl: `${base}/twilio/forward-action`,
          }),
        ),
      );
    }
    return xml(reply, voicemailTwiml(call, org.name));
  });

  // ───────────────────────── after the SIP leg to the AI ends
  app.post('/twilio/dial-action', async (req, reply) => {
    const p = verified(req, reply);
    if (!p) return;
    const call = p.CallSid ? await repo.callBySid(ctx.store, p.CallSid) : null;
    if (!call) return xml(reply, twiml.response(twiml.hangup()));
    const aiFailed = Boolean(call.extracted_data?.ai_failed);
    const neverStarted = call.status === 'ringing';
    const dialOk = p.DialCallStatus === 'completed';
    if (dialOk && !aiFailed && !neverStarted) return xml(reply, twiml.response(twiml.hangup()));

    // The AI never connected, or broke mid-call: hand the caller to the agent, else voicemail.
    const [org, phone] = await Promise.all([
      repo.org(ctx.store, call.organization_id),
      repo.phone(ctx.store, call.organization_id),
    ]);
    const forwardTo = forwardNumber(phone, org?.owner_phone ?? null);
    ctx.log.warn(
      { callId: call.id, dialStatus: p.DialCallStatus, aiFailed, neverStarted },
      'AI leg failed; falling back',
    );
    await ctx.store.update(
      'calls',
      { id: call.id },
      {
        agent_unavailable: false,
        extracted_data: {
          ...call.extracted_data,
          fallback: forwardTo ? 'forward' : 'voicemail',
          dial_status: p.DialCallStatus ?? null,
        },
      },
    );
    if (forwardTo) {
      await ctx.store.update('calls', { id: call.id }, { status: 'forwarded' });
      return xml(
        reply,
        twiml.response(
          twiml.say("One moment, I'll connect you."),
          twiml.dialNumber({
            number: forwardTo,
            callerId: call.from_number ?? undefined,
            timeout: 25,
            actionUrl: `${base}/twilio/forward-action`,
          }),
        ),
      );
    }
    await ctx.store.update('calls', { id: call.id }, { status: 'voicemail' });
    return xml(reply, voicemailTwiml(call, org?.name ?? 'our office'));
  });

  // ───────────────────────── after forwarding to the agent
  app.post('/twilio/forward-action', async (req, reply) => {
    const p = verified(req, reply);
    if (!p) return;
    if (p.DialCallStatus === 'completed' || p.DialCallStatus === 'answered')
      return xml(reply, twiml.response(twiml.hangup()));
    const call = p.CallSid ? await repo.callBySid(ctx.store, p.CallSid) : null;
    if (!call) return xml(reply, twiml.response(twiml.hangup()));
    const org = await repo.org(ctx.store, call.organization_id);
    await ctx.store.update(
      'calls',
      { id: call.id },
      { status: 'voicemail', agent_unavailable: true },
    );
    return xml(reply, voicemailTwiml(call, org?.name ?? 'our office'));
  });

  app.post('/twilio/voicemail-done', async (req, reply) => {
    if (!verified(req, reply)) return;
    return xml(
      reply,
      twiml.response(
        twiml.say('Thank you. Your message has been recorded. Goodbye.'),
        twiml.hangup(),
      ),
    );
  });

  // ───────────────────────── call status (terminal states for calls our runtime never saw)
  app.post('/twilio/status', async (req, reply) => {
    const p = verified(req, reply);
    if (!p) return;
    reply.code(204).send();
    try {
      const call = p.CallSid ? await repo.callBySid(ctx.store, p.CallSid) : null;
      if (!call || activeCalls.has(call.id)) return;
      const terminal = ['completed', 'busy', 'failed', 'no-answer', 'canceled'].includes(
        p.CallStatus ?? '',
      );
      if (!terminal || call.ended_at) return;
      const dur = Number(p.CallDuration ?? 0) || 0;
      const patch: Partial<Call> = {
        ended_at: new Date().toISOString(),
        duration_seconds: call.duration_seconds || dur,
      };
      if (call.status === 'ringing') patch.status = 'failed'; // the AI never started and nothing took over
      await ctx.store.update('calls', { id: call.id }, patch);
    } catch (err) {
      ctx.log.error({ err: String(err) }, 'status callback failed');
    }
  });

  // ───────────────────────── recordings (call audio and voicemail)
  app.post('/twilio/recording', async (req, reply) => {
    const p = verified(req, reply);
    if (!p) return;
    reply.code(204).send(); // ack first; downloading can take a few seconds
    const q = req.query as { kind?: string; callId?: string };
    const kind = q.kind === 'voicemail' ? 'voicemail' : 'call';
    try {
      if (p.RecordingStatus && p.RecordingStatus !== 'completed') return;
      if (!p.RecordingSid || !p.RecordingUrl) return;
      if (!(await ctx.store.claimWebhook(`twilio-rec:${p.RecordingSid}`, 'twilio'))) return;
      const call = q.callId
        ? await repo.call(ctx.store, q.callId)
        : p.CallSid
          ? await repo.callBySid(ctx.store, p.CallSid)
          : null;
      if (!call)
        return ctx.log.warn({ recordingSid: p.RecordingSid }, 'recording for unknown call');
      const runtime = activeCalls.get(call.id);
      try {
        const ref = await storeRecording(ctx, call, p.RecordingUrl, kind);
        if (kind === 'voicemail') {
          await ctx.store.update(
            'calls',
            { id: call.id },
            {
              voicemail_url: ref,
              status: 'voicemail',
              ended_at: new Date().toISOString(),
              duration_seconds: Number(p.RecordingDuration ?? 0) || call.duration_seconds,
              agent_unavailable: true,
            },
          );
          await processCompletedCall(ctx.app.postCallDeps, call.id);
        } else {
          await ctx.store.update('calls', { id: call.id }, { recording_url: ref });
        }
      } finally {
        runtime?.recordingStored();
      }
    } catch (err) {
      ctx.log.error({ err: String(err), recordingSid: p.RecordingSid }, 'storing recording failed');
      const c = q.callId ? activeCalls.get(q.callId) : undefined;
      c?.recordingStored();
    }
  });
}
