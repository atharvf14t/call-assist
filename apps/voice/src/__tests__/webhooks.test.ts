import { computeTwilioSignature, signStandardWebhook, repo } from '@estate/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app';
import type { AppContext } from '../app-context';
import { activeCalls } from '../call-session';
import {
  DEMO_ORG_ID,
  DEMO_PHONE,
  FakeProvider,
  OPENAI_SECRET,
  TWILIO_TOKEN,
  testContext,
  waitFor,
} from './helpers';

const BASE = 'https://voice.example.test';
const form = (o: Record<string, string>) => new URLSearchParams(o).toString();

let ctx: AppContext;
let provider: FakeProvider;
let app: FastifyInstance;

async function twilioPost(
  path: string,
  params: Record<string, string>,
  opts: { sign?: boolean; token?: string } = {},
) {
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (opts.sign !== false)
    headers['x-twilio-signature'] = computeTwilioSignature(
      opts.token ?? TWILIO_TOKEN,
      BASE + path,
      params,
    );
  return app.inject({ method: 'POST', url: path, headers, payload: form(params) });
}

function openaiPost(
  payload: unknown,
  o: { id?: string; secret?: string; ts?: number; omit?: boolean } = {},
) {
  const body = JSON.stringify(payload);
  const id = o.id ?? `evt_${Math.random().toString(36).slice(2)}`;
  const ts = String(o.ts ?? Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (!o.omit)
    Object.assign(headers, {
      'webhook-id': id,
      'webhook-timestamp': ts,
      'webhook-signature': signStandardWebhook(o.secret ?? OPENAI_SECRET, id, ts, body),
    });
  return app.inject({ method: 'POST', url: '/openai/webhook', headers, payload: body });
}

const incomingEvent = (sessionId: string, sid: string) => ({
  type: 'live.transport.incoming',
  data: { session_id: sessionId, sip_headers: [{ name: 'X-CallSid', value: sid }] },
});

beforeEach(async () => {
  ctx = await testContext();
  provider = new FakeProvider();
  app = await buildApp(ctx, provider);
});
afterEach(async () => {
  await app.close();
  activeCalls.clear();
});

describe('POST /twilio/voice', () => {
  const call = { CallSid: 'CA111', From: '+13125550177', To: DEMO_PHONE };

  it('rejects a missing signature', async () => {
    const res = await twilioPost('/twilio/voice', call, { sign: false });
    expect(res.statusCode).toBe(403);
  });

  it('rejects a signature made with the wrong token', async () => {
    const res = await twilioPost('/twilio/voice', call, {
      token: 'some_other_token_value_xxxxxxxx',
    });
    expect(res.statusCode).toBe(403);
  });

  it('rejects a valid signature when a parameter was tampered with', async () => {
    const headers = {
      'content-type': 'application/x-www-form-urlencoded',
      'x-twilio-signature': computeTwilioSignature(TWILIO_TOKEN, BASE + '/twilio/voice', call),
    };
    const res = await app.inject({
      method: 'POST',
      url: '/twilio/voice',
      headers,
      payload: form({ ...call, From: '+19998887777' }),
    });
    expect(res.statusCode).toBe(403);
  });

  it('dials the AI over SIP for a valid request and creates the call row', async () => {
    const res = await twilioPost('/twilio/voice', call);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/xml');
    expect(res.body).toContain(
      '<Sip secure="true">sip:proj_test@sip.api.openai.com;transport=tls?x-callsid=CA111',
    );
    expect(res.body).toContain('record="record-from-answer-dual"');
    const row = await repo.callBySid(ctx.store, 'CA111');
    expect(row).toMatchObject({
      organization_id: DEMO_ORG_ID,
      status: 'ringing',
      from_number: '+13125550177',
    });
  });

  it('is idempotent on CallSid (Twilio retries do not duplicate calls)', async () => {
    await twilioPost('/twilio/voice', call);
    await twilioPost('/twilio/voice', call);
    const rows = await ctx.store.select('calls', { where: { twilio_call_sid: 'CA111' } });
    expect(rows).toHaveLength(1);
  });

  it('says the number is out of service when it belongs to no organization', async () => {
    const res = await twilioPost('/twilio/voice', { ...call, To: '+19995550000' });
    expect(res.body).toContain('not in service');
    expect(res.body).toContain('<Hangup/>');
  });

  it('forwards to the agent when the monthly cap is reached', async () => {
    const month = new Date().toISOString().slice(0, 7) + '-01';
    await ctx.store.addUsage(DEMO_ORG_ID, month, 300 * 60 + 1, 1);
    const res = await twilioPost('/twilio/voice', call);
    expect(res.body).toContain('<Number>+15125550142</Number>');
    expect(res.body).not.toContain('<Sip');
    expect((await repo.callBySid(ctx.store, 'CA111'))?.status).toBe('forwarded');
  });

  it('forwards to the agent when the daily kill switch has tripped', async () => {
    await ctx.store.addDailySpend(
      new Date().toISOString().slice(0, 10),
      ctx.env.MAX_DAILY_SPEND_USD + 1,
    );
    const res = await twilioPost('/twilio/voice', call);
    expect(res.body).toContain('<Number>');
  });

  it('goes to voicemail at the cap when the org prefers voicemail', async () => {
    await ctx.store.update('organizations', { id: DEMO_ORG_ID }, { cap_fallback: 'voicemail' });
    const month = new Date().toISOString().slice(0, 7) + '-01';
    await ctx.store.addUsage(DEMO_ORG_ID, month, 300 * 60 + 1, 1);
    const res = await twilioPost('/twilio/voice', call);
    expect(res.body).toContain('<Record');
    expect((await repo.callBySid(ctx.store, 'CA111'))?.status).toBe('voicemail');
  });

  it('forwards when OpenAI is not configured', async () => {
    await app.close();
    app = await buildApp(ctx, null);
    const res = await twilioPost('/twilio/voice', call);
    expect(res.body).toContain('<Number>+15125550142</Number>');
  });
});

describe('POST /twilio/dial-action fallback', () => {
  const start = async () => {
    await twilioPost('/twilio/voice', { CallSid: 'CA222', From: '+13125550188', To: DEMO_PHONE });
  };

  it('hangs up after a normal AI call', async () => {
    await start();
    await ctx.store.update('calls', { twilio_call_sid: 'CA222' }, { status: 'in_progress' });
    const res = await twilioPost('/twilio/dial-action', {
      CallSid: 'CA222',
      DialCallStatus: 'completed',
    });
    expect(res.body).toBe('<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>');
  });

  it('forwards to the agent when the AI leg never connected', async () => {
    await start();
    const res = await twilioPost('/twilio/dial-action', {
      CallSid: 'CA222',
      DialCallStatus: 'failed',
    });
    expect(res.body).toContain('<Number>+15125550142</Number>');
    expect((await repo.callBySid(ctx.store, 'CA222'))?.status).toBe('forwarded');
  });

  it('forwards to the agent when the AI broke mid-call', async () => {
    await start();
    await ctx.store.update(
      'calls',
      { twilio_call_sid: 'CA222' },
      { status: 'in_progress', extracted_data: { ai_failed: true } },
    );
    const res = await twilioPost('/twilio/dial-action', {
      CallSid: 'CA222',
      DialCallStatus: 'completed',
    });
    expect(res.body).toContain('<Number>');
  });

  it('falls through to voicemail when the agent does not answer', async () => {
    await start();
    const res = await twilioPost('/twilio/forward-action', {
      CallSid: 'CA222',
      DialCallStatus: 'no-answer',
    });
    expect(res.body).toContain('<Record');
    expect((await repo.callBySid(ctx.store, 'CA222'))?.status).toBe('voicemail');
  });

  it('rejects unsigned dial-action requests', async () => {
    const res = await twilioPost(
      '/twilio/dial-action',
      { CallSid: 'CA222', DialCallStatus: 'failed' },
      { sign: false },
    );
    expect(res.statusCode).toBe(403);
  });
});

describe('POST /openai/webhook', () => {
  it('rejects a missing signature', async () => {
    expect((await openaiPost(incomingEvent('sess_1', 'CA1'), { omit: true })).statusCode).toBe(400);
  });
  it('rejects a signature from the wrong secret', async () => {
    const res = await openaiPost(incomingEvent('sess_1', 'CA1'), {
      secret: 'whsec_' + Buffer.from('another-secret').toString('base64'),
    });
    expect(res.statusCode).toBe(400);
  });
  it('rejects a stale timestamp (replay)', async () => {
    const res = await openaiPost(incomingEvent('sess_1', 'CA1'), {
      ts: Math.floor(Date.now() / 1000) - 3600,
    });
    expect(res.statusCode).toBe(400);
  });
  it('ignores unrelated event types after verifying', async () => {
    const res = await openaiPost({ type: 'response.completed', data: {} });
    expect(res.statusCode).toBe(200);
    expect(provider.accepted).toHaveLength(0);
  });

  it('accepts the call with prompt + tools and attaches the sideband', async () => {
    await twilioPost('/twilio/voice', { CallSid: 'CA333', From: '+13125550199', To: DEMO_PHONE });
    const res = await openaiPost(incomingEvent('sess_333', 'CA333'));
    expect(res.statusCode).toBe(200);
    await waitFor(() => provider.accepted.length === 1 && activeCalls.size === 1);
    const { setup } = provider.accepted[0]!;
    expect(setup.openingLine).toMatch(/AI/);
    expect(setup.tools.map((t) => t.name)).toEqual(
      expect.arrayContaining([
        'search_listings',
        'get_listing_details',
        'get_available_slots',
        'book_showing',
      ]),
    );
    const row = await repo.callBySid(ctx.store, 'CA333');
    expect(row).toMatchObject({ status: 'in_progress', openai_session_id: 'sess_333' });
  });

  it('is idempotent: a redelivered webhook id does not accept twice', async () => {
    await twilioPost('/twilio/voice', { CallSid: 'CA334', From: '+13125550199', To: DEMO_PHONE });
    const ev = incomingEvent('sess_334', 'CA334');
    await openaiPost(ev, { id: 'evt_same' });
    const dup = await openaiPost(ev, { id: 'evt_same' });
    expect(dup.body).toBe('duplicate');
    await waitFor(() => provider.accepted.length === 1);
    await new Promise((r) => setTimeout(r, 50));
    expect(provider.accepted).toHaveLength(1);
  });

  it('rejects an incoming session that matches no known call', async () => {
    await openaiPost(incomingEvent('sess_x', 'CA_UNKNOWN'));
    await waitFor(() => provider.rejected.length === 1);
    expect(provider.rejected[0]!.status).toBe(603);
  });

  it('flags ai_failed and rejects when accept fails, so Twilio falls back to the agent', async () => {
    provider.failAccept = true;
    await twilioPost('/twilio/voice', { CallSid: 'CA335', From: '+13125550199', To: DEMO_PHONE });
    await openaiPost(incomingEvent('sess_335', 'CA335'));
    await waitFor(() => provider.rejected.length === 1);
    expect(provider.rejected[0]!.status).toBe(503);
    expect((await repo.callBySid(ctx.store, 'CA335'))?.extracted_data.ai_failed).toBe(true);
    const res = await twilioPost('/twilio/dial-action', {
      CallSid: 'CA335',
      DialCallStatus: 'failed',
    });
    expect(res.body).toContain('<Number>+15125550142</Number>');
  });

  it('hangs up the session and flags ai_failed when the sideband cannot attach', async () => {
    provider.failConnect = true;
    await twilioPost('/twilio/voice', { CallSid: 'CA336', From: '+13125550199', To: DEMO_PHONE });
    await openaiPost(incomingEvent('sess_336', 'CA336'));
    await waitFor(() => provider.hungUp.length === 1);
    expect((await repo.callBySid(ctx.store, 'CA336'))?.extracted_data.ai_failed).toBe(true);
    expect(activeCalls.size).toBe(0);
  });
});

describe('internal API', () => {
  it('requires the bearer secret', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/internal/calls/abc/transfer',
      payload: { by: 'x' },
    });
    expect(res.statusCode).toBe(401);
    const bad = await app.inject({
      method: 'POST',
      url: '/internal/calls/abc/transfer',
      headers: { authorization: 'Bearer nope' },
      payload: {},
    });
    expect(bad.statusCode).toBe(401);
  });
  it('404s for a call that is not live', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/internal/calls/abc/transfer',
      headers: { authorization: 'Bearer internal-secret-123456' },
      payload: {},
    });
    expect(res.statusCode).toBe(404);
  });
  it('serves /health without auth', async () => {
    expect((await app.inject({ method: 'GET', url: '/health' })).json()).toMatchObject({
      ok: true,
      provider: 'gpt-live',
    });
  });
});
